# GymLogg backend

The backend uses Node 24 and its built-in SQLite module. The HTTP process binds to
`127.0.0.1`. Production must put it behind the dedicated authenticated Nginx
virtual host. The backend itself trusts loopback access. It starts with writes held
unless `GYMLOGG_WRITE_HOLD=0` is set.

Set `PORT`, `GYMLOGG_DB_PATH` and `GYMLOGG_ORIGIN` before running
`node vps/app.mjs`. For production the origin is `https://gym.sandlund.org`.
Use an out-of-repository database path.

The same HTTP service serves the frontend at `/`. It generates asset URLs
with content hashes and serves HTML, the manifest and API responses with
`private, no-store`. The online-only frontend has no service worker
registration. For an isolated frontend rehearsal, initialize a disposable
database, set the origin to the exact loopback URL and enable writes only
for that rehearsal.

## Migration commands

```text
node vps/data.mjs init-empty DATABASE
node vps/data.mjs preview BACKUP.json
node vps/data.mjs seed BACKUP.json DATABASE APPROVED_SHA256
node vps/data.mjs verify BACKUP.json DATABASE APPROVED_SHA256 [HTTP_LOOPBACK_ORIGIN]
node --test app.test.cjs vps/phase4a.test.mjs
```

Preview reports structure, counts and warnings without printing personal record
values. Seed verifies the approved byte digest, accepts a new or pristine database
and records the entire parsed source, including the original raw storage strings.
Repeating the same seed is safe even after later edits. Verify expects the database
to still match the approved baseline and checks live API parity if given a loopback
origin. Legacy data warnings are reported without changing the source records.

## HTTP contract

Successful state reads return `schemaVersion`, `revision`, `updatedAt`, `stations`,
`plans`, `history`, and `settings`, with a strong ETag. Every response is
`private, no-store`. Keep the ETag exactly as received, including its quotes.

| Route | Request and result |
|---|---|
| `GET /api/v1/state` | Read current state. |
| `GET /api/v1/export` | Get backup format 1 for the current state, including regenerated raw primary keys and preserved extra raw keys. |
| `POST /api/v1/mutations` | Send JSON `{operationId, action, payload}` and `If-Match`. |
| `GET /api/v1/operations/{id}` | Read a committed operation receipt. A missing receipt returns 404. |
| `POST /api/v1/import/preview` | Send the original JSON file bytes as `application/json`. Returns the file digest, current and incoming counts, warnings, and the current ETag. |
| `POST /api/v1/import` | After confirmation, send the same bytes with `X-Backup-SHA256`, `X-Operation-Id` and the preview's `If-Match`. |
| `GET /healthz`, `GET /readyz` | Liveness and readiness. Readiness requires the supported schema and initialized singleton. |

Writes return `{receipt, replayed, state}` and an ETag for the returned current
state. The receipt refers to the original committed revision, even if a replay
returns a newer current state. Operation IDs accept 1 to 128 ASCII letters,
digits, underscores or hyphens. Keep the original operation ID and payload until
the server confirms persistence. An exact retry is acknowledged before checking
the supplied revision. A different payload under the same ID returns 409.
Workout session IDs are also reserved after registration even if the workout
is later deleted.

| Action | Payload |
|---|---|
| `station.upsert`, `plan.upsert` | Station or plan object, including its ID. Plan items are sent in display order. |
| `station.delete`, `plan.delete` | `{id}`. Deleting a station removes its plan references in the same commit. |
| `workout.register` | `{sessionId, planId, ts, date, durationMin, mode, entries}`. Mode is `live` or `historical`. Entries are in plan order and each supplies `stationId` plus strength or cardio values. Historical dates use local noon. |
| `workout.delete` | `{sessionKey}`. Use `id:` followed by the session ID, or JSON encoding of `[date, planName]` for legacy rows. |
| `history.append` | `{rows}` in CSV import order, using the existing CSV history-row shape. |
| `history.clear`, `history.rebuild` | `{confirm: true}`. |

POST requests require the configured Origin. Mutations are limited to 2 MiB.
JSON backup requests and the generated compact backup are limited to 4 MiB.
Missing or stale preconditions return 428 or 412. Invalid data returns 422,
and incompatible operation ID reuse returns 409. A production write hold
returns 503 for mutations and replacement imports while allowing reads and
dry runs. A replacement import stores the preceding document and raw settings
in SQLite in the same transaction. Production backup and restore procedures
will be added in the deployment phase.
