import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "./app.mjs";
import { initializeState, openState, readMigration, readState, seedMigration } from "./database.mjs";
import { inspectBackup, MAX_BACKUP_BYTES, primaryKeys } from "./records.mjs";

const origin = "https://gym.example.test";
const fixture = {
  stations: [
    { id: "s", name: "Bänkpress", defaultWeight: null, defaultSets: 3, defaultReps: 8 },
    { id: "c", name: "Löpband", type: "cardio", defaultWeight: null, defaultSets: null, defaultReps: null }
  ],
  plans: [{ id: "p", name: "Pass Å", items: [
    { stationId: "s", weight: null, sets: 3, reps: 8 },
    { stationId: "c", weight: null, sets: null, reps: null, hours: 0, minutes: 5, seconds: 0, distanceKm: 1.25, comment: "" }
  ] }],
  history: [
    { ts: 1, date: "2026-03-02 14:41", planName: "Äldre", stationName: "Bänkpress", weight: "", sets: "3", reps: "8" },
    { ts: 2, date: "2026-03-02 14:41", planName: "Äldre", stationName: "Löpband", weight: "", sets: "", reps: "",
      type: "cardio", hours: 0, minutes: 4, seconds: 0, distanceKm: 0, comment: "Öppet\nspår" }
  ],
  settings: { ept_theme: null }
};

const empty = { stations: [], plans: [], history: [], settings: {} };
const encode = value => Buffer.from(JSON.stringify(value));
const station = { ...fixture.stations[0], id: "new" };
const backup = state => {
  const raw = Object.fromEntries(Object.entries(primaryKeys).map(([field, key]) => [key, JSON.stringify(state[field], null, 2)]));
  if ("ept_theme" in state.settings) raw.ept_theme = " null ";
  raw.ept_custom = "råtext";
  return encode({
    app: "Ett Pass Till", backupVersion: 1, appVersion: "1.15", exportedAt: "2026-12-11T11:41:24.548Z",
    ...state, localStorage: raw
  });
};

const imported = inspectBackup(backup(fixture));
const workout = {
  sessionId: "workout_1", planId: "p", durationMin: null, ts: 1772540000000, date: "2026-03-03 12:00",
  mode: "historical", entries: [
    { stationId: "s", weight: "", sets: 3, reps: 8 },
    { stationId: "c", hours: 0, minutes: 5, seconds: 0, distanceKm: 0, comment: "Ä" }
  ]
};

const cleanup = new WeakMap();

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), "gymlogg-tests-"));
  const path = join(dir, "test.sqlite");
  const callbacks = [];
  cleanup.set(t, callbacks);
  t.after(async () => {
    for (const close of callbacks.reverse()) await close();
    for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
    rmdirSync(dir);
  });
  return path;
}

async function app(t, dbPath, options = {}) {
  const server = createApp({ dbPath, origin, writeHold: false, ...options });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const stop = async () => {
    if (!server.listening) return;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  };
  cleanup.get(t).push(stop);
  const url = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(url + path);
  const post = (path, body, headers = {}) => fetch(url + "/api/v1/" + path, {
    method: "POST", headers: { "content-type": "application/json", origin, ...headers }, body
  });
  const mutate = (operationId, action, payload, etag) => post("mutations", encode({ operationId, action, payload }),
    etag ? { "if-match": etag } : {});
  const state = async () => {
    const response = await get("/api/v1/state");
    assert.equal(response.status, 200);
    return { etag: response.headers.get("etag"), body: await response.json() };
  };
  return { get, post, mutate, state, stop, url };
}

const collections = ({ stations, plans, history, settings }) => ({ stations, plans, history, settings });

test("liveness and readiness distinguish an absent database from an initialized empty one", async t => {
  const path = directory(t);
  const api = await app(t, path);
  assert.equal((await api.get("/healthz")).status, 200);
  assert.equal((await api.get("/readyz")).status, 503);
  assert.equal((await api.get("/api/v1/state")).status, 503);
  assert.equal(existsSync(path), false);
  initializeState(path);
  assert.throws(() => initializeState(path), { code: "EEXIST" });
  assert.equal((await api.get("/readyz")).status, 200);
  assert.deepEqual(collections((await api.state()).body), empty);
});

