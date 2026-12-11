import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export const MAX_BACKUP_BYTES = 4 * 1024 * 1024;
export const primaryKeys = {
  stations: "ept_stations_v1", plans: "ept_plans_v1", history: "ept_history_v1"
};
export const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
export const emptyState = () => ({ stations: [], plans: [], history: [], settings: {} });

export class InputError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

export function requireInput(condition, message, status) {
  if (!condition) throw new InputError(message, status);
}

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const string = value => typeof value === "string";
const text = value => string(value) && value.trim().length > 0;
const number = value => typeof value === "number" && Number.isFinite(value);
const integer = value => Number.isSafeInteger(value);
const metric = value => number(value) && value >= 0;
const count = value => integer(value) && value >= 0;
const positive = value => count(value) && value > 0;
const choice = value => value === "strength" || value === "cardio";
const nullable = check => value => value === null || check(value);
const blankable = check => value => value === "" || check(value);
const legacyMeasure = value => value === null || string(value) || number(value);
const id = value => text(value) && value.length <= 256;
const settingsKey = key => key.startsWith("ept_") && !Object.values(primaryKeys).includes(key);

function decimalValue(token) {
  const [mantissa, exponent = "0"] = token.toLowerCase().split("e");
  const negative = mantissa.startsWith("-");
  const [whole, fraction = ""] = (negative ? mantissa.slice(1) : mantissa).split(".");
  const digits = (whole + fraction).replace(/^0+/, "");
  const significant = digits.replace(/0+$/, "");
  if (!significant) return "0";
  const power = Number(exponent) - fraction.length + digits.length - significant.length;
  return `${negative ? "-" : ""}${significant}e${power}`;
}

