import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, unlinkSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { InputError, emptyState, primaryKeys, requireExportable, requireInput } from "./records.mjs";

export const SCHEMA_VERSION = 1;

function transaction(db, work) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function checkReady(db) {
  if (db.prepare("PRAGMA user_version").get().user_version !== SCHEMA_VERSION ||
    !db.prepare("SELECT 1 FROM gymlogg_state WHERE id = 1").get()) {
    throw new Error("GymLogg database is not initialized at the supported schema.");
  }
  db.prepare("SELECT operation_id FROM operation_receipts LIMIT 0").all();
  db.prepare("SELECT source_sha256 FROM migration_source LIMIT 0").all();
  db.prepare("SELECT previous_document FROM import_recovery LIMIT 0").all();
}

export function openState(path, { readOnly = false } = {}) {
  const probe = new DatabaseSync(path, { readOnly: true });
  try {
    checkReady(probe);
  } catch (error) {
    probe.close();
    throw error;
  }
  if (readOnly) return probe;
  probe.close();
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function initializeState(path) {
  closeSync(openSync(path, "wx", 0o600));
  let db;
  try {
    db = new DatabaseSync(path);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL");
    transaction(db, () => {
      db.exec(`
        CREATE TABLE gymlogg_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          generation TEXT NOT NULL,
          revision INTEGER NOT NULL CHECK (revision >= 1),
          document TEXT NOT NULL CHECK (json_valid(document)),
          raw_settings TEXT NOT NULL CHECK (json_valid(raw_settings)),
          updated_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE migration_source (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          source_sha256 TEXT NOT NULL,
          byte_length INTEGER NOT NULL,
          source_document TEXT NOT NULL CHECK (json_valid(source_document))
        ) STRICT;
        CREATE TABLE operation_receipts (
          operation_id TEXT PRIMARY KEY NOT NULL,
          request_hash TEXT NOT NULL,
          workout_id TEXT UNIQUE,
          generation TEXT NOT NULL,
          revision INTEGER NOT NULL,
          committed_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE import_recovery (
          operation_id TEXT PRIMARY KEY NOT NULL REFERENCES operation_receipts(operation_id),
          generation TEXT NOT NULL,
          previous_revision INTEGER NOT NULL,
          previous_document TEXT NOT NULL CHECK (json_valid(previous_document)),
          previous_raw_settings TEXT NOT NULL CHECK (json_valid(previous_raw_settings)),
          incoming_sha256 TEXT NOT NULL
        ) STRICT;
        PRAGMA user_version = ${SCHEMA_VERSION};
      `);
      db.prepare("INSERT INTO gymlogg_state VALUES (1, ?, 1, ?, '{}', ?)")
        .run(randomUUID(), JSON.stringify(emptyState()), new Date().toISOString());
    });
  } catch (error) {
    db?.close();
    unlinkSync(path);
    throw error;
  }
  db.close();
}

const etagFor = (generation, revision) => `"${generation}-${revision}"`;

export function readState(db) {
  const row = db.prepare("SELECT * FROM gymlogg_state WHERE id = 1").get();
  return {
    state: JSON.parse(row.document), rawSettings: JSON.parse(row.raw_settings),
    revision: row.revision, etag: etagFor(row.generation, row.revision),
    generation: row.generation, updatedAt: row.updated_at
  };
}

export function readMigration(db) {
  const row = db.prepare("SELECT * FROM migration_source WHERE id = 1").get();
  return row && { digest: row.source_sha256, byteLength: row.byte_length, source: JSON.parse(row.source_document) };
}

function rawSettingsOf(source) {
  return Object.fromEntries(Object.entries(source.localStorage ?? {})
    .filter(([key]) => !Object.values(primaryKeys).includes(key)));
}

function writeState(db, state, rawSettings) {
  requireExportable(state, rawSettings);
  db.prepare(`UPDATE gymlogg_state SET document = ?, raw_settings = ?, revision = revision + 1,
    updated_at = ? WHERE id = 1`).run(JSON.stringify(state), JSON.stringify(rawSettings), new Date().toISOString());
  return readState(db);
}

export function seedMigration(path, backup) {
  if (!existsSync(path)) {
    try { initializeState(path); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
  const db = openState(path);
  try {
    return transaction(db, () => {
      const prior = readMigration(db);
      if (prior) {
        requireInput(prior.digest === backup.digest, "A different migration source is already recorded.", 409);
        return "already-applied";
      }
      const current = readState(db);
      requireInput(current.revision === 1, "Initial migration requires a pristine database.", 409);
      writeState(db, backup.state, rawSettingsOf(backup.source));
      db.prepare("INSERT INTO migration_source VALUES (1, ?, ?, ?)")
        .run(backup.digest, backup.byteLength, JSON.stringify(backup.source));
      return "applied";
    });
  } finally {
    db.close();
  }
}

function receiptRow(db, operationId) {
  return db.prepare("SELECT * FROM operation_receipts WHERE operation_id = ?").get(operationId);
}

function publicReceipt(row) {
  return { operationId: row.operation_id, revision: row.revision,
    etag: etagFor(row.generation, row.revision), committedAt: row.committed_at };
}

export function readReceipt(db, operationId) {
  const row = receiptRow(db, operationId);
  return row && publicReceipt(row);
}

export function commitOperation(db, { operationId, hash, expected, mutate, backup, workoutId = null }) {
  requireInput(expected, "If-Match is required.", 428);
  return transaction(db, () => {
    const prior = receiptRow(db, operationId);
    if (prior) {
      requireInput(prior.request_hash === hash, "Operation ID has already been used with a different payload.", 409);
      return { receipt: publicReceipt(prior), replayed: true, current: readState(db) };
    }

    const before = readState(db);
    if (before.etag !== expected) throw new InputError("State has changed.", 412);
    const state = backup ? backup.state : mutate(structuredClone(before.state));
    if (workoutId !== null) {
      requireInput(!db.prepare("SELECT 1 FROM operation_receipts WHERE workout_id = ?").get(workoutId),
        "Workout has already been registered.", 409);
    }
    const rawSettings = backup ? rawSettingsOf(backup.source) : before.rawSettings;
    const current = writeState(db, state, rawSettings);
    db.prepare("INSERT INTO operation_receipts VALUES (?, ?, ?, ?, ?, ?)")
      .run(operationId, hash, workoutId, current.generation, current.revision, current.updatedAt);
    if (backup) {
      db.prepare("INSERT INTO import_recovery VALUES (?, ?, ?, ?, ?, ?)")
        .run(operationId, before.generation, before.revision, JSON.stringify(before.state),
          JSON.stringify(before.rawSettings), backup.digest);
    }
    return { receipt: readReceipt(db, operationId), replayed: false, current };
  });
}