test("initial seed preserves exact ordered state, legacy grouping and raw source provenance", async t => {
  const path = directory(t);
  assert.equal(seedMigration(path, imported), "applied");
  assert.equal(seedMigration(path, imported), "already-applied");
  const api = await app(t, path);
  const state = await api.state();
  assert.deepEqual(collections(state.body), fixture);
  assert.equal(state.body.schemaVersion, 1);
  assert.equal(imported.summary.legacySessions, 1);
  assert.deepEqual(imported.rawPrimaryParity, { stations: true, plans: true, history: true });

  const db = openState(path, { readOnly: true });
  try {
    assert.deepEqual(readMigration(db), {
      digest: imported.digest, byteLength: imported.byteLength, source: imported.source
    });
    assert.equal(readState(db).rawSettings.ept_custom, "råtext");
  } finally { db.close(); }
  const deletion = await api.mutate("remove_legacy", "workout.delete",
    { sessionKey: JSON.stringify(["2026-03-02 14:41", "Äldre"]) }, state.etag);
  assert.equal(deletion.status, 200);
  assert.deepEqual((await api.state()).body.history, []);
  assert.equal(seedMigration(path, imported), "already-applied");
  assert.deepEqual((await api.state()).body.history, []);
  assert.throws(() => seedMigration(path, inspectBackup(backup(empty))), { status: 409 });
});

test("compatible import warnings preserve duplicates, unresolved references and legacy values", () => {
  const state = structuredClone(fixture);
  state.history.push({ ...state.history[0] });
  state.plans[0].items.push({ stationId: "removed", weight: null, sets: null, reps: null });
  const result = inspectBackup(backup(state));
  assert.equal(result.summary.duplicates.historyRows, 1);
  assert.equal(result.summary.integrity.missingPlanStationRefs, 1);
  assert.ok(result.warnings.length >= 2);
  assert.deepEqual(result.state, state);
});

test("preview is read-only and replacement checks its digest, revision and complete collections", async t => {
  const path = directory(t);
  seedMigration(path, imported);
  const api = await app(t, path);
  const first = await api.state();
  const bytes = backup(empty);
  const preview = await api.post("import/preview", bytes);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("etag"), first.etag);
  const report = await preview.json();
  assert.equal(report.summary.plans, 0);
  assert.equal(report.current.plans, 1);
  assert.deepEqual(await api.state(), first);
  const headers = { "if-match": first.etag, "x-backup-sha256": report.digest, "x-operation-id": "import_1" };
  assert.equal((await api.post("import", bytes, { ...headers, "x-backup-sha256": "0".repeat(64) })).status, 422);
  assert.equal((await api.post("import", bytes, { ...headers, "if-match": '"stale"' })).status, 412);
  const response = await api.post("import", bytes, headers);
  assert.equal(response.status, 200);
  assert.deepEqual(collections((await response.json()).state), empty);
  const again = await api.post("import", bytes, headers);
  assert.equal((await again.json()).replayed, true);
  assert.deepEqual(collections((await api.state()).body), empty);
  const exported = await api.get("/api/v1/export");
  assert.equal(exported.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(inspectBackup(Buffer.from(await exported.arrayBuffer())).state, empty);
  const db = openState(path, { readOnly: true });
  try {
    const snapshot = db.prepare("SELECT * FROM import_recovery").get();
    assert.deepEqual(JSON.parse(snapshot.previous_document), fixture);
    assert.equal(JSON.parse(snapshot.previous_raw_settings).ept_theme, " null ");
    assert.equal(readMigration(db).digest, imported.digest);
  } finally { db.close(); }
});

test("strict import rejects malformed UTF-8, duplicate members, unsupported formats and missing arrays", async t => {
  const path = directory(t);
  initializeState(path);
  const api = await app(t, path);
  const first = await api.state();
  const rejected = [
    [Buffer.from('{"stations":[],"stati\\u006fns":[],"plans":[],"history":[]}'), 400],
    [Buffer.from([0xff]), 400],
    [Buffer.from('{"stations":[],}'), 400],
    [encode({ ...empty, backupVersion: 3 }), 422],
    [encode({ ...empty, history: null }), 422],
    [encode({ stations: [], plans: [] }), 422],
    [Buffer.from('{"stations":[],"plans":[],"history":[],"settings":{"ept_number":0.100000000000000001}}'), 422],
    [encode({ ...empty, localStorage: { other: "unrelated" } }), 422]
  ];
  for (const [body, status] of rejected) {
    assert.equal((await api.post("import/preview", body)).status, status);
  }
  assert.deepEqual(await api.state(), first);
});

