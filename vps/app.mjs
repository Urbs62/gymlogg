import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { checkReady, commitOperation, openState, readReceipt, readState, SCHEMA_VERSION } from "./database.mjs";
import {
  applyMutation, exportBackup, InputError, inspectBackup, MAX_BACKUP_BYTES, parseJson,
  requestHash, requireInput, sha256, summarize, validOperationId
} from "./records.mjs";

const API = "/api/v1";
const MAX_MUTATION_BYTES = 2 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const assets = new Map([
  ["/index.html", "text/html; charset=utf-8"],
  ["/app.js", "text/javascript; charset=utf-8"],
  ["/sync.js", "text/javascript; charset=utf-8"],
  ["/version.js", "text/javascript; charset=utf-8"],
  ["/styles.css", "text/css; charset=utf-8"],
  ["/manifest.webmanifest", "application/manifest+json"],
  ["/icons/icon-192.png", "image/png"],
  ["/icons/icon-512.png", "image/png"]
].map(([path, type]) => [path, { type, bytes: readFileSync(new URL(".." + path, import.meta.url)) }]));

for (const path of ["/index.html", "/manifest.webmanifest"]) {
  const asset = assets.get(path);
  const html = asset.bytes.toString().replace(/\.\/([\w./-]+)(?:\?v=[\w.-]+)?(?=")/g, (original, name) => {
    const target = assets.get("/" + name);
    return target && name !== "manifest.webmanifest" ? "./" + name + "?v=" + sha256(target.bytes).slice(0, 16) : original;
  });
  asset.bytes = Buffer.from(html);
}

function json(response, status, data, etag) {
  if (etag) response.setHeader("ETag", etag);
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
}

function stateBody(current) {
  return { schemaVersion: SCHEMA_VERSION, revision: current.revision, updatedAt: current.updatedAt, ...current.state };
}

function writeResult(response, result) {
  json(response, 200, { receipt: result.receipt, replayed: result.replayed, state: stateBody(result.current) },
    result.current.etag);
}

function readBody(request, limit) {
  requireInput(/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] ?? ""), "Expected application/json.", 415);
  requireInput(Number(request.headers["content-length"] ?? 0) <= limit, "Request body exceeds the limit.", 413);
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    request.on("data", chunk => {
      length += chunk.length;
      if (length > limit) {
        request.pause();
        reject(new InputError("Request body exceeds the limit.", 413));
      } else {
        chunks.push(chunk);
      }
    });
    request.once("end", () => resolve(Buffer.concat(chunks, length)));
    request.once("error", reject);
  });
}

function operationId(value) {
  requireInput(validOperationId(value), "Invalid operation ID.");
  return value;
}

function previewBody(backup, current) {
  return {
    digest: backup.digest, byteLength: backup.byteLength, summary: backup.summary,
    current: summarize(current.state), rawKeys: backup.rawKeys, rawPrimaryParity: backup.rawPrimaryParity,
    warnings: backup.warnings
  };
}

export function createApp({ dbPath, origin, writeHold = true }) {
  const url = new URL(origin);
  if (!dbPath || url.origin !== origin || !["http:", "https:"].includes(url.protocol)) {
    throw new Error("Invalid GymLogg configuration.");
  }
  let connection;
  const database = () => connection ??= openState(dbPath);
  const server = createServer(async (request, response) => {
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    const path = request.url?.split("?")[0];
    const method = request.method;
    try {
      const asset = assets.get(path === "/" ? "/index.html" : path);
      if (asset && (method === "GET" || method === "HEAD")) {
        response.writeHead(200, { "Content-Type": asset.type, "Content-Length": asset.bytes.length });
        return response.end(method === "GET" ? asset.bytes : undefined);
      }
      if (method === "GET" && path === "/healthz") return json(response, 200, { ok: true });
      if (method === "GET" && path === "/readyz") {
        try {
          checkReady(database());
          return json(response, 200, { ok: true });
        } catch {
          return json(response, 503, { ok: false });
        }
      }
      if (method === "GET" && (path === API + "/state" || path === API + "/export")) {
        const current = readState(database());
        const body = path.endsWith("/state") ? stateBody(current) : exportBackup(current.state, current.rawSettings);
        return json(response, 200, body, current.etag);
      }
      const operation = path?.match(/^\/api\/v1\/operations\/([a-zA-Z0-9_-]{1,128})$/);
      if (method === "GET" && operation) {
        const receipt = readReceipt(database(), operation[1]);
        requireInput(receipt, "Operation receipt not found.", 404);
        return json(response, 200, receipt);
      }
      if (method === "POST" && [API + "/mutations", API + "/import/preview", API + "/import"].includes(path)) {
        requireInput(request.headers.origin === origin, "Origin rejected.", 403);
        const preview = path.endsWith("/preview");
        requireInput(preview || !writeHold, "Production writes are held.", 503);
        const expected = request.headers["if-match"];
        requireInput(preview || expected, "If-Match is required.", 428);
        if (path === API + "/mutations") {
          const body = parseJson(await readBody(request, MAX_MUTATION_BYTES), MAX_MUTATION_BYTES);
          requireInput(body && typeof body === "object" && !Array.isArray(body) &&
            Object.keys(body).length === 3 && typeof body.action === "string" &&
            Object.hasOwn(body, "payload"), "Expected operationId, action and payload.");
          const { action, payload } = body;
          return writeResult(response, commitOperation(database(), {
            operationId: operationId(body.operationId), hash: requestHash({ action, payload }), expected,
            workoutId: action === "workout.register" ? payload?.sessionId : null,
            mutate: state => applyMutation(state, action, payload)
          }));
        }
        const backup = inspectBackup(await readBody(request, MAX_BACKUP_BYTES));
        if (preview) {
          const current = readState(database());
          return json(response, 200, previewBody(backup, current), current.etag);
        }
        const digest = request.headers["x-backup-sha256"];
        requireInput(HASH.test(digest ?? "") && digest === backup.digest, "Backup does not match the preview digest.");
        return writeResult(response, commitOperation(database(), {
          operationId: operationId(request.headers["x-operation-id"]), hash: "import:" + digest, expected, backup
        }));
      }
      return json(response, 404, { error: "Route not found." });
    } catch (error) {
      if (error instanceof InputError) {
        if (!request.complete) response.setHeader("Connection", "close");
        return json(response, error.status, { error: error.message });
      }
      return json(response, 503, { error: "State service temporarily unavailable." });
    }
  });
  server.on("close", () => connection?.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GYMLOGG_DB_PATH, GYMLOGG_ORIGIN, GYMLOGG_WRITE_HOLD = "1", PORT } = process.env;
  if (!/^\d+$/.test(PORT ?? "") || Number(PORT) < 1 || Number(PORT) > 65535 ||
      !["0", "1"].includes(GYMLOGG_WRITE_HOLD)) {
    throw new Error("Set PORT and use GYMLOGG_WRITE_HOLD=0 or 1.");
  }
  createApp({ dbPath: GYMLOGG_DB_PATH, origin: GYMLOGG_ORIGIN, writeHold: GYMLOGG_WRITE_HOLD === "1" })
    .listen(Number(PORT), "127.0.0.1", () => console.log(`GymLogg listening on 127.0.0.1:${PORT}`));
}
