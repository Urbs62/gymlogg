import assert from "node:assert/strict";
import { openSync, closeSync, readSync } from "node:fs";
import { initializeState, openState, readMigration, readState, seedMigration, SCHEMA_VERSION } from "./database.mjs";
import { inspectBackup, InputError, MAX_BACKUP_BYTES, primaryKeys } from "./records.mjs";

function readBackup(path) {
  const fd = openSync(path, "r");
  try {
    const bytes = Buffer.alloc(MAX_BACKUP_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, null);
      if (read === 0) break;
      length += read;
    }
    return inspectBackup(bytes.subarray(0, length));
  } finally {
    closeSync(fd);
  }
}

function exact(actual, expected, message) {
  assert.ok(JSON.stringify(actual) === JSON.stringify(expected), message);
}

async function verify(target, backup, apiOrigin) {
  const db = openState(target, { readOnly: true });
  let current;
  try {
    assert.ok(db.prepare("PRAGMA integrity_check").get().integrity_check === "ok", "SQLite integrity check failed.");
    current = readState(db);
    const migration = readMigration(db);
    assert.ok(migration?.digest === backup.digest && migration.byteLength === backup.byteLength,
      "Database migration provenance digest or size differs.");
    exact(migration.source, backup.source, "Database migration provenance differs.");
    exact(current.state, backup.state, "Current database state differs from the migration baseline.");
    const rawSettings = Object.fromEntries(Object.entries(backup.source.localStorage ?? {})
      .filter(([key]) => !Object.values(primaryKeys).includes(key)));
    exact(current.rawSettings, rawSettings, "Live raw settings differ from the migration baseline.");
  } finally {
    db.close();
  }
  if (apiOrigin) {
    const origin = new URL(apiOrigin);
    assert.ok(origin.protocol === "http:" && origin.hostname === "127.0.0.1" && origin.origin === apiOrigin,
      "API verification requires a disposable HTTP loopback origin.");
    const response = await fetch(origin.origin + "/api/v1/state", { redirect: "error", signal: AbortSignal.timeout(5000) });
    assert.ok(response.ok && response.headers.get("etag") === current.etag, "API state or revision differs.");
    exact(await response.json(), {
      schemaVersion: SCHEMA_VERSION, revision: current.revision, updatedAt: current.updatedAt, ...backup.state
    }, "API state differs from the migration baseline.");
  }
}

const [action, source, target, trustedDigest, apiOrigin, ...extra] = process.argv.slice(2);
try {
  const usage = "Usage: node vps/data.mjs init-empty DATABASE | preview JSON | seed JSON DATABASE SHA256 | verify JSON DATABASE SHA256 [LOOPBACK_ORIGIN]";
  if (action === "init-empty" && source && !target) {
    initializeState(source);
    console.log(JSON.stringify({ action, schemaVersion: SCHEMA_VERSION }));
  } else {
    const preview = action === "preview" && source && !target;
    assert.ok(preview || (["seed", "verify"].includes(action) && source && target &&
      /^[a-f0-9]{64}$/i.test(trustedDigest ?? "") && (!apiOrigin || action === "verify") && !extra.length), usage);
    const backup = readBackup(source);
    if (!preview) assert.ok(backup.digest === trustedDigest.toLowerCase(), "Source SHA-256 mismatch.");
    const outcome = action === "seed" ? seedMigration(target, backup) : undefined;
    if (action === "verify") await verify(target, backup, apiOrigin);
    console.log(JSON.stringify({
      action, outcome, sha256: backup.digest, byteLength: backup.byteLength,
      ...backup.summary, rawKeys: backup.rawKeys, rawPrimaryParity: backup.rawPrimaryParity, warnings: backup.warnings,
      ...(action === "verify" && { databaseParity: true, sourceProvenanceParity: true, apiParity: Boolean(apiOrigin) })
    }));
  }
} catch (error) {
  console.error(error instanceof InputError || error.code === "ERR_ASSERTION"
    ? error.message : `GymLogg data command failed (${error.code ?? error.name}).`);
  process.exitCode = 1;
}