test("concurrent conditional mutations accept one writer and reject the stale writer", async t => {
  const path = directory(t);
  initializeState(path);
  const api = await app(t, path);
  const first = await api.state();
  const responses = await Promise.all([
    api.mutate("one", "station.upsert", station, first.etag),
    api.mutate("two", "station.upsert", { ...station, id: "other" }, first.etag)
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 412]);
  const after = await api.state();
  assert.equal(after.body.revision, first.body.revision + 1);
  assert.equal(after.body.stations.length, 1);
  assert.throws(() => seedMigration(path, imported), { status: 409 });
});

test("lost-response retry and operation lookup survive restart without duplicating workout rows", async t => {
  const path = directory(t);
  seedMigration(path, imported);
  let api = await app(t, path);
  const initial = await api.state();
  // Discard the first write response and retain only the original draft and ETag.
  await (await api.mutate("lost", "workout.register", workout, initial.etag)).body.cancel();
  await api.stop();
  api = await app(t, path);
  const receipt = await (await api.get("/api/v1/operations/lost")).json();
  assert.equal(receipt.revision, initial.body.revision + 1);
  const replay = await api.mutate("lost", "workout.register", workout, initial.etag);
  assert.equal(replay.status, 200);
  const acknowledged = await replay.json();
  assert.equal(acknowledged.replayed, true);
  assert.deepEqual(acknowledged.receipt, receipt);
  assert.equal(acknowledged.state.history.filter(row => row.sessionId === workout.sessionId).length, 2);
  assert.equal((await api.mutate("lost", "workout.register", { ...workout, durationMin: 5 }, initial.etag)).status, 409);

  const current = await api.state();
  assert.equal((await api.mutate("different_key", "workout.register", workout, current.etag)).status, 409);
  assert.equal((await api.mutate("delete", "workout.delete", { sessionKey: "id:workout_1" }, current.etag)).status, 200);
  const deleted = await api.state();
  assert.deepEqual(deleted.body.history, fixture.history);
  assert.equal((await api.mutate("after_delete", "workout.register", workout, deleted.etag)).status, 409);
  assert.deepEqual(await api.state(), deleted);
});

test("a forced receipt failure rolls back state, revision and all workout rows", async t => {
  const path = directory(t);
  seedMigration(path, imported);
  const db = openState(path);
  cleanup.get(t).push(() => db.close());
  db.exec(`CREATE TRIGGER reject_receipt BEFORE INSERT ON operation_receipts
    BEGIN SELECT RAISE(ABORT, 'test receipt failure'); END`);
  const api = await app(t, path);
  const first = await api.state();
  assert.equal((await api.mutate("rollback", "workout.register", workout, first.etag)).status, 503);
  assert.deepEqual(await api.state(), first);
  assert.equal((await api.get("/api/v1/operations/rollback")).status, 404);
  db.exec("DROP TRIGGER reject_receipt");
  assert.equal((await api.mutate("rollback", "workout.register", workout, first.etag)).status, 200);
  const registered = await api.state();
  db.exec(`CREATE TRIGGER reject_delete BEFORE INSERT ON operation_receipts
    BEGIN SELECT RAISE(ABORT, 'test deletion receipt failure'); END`);
  assert.equal((await api.mutate("delete", "workout.delete", { sessionKey: "id:workout_1" }, registered.etag)).status, 503);
  assert.deepEqual(await api.state(), registered);
});

