# GymLogg backend

The backend uses Node 24 and its built-in SQLite module. The HTTP process binds to
`127.0.0.1`. Production must put it behind the dedicated authenticated Nginx
virtual host. The backend itself trusts loopback access. It starts with writes held
unless `GYMLOGG_WRITE_HOLD=0` is set.

Set `PORT`, `GYMLOGG_DB_PATH` and `GYMLOGG_ORIGIN` before running
`node vps/app.mjs`. For production the origin is `https://gym.sandlund.org`.
Use an out-of-repository database path.

## Production and migration closure

Ett Pass Till 2.0.0 runs at https://gym.sandlund.org on release
`2.0.0-cf661eb`. The unprivileged `gymlogg-production.service` uses Node 24
and binds to `127.0.0.1:33302`. Nginx serves the dedicated HTTPS vhost with
Let's Encrypt and Basic Auth. The application preserves same-origin
validation, conditional writes and durable operation receipts. Production
writes are enabled. The service and server configuration are separate from
the application release.

| Purpose | Production location |
|---|---|
| Versioned application and active symlink | `/opt/gymlogg-production/releases/` and `/opt/gymlogg-production/current` |
| Persistent SQLite | `/var/lib/gymlogg-production/gymlogg.sqlite`, schema 1 |
| Runtime configuration and write hold | `/etc/gymlogg-production/gymlogg.env` and `write-access.conf` in the same directory |
| Deployment templates | [deployment](../deployment/) |

Use the immutable release directory and switch `current` atomically before
restarting GymLogg. Keep application state outside the release. A
schema-compatible rollback switches `current` back and restarts only
GymLogg. Validate Nginx configuration before any proxy change and check
neighboring routes after a reload.

The approved iPhone export was migrated transactionally at revision 2.
SQLite, the API and the original source matched exactly, including order,
legacy grouping, timestamps and raw localStorage provenance. The imported
baseline contained 14 stations, 3 plans, 14 plan items, 25 workouts and
267 history rows. The write-activation probe preserved those records.
Owner activity was present in the final verified snapshot at revision 12,
with 16 stations, 4 plans, 15 plan items, 27 workouts and 269 history rows.

During owner acceptance, the installed iPhone app launched standalone,
registered a workout and saved a readable JSON backup through Save to
Files. A station created on desktop appeared after relaunch and sign-in
on the phone. The iPhone's separate manifest requests still returned HTTP
401 after the HTML correction. Basic Auth remains in front of the manifest
and icons. The app has no service worker or offline mode. Changes from
another device appear after a fresh load in 2.0.0. The refresh work is
listed in the [2.1.0 backlog](../README.md#planerat-för-210).

### Reset production Basic Auth

Run in a private PowerShell terminal with the trusted VPS host key.

```powershell
ssh -o StrictHostKeyChecking=yes -t administrator@85.190.113.10 sudo -n /etc/gymlogg-production/provision-login
```

Enter and confirm a new password at the hidden prompts. Never pass it on
the command line. Use at least six printable characters including uppercase,
lowercase, a decimal digit and a punctuation mark or symbol. Spaces do
not count as symbols. The bcrypt limit is 72 UTF-8 bytes. The owner
accepted the shorter minimum. No GymLogg login rate limit was observed.

Install the [reset script](../deployment/provision-login) from the repository
root on the VPS with `sudo install -o root -g root -m 0700 deployment/provision-login /etc/gymlogg-production/provision-login`.
It requires Python 3 with bcrypt
and expects one existing bcrypt account, `gymlogg` or `urban`. It rejects
reuse of the current password and atomically replaces only GymLogg's htpasswd (root:www-data,
0640) with a single `urban` record. No Nginx reload is needed. It checks
HTTPS access to the UI, state and readiness, anonymous 401 challenges
and rejection of the retired username. Failed checks trigger rollback.
Wait for PASS before closing the terminal. Sign in as `urban` in a fresh
browser session. This reset command requires an existing credential file
and cannot bootstrap a blank recovery host.

### Recovery points

VPSOps owns the `gymlogg-production` manual backup, restricted SFTP
transfer, workstation receipt and recovery runbooks. Both generations
are retained under `E:\VPSBackup\verified\`.

| Generation | Release | Revision | Archive SHA-256 |
|---|---|---:|---|
| `gymlogg-production-20261211-131813` | `2.0.0-82e7442` | 2 | `263746724f3863dd8a2eb4d144a9c03736c5376e0202c30f95297b3b5d7576d0` |
| `gymlogg-production-20261211-154116` | `2.0.0-cf661eb` | 12 | `8c9f631918121fac29e1360bdb7a81a7ad826641338c233f6469f8ad513dbfaf` |

Both workstation archives were restored in isolation. Member checksums,
SQLite integrity, exact state and migration provenance, a fresh ETag
generation, and API parity after restart passed. For a live recovery,
apply both write holds before replacing state and preserve the existing
database and sidecars. Restore the matching release and use the VPSOps
workstation and disaster recovery procedures. Provision Basic Auth and
TLS separately. Recurring backups remain deferred by owner decision.

The GitHub Pages app is the legacy 1.15 deployment. Its public files
matched the legacy `main` branch at closure. Keep VPS release integration
separate from that branch.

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