// Check the JSON grammar and duplicate members before JSON.parse loses evidence.
export function parseJson(bytes, limit = MAX_BACKUP_BYTES) {
  requireInput(bytes.length <= limit, "JSON exceeds the size limit.", 413);
  let source;
  try { source = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new InputError("Expected UTF-8 JSON.", 400); }
  const token = /[ \t\r\n]*("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}\[\]:,])/y;
  let end = 0;
  function next() {
    token.lastIndex = end;
    const match = token.exec(source);
    if (!match) return undefined;
    end = token.lastIndex;
    return match[1];
  }
  function scan(value, depth) {
    requireInput(depth <= 80, "JSON is nested too deeply.", 400);
    if (value === "{" || value === "[") {
      const members = value === "{" ? new Set() : null;
      const close = members ? "}" : "]";
      let entry = next();
      if (entry === close) return;
      while (true) {
        if (members) {
          requireInput(entry?.startsWith('"') && next() === ":", "Invalid JSON member.", 400);
          const key = JSON.parse(entry);
          requireInput(!members.has(key), "Duplicate JSON object member.", 400);
          members.add(key);
          entry = next();
        }
        scan(entry, depth + 1);
        const separator = next();
        if (separator === close) return;
        requireInput(separator === ",", "Invalid JSON separator.", 400);
        entry = next();
      }
    }
    requireInput(value && !"}]:,".includes(value), "Invalid JSON value.", 400);
    if (/^[-\d]/.test(value)) {
      const parsed = Number(value);
      requireInput(Number.isFinite(parsed) && (!Number.isInteger(parsed) || integer(parsed))
        && !Object.is(parsed, -0)
        && decimalValue(value) === decimalValue(String(parsed)),
      "JSON number cannot be preserved safely.");
    }
  }
  scan(next(), 0);
  requireInput(/^[ \t\r\n]*$/.test(source.slice(end)), "Unexpected content after JSON.", 400);
  return JSON.parse(source);
}

function shape(value, required, optional = {}, allowExtra = false) {
  requireInput(object(value), "Expected an object.");
  for (const [key, check] of Object.entries(required)) {
    requireInput(Object.hasOwn(value, key) && check(value[key]), `Invalid or missing ${key}.`);
  }
  for (const [key, entry] of Object.entries(value)) {
    if (Object.hasOwn(required, key)) continue;
    if (Object.hasOwn(optional, key)) requireInput(optional[key](entry), `Invalid ${key}.`);
    else requireInput(allowExtra, "Unexpected field.");
  }
}

const cardio = {
  hours: count, minutes: value => count(value) && value <= 59,
  seconds: value => count(value) && value <= 59, distanceKm: metric, comment: string
};
const strength = { weight: nullable(metric), sets: nullable(positive), reps: nullable(positive) };
const legacyStrength = { weight: legacyMeasure, sets: legacyMeasure, reps: legacyMeasure };
const defaults = {
  defaultWeight: nullable(metric), defaultSets: nullable(positive), defaultReps: nullable(positive)
};
const legacyDefaults = {
  defaultWeight: legacyMeasure, defaultSets: legacyMeasure, defaultReps: legacyMeasure
};
const legacyCardio = {
  hours: legacyMeasure, minutes: legacyMeasure, seconds: legacyMeasure,
  distanceKm: legacyMeasure, comment: nullable(string)
};

export function validDate(value) {
  if (!string(value) || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/.test(value)) return false;
  const iso = value.replace(" ", "T");
  const time = new Date(iso + "Z");
  return Number.isFinite(time.getTime()) && time.toISOString().startsWith(iso);
}

const validTimestamp = value => integer(value) && Math.abs(value) <= 8_640_000_000_000_000;

function station(value, legacy) {
  shape(value, { id, name: legacy ? string : text, ...(legacy ? legacyDefaults : defaults) },
    { type: choice }, legacy);
}

function plan(value, legacy, stationIds) {
  shape(value, { id, name: legacy ? string : text, items: Array.isArray }, {}, legacy);
  for (const item of value.items) {
    shape(item, { stationId: id, ...(legacy ? legacyStrength : strength) },
      legacy ? legacyCardio : cardio, legacy);
    if (!legacy) requireInput(stationIds.has(item.stationId), "Plan item references an unknown station.");
  }
}

function legacyRow(value) {
  shape(value, { ts: validTimestamp, date: string, planName: string, stationName: string, ...legacyStrength },
    { sessionId: nullable(blankable(id)), planId: nullable(blankable(id)),
      durationMin: nullable(count), type: choice, ...legacyCardio }, true);
}

export const sessionKey = row => row.sessionId ? "id:" + row.sessionId : JSON.stringify([row.date, row.planName]);

export function validateState(state) {
  shape(state, { stations: Array.isArray, plans: Array.isArray, history: Array.isArray, settings: object });
  for (const value of state.stations) station(value, true);
  for (const value of state.plans) plan(value, true);
  for (const value of state.history) legacyRow(value);
  requireInput(Object.keys(state.settings).every(settingsKey), "Invalid settings key.");
  return state;
}

export function exportBackup(state, rawSettings, exportedAt = new Date().toISOString()) {
  const raw = { ...rawSettings };
  for (const [collection, key] of Object.entries(primaryKeys)) raw[key] = JSON.stringify(state[collection]);
  return { app: "Ett Pass Till", backupVersion: 1, appVersion: "2.0.0",
    exportedAt, ...state, localStorage: raw };
}

export function requireExportable(state, rawSettings) {
  requireInput(Buffer.byteLength(JSON.stringify(exportBackup(state, rawSettings))) <= MAX_BACKUP_BYTES,
    "State would exceed the JSON backup size limit.", 413);
}

function fingerprint(value) {
  if (Array.isArray(value)) return "[" + value.map(fingerprint).join(",") + "]";
  if (object(value)) {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + fingerprint(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

export const requestHash = value => sha256(fingerprint(value));
const excess = values => values.length - new Set(values).size;

export function summarize(state) {
  const { stations, plans, history, settings } = state;
  const stationIds = new Set(stations.map(entry => entry.id));
  const planIds = new Set(plans.map(entry => entry.id));
  const items = plans.flatMap(entry => entry.items);
  const sessions = new Map();
  const inconsistent = new Set();
  let first = null;
  let latest = null;
  let invalidDates = 0;
  for (const row of history) {
    const key = sessionKey(row);
    const metadata = JSON.stringify([row.date, row.planId, row.planName, row.durationMin, row.ts]);
    if (row.sessionId && sessions.has(key) && sessions.get(key) !== metadata) inconsistent.add(key);
    sessions.set(key, metadata);
    if (validDate(row.date)) {
      if (!first || row.date < first) first = row.date;
      if (!latest || row.date > latest) latest = row.date;
    } else invalidDates++;
  }
  const modern = [...sessions.keys()].filter(key => key.startsWith("id:")).length;
  return {
    stations: stations.length, plans: plans.length, planItems: items.length,
    historyRows: history.length, workoutSessions: sessions.size,
    modernSessions: modern, legacySessions: sessions.size - modern, firstWorkout: first, latestWorkout: latest,
    settingsKeys: Object.keys(settings).length,
    duplicates: {
      stations: excess(stations.map(fingerprint)), plans: excess(plans.map(fingerprint)),
      planItems: plans.reduce((total, entry) => total + excess(entry.items.map(fingerprint)), 0),
      historyRows: excess(history.map(fingerprint)),
      stationIds: stations.length - stationIds.size, planIds: plans.length - planIds.size,
      stationRefsWithinPlans: plans.reduce((total, entry) => total + excess(entry.items.map(item => item.stationId)), 0)
    },
    integrity: {
      missingPlanStationRefs: items.filter(item => !stationIds.has(item.stationId)).length,
      missingHistoryPlanRefs: history.filter(row => row.planId && !planIds.has(row.planId)).length,
      inconsistentModernSessions: inconsistent.size, invalidDates
    }
  };
}

export function inspectBackup(bytes) {
  const source = parseJson(bytes);
  shape(source, { stations: Array.isArray, plans: Array.isArray, history: Array.isArray },
    { app: value => value === "Ett Pass Till", backupVersion: value => value === 1,
      appVersion: text, exportedAt: value => string(value) && Number.isFinite(Date.parse(value)),
      settings: object, localStorage: object });
  const state = validateState({
    stations: source.stations, plans: source.plans, history: source.history, settings: source.settings ?? {}
  });
  const warnings = [];
  const raw = source.localStorage ?? {};
  const rawPrimaryParity = {};
  for (const [key, value] of Object.entries(raw)) {
    requireInput(key.startsWith("ept_") && string(value), "Invalid raw localStorage entry.");
  }
  for (const [collection, key] of Object.entries(primaryKeys)) {
    if (!Object.hasOwn(raw, key)) continue;
    let matches = false;
    try { matches = isDeepStrictEqual(parseJson(Buffer.from(raw[key])), state[collection]); }
    catch (error) { if (!(error instanceof InputError)) throw error; }
    rawPrimaryParity[collection] = matches;
    if (!matches) warnings.push(`Raw ${collection} differs from the top-level collection.`);
  }
  requireExportable(state, Object.fromEntries(Object.entries(raw).filter(([key]) => settingsKey(key))));
  const summary = summarize(state);
  for (const [key, value] of Object.entries({ ...summary.duplicates, ...summary.integrity })) {
    if (value) warnings.push(`${key}: ${value}`);
  }
  return {
    state, source, digest: sha256(bytes), byteLength: bytes.length, summary,
    rawKeys: Object.keys(raw), rawPrimaryParity, warnings
  };
}

function find(records, key) {
  const matches = records.filter(record => record.id === key);
  requireInput(matches.length <= 1, "The ID is ambiguous in the imported data.", 409);
  return matches[0];
}

function existing(records, key) {
  const record = find(records, key);
  requireInput(record, "Record not found.", 404);
  return record;
}

function upsert(records, record) {
  const current = find(records, record.id);
  if (current) records[records.indexOf(current)] = { ...current, ...record };
  else records.push(record);
}

function register(state, payload) {
  shape(payload, { sessionId: id, planId: id, durationMin: nullable(count),
    ts: validTimestamp, date: validDate, entries: Array.isArray, mode: value => value === "live" || value === "historical" });
  const { entries, mode, ...session } = payload;
  requireInput(!state.history.some(row => row.sessionId === session.sessionId), "Workout session already exists.", 409);
  const selected = existing(state.plans, session.planId);
  requireInput(entries.length > 0 && entries.length === selected.items.length, "Provide one entry per plan item.");
  if (mode === "historical") requireInput(session.date.endsWith(" 12:00"), "Historical dates must use local noon.");
  const rows = entries.map((entry, index) => {
    const stationId = selected.items[index].stationId;
    const current = existing(state.stations, stationId);
    const isCardio = current.type === "cardio";
    shape(entry, { stationId: value => value === stationId,
      ...(isCardio ? cardio : { weight: blankable(metric), sets: blankable(positive), reps: blankable(positive) }) });
    const { stationId: _stationId, ...values } = entry;
    return {
      ...session, planName: selected.name, stationName: current.name,
      ...(isCardio ? { type: "cardio", ...values, weight: "", sets: "", reps: "" } : values)
    };
  });
  state.history = [...(mode === "live" ? rows.reverse() : rows), ...state.history];
  if (mode === "historical") state.history.sort(compareHistory);
}

function historyTime(row) {
  return validDate(row.date) ? Date.parse(row.date.replace(" ", "T") + "Z") : row.ts;
}

const compareHistory = (left, right) => historyTime(right) - historyTime(left);
const numericLegacy = value => value === "" || value == null || !Number.isFinite(Number(value)) ? null : Number(value);

function rebuild(state) {
  const stationKey = (type, name) => JSON.stringify([type ?? "strength", name]);
  const stations = new Map(state.stations.map(entry => [stationKey(entry.type, entry.name), entry]));
  const plans = new Map(state.plans.map(entry => [entry.name, entry]));
  const seen = new Set();
  for (const row of [...state.history].sort(compareHistory)) {
    const name = row.stationName.trim();
    const planName = row.planName.trim();
    if (!name) continue;
    const key = stationKey(row.type, name);
    const weight = numericLegacy(row.weight);
    const sets = numericLegacy(row.sets);
    const reps = numericLegacy(row.reps);
    if (!stations.has(key)) {
      const entry = { id: randomUUID(), name, type: row.type ?? "strength",
        defaultWeight: weight, defaultSets: sets, defaultReps: reps };
      stations.set(key, entry);
      state.stations.push(entry);
    }
    if (!planName) continue;
    if (!plans.has(planName)) {
      const entry = { id: randomUUID(), name: planName, items: [] };
      plans.set(planName, entry);
      state.plans.push(entry);
    }
    const target = plans.get(planName);
    const stationId = stations.get(key).id;
    const pair = JSON.stringify([target.id, stationId]);
    if (seen.has(pair)) continue;
    seen.add(pair);
    const cardioValues = row.type === "cardio"
      ? Object.fromEntries(Object.keys(cardio).map(field => [field, row[field] ?? (field === "comment" ? "" : 0)]))
      : {};
    target.items.push({ stationId, ...cardioValues, weight, sets, reps });
  }
}

export const validOperationId = value => string(value) && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

export function applyMutation(state, action, payload) {
  switch (action) {
    case "station.upsert":
      station(payload, false);
      upsert(state.stations, payload);
      break;
    case "station.delete":
      shape(payload, { id });
      existing(state.stations, payload.id);
      state.stations = state.stations.filter(entry => entry.id !== payload.id);
      for (const entry of state.plans) entry.items = entry.items.filter(item => item.stationId !== payload.id);
      break;
    case "plan.upsert":
      plan(payload, false, new Set(state.stations.map(entry => entry.id)));
      upsert(state.plans, payload);
      break;
    case "plan.delete":
      shape(payload, { id });
      existing(state.plans, payload.id);
      state.plans = state.plans.filter(entry => entry.id !== payload.id);
      break;
    case "workout.register":
      register(state, payload);
      break;
    case "workout.delete": {
      shape(payload, { sessionKey: text });
      const remaining = state.history.filter(row => sessionKey(row) !== payload.sessionKey);
      requireInput(remaining.length < state.history.length, "Workout not found.", 404);
      state.history = remaining;
      break;
    }
    case "history.clear":
      shape(payload, { confirm: value => value === true });
      state.history = [];
      break;
    case "history.append":
      shape(payload, { rows: value => Array.isArray(value) && value.length > 0 });
      for (const row of payload.rows) {
        shape(row, { ts: validTimestamp, date: string, planName: string, stationName: string,
          weight: string, sets: string, reps: string },
        { durationMin: value => value === null, type: value => value === "cardio", ...cardio });
        if (row.type === "cardio") {
          requireInput(Object.keys(cardio).every(key => Object.hasOwn(row, key)), "Incomplete cardio row.");
        } else {
          requireInput(!Object.keys(cardio).some(key => Object.hasOwn(row, key)), "Cardio fields require cardio type.");
        }
      }
      state.history = [...payload.rows, ...state.history];
      break;
    case "history.rebuild":
      shape(payload, { confirm: value => value === true });
      rebuild(state);
      break;
    default:
      throw new InputError("Unknown mutation action.");
  }
  return validateState(state);
}