test("a forced pre-import snapshot failure rolls back replacement and its receipt", async t => {
  const path = directory(t);
  seedMigration(path, imported);
  const db = openState(path);
  cleanup.get(t).push(() => db.close());
  db.exec(`CREATE TRIGGER reject_snapshot BEFORE INSERT ON import_recovery
    BEGIN SELECT RAISE(ABORT, 'test import recovery failure'); END`);
  const api = await app(t, path);
  const first = await api.state();
  const bytes = backup(empty);
  const response = await api.post("import", bytes, {
    "if-match": first.etag, "x-backup-sha256": inspectBackup(bytes).digest, "x-operation-id": "rollback_import"
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await api.state(), first);
  assert.equal((await api.get("/api/v1/operations/rollback_import")).status, 404);
  assert.equal(db.prepare("SELECT count(*) AS total FROM import_recovery").get().total, 0);
});

test("same-origin, content-type, request-size, precondition and write-hold safeguards", async t => {
  const path = directory(t);
  initializeState(path);
  const api = await app(t, path);
  const first = await api.state();
  assert.equal((await api.post("import/preview", backup(empty), { origin: "https://other.invalid" })).status, 403);
  assert.equal((await api.post("import/preview", backup(empty), { "content-type": "text/plain" })).status, 415);
  assert.equal((await api.post("import/preview", Buffer.alloc(MAX_BACKUP_BYTES + 1))).status, 413);
  try {
    const streamed = await fetch(api.url + "/api/v1/import/preview", {
      method: "POST", headers: { origin, "content-type": "application/json" }, duplex: "half",
      body: new ReadableStream({ start(controller) { controller.enqueue(Buffer.alloc(MAX_BACKUP_BYTES + 1)); controller.close(); } })
    });
    assert.equal(streamed.status, 413);
  } catch (error) {
    // Closing an oversized upload early can reset the socket before fetch reads the response.
    assert.equal(error.cause?.code, "ECONNRESET");
  }
  assert.equal((await api.mutate("write", "station.upsert", station)).status, 428);
  assert.deepEqual(await api.state(), first);
  await api.stop();
  const held = await app(t, path, { writeHold: true });
  assert.equal((await held.mutate("write", "station.upsert", station, first.etag)).status, 503);
  const bytes = backup(empty);
  assert.equal((await held.post("import/preview", bytes)).status, 200);
  assert.equal((await held.post("import", bytes, {
    "if-match": first.etag, "x-backup-sha256": inspectBackup(bytes).digest, "x-operation-id": "held"
  })).status, 503);
  assert.deepEqual(await held.state(), first);
});

test("action validation rejects partial workouts, invalid dates and missing references, with no partial state", async t => {
  const path = directory(t);
  seedMigration(path, imported);
  const api = await app(t, path);
  const first = await api.state();
  for (const payload of [
    { ...workout, entries: [workout.entries[0]] },
    { ...workout, date: "2026-02-30 12:00" },
    { ...workout, entries: [workout.entries[0], { ...workout.entries[1], minutes: 60 }] }
  ]) {
    assert.equal((await api.mutate("bad_workout", "workout.register", payload, first.etag)).status, 422);
  }
  assert.equal((await api.mutate("plan", "plan.upsert", { id: "new_plan", name: "New",
    items: [{ stationId: "missing", weight: null, sets: null, reps: null }] }, first.etag)).status, 422);
  assert.equal((await api.mutate("history", "history.clear", {}, first.etag)).status, 422);
  assert.deepEqual(await api.state(), first);
  await api.mutate("station", "station.delete", { id: "s" }, first.etag);
  const after = await api.state();
  assert.deepEqual(after.body.plans[0].items.map(item => item.stationId), ["c"]);
  assert.deepEqual(after.body.history, fixture.history);
});

test("CSV append, rebuild and confirmed clear preserve the legacy row and collection semantics", async t => {
  const path = directory(t);
  initializeState(path);
  const api = await app(t, path);
  const initial = await api.state();
  const rows = fixture.history.map(row => ({ ...row, durationMin: null }));
  const append = await api.mutate("csv", "history.append", { rows }, initial.etag);
  assert.equal(append.status, 200);
  assert.deepEqual((await append.json()).state.history, rows);
  const rebuild = await api.mutate("rebuild", "history.rebuild", { confirm: true }, append.headers.get("etag"));
  assert.equal(rebuild.status, 200);
  const rebuilt = (await rebuild.json()).state;
  assert.equal(rebuilt.stations.length, 2);
  assert.equal(rebuilt.plans[0].items.length, 2);
  assert.deepEqual(rebuilt.history, rows);
  const clear = await api.mutate("clear", "history.clear", { confirm: true }, rebuild.headers.get("etag"));
  assert.equal(clear.status, 200);
  const cleared = (await clear.json()).state;
  assert.deepEqual(cleared.history, []);
  assert.deepEqual(cleared.plans, rebuilt.plans);
});
