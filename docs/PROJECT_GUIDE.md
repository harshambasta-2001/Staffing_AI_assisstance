# Tideway Staffing: project and server guide

This is a small full-stack staffing dashboard. React runs in the browser, while a Node HTTP server owns all business decisions and persists data in SQLite. The browser never writes directly to the database.

## The short version

```text
Browser (React)
  │  GET/POST /api/... and EventSource /events
  ▼
server/http/app.ts        creates the HTTP server and selects a route
  ▼
server/http/routes.ts     turns one endpoint into one workflow call
  ▼
server/workflows/staffing.ts
  │  validates the use case and runs one DB transaction
  ├────────► server/domain/rules.ts     permissions and business rules
  └────────► server/storage/sqlite.ts   schema, seed, and SQL statements
                         │
                         ▼
                    SQLite database

After a successful change, routes publish a complete new snapshot through
server/http/live.ts. Every open dashboard for that shift receives it.
```

`shared/` is the boundary shared by browser and server: it defines the data shape and worker-state transitions. The client uses it to render valid controls; the server uses it again to enforce those rules.

## How the server starts

`npm start` first runs `scripts/build.mjs`, which bundles the React app into `dist/client/`. It then runs `server/main.ts`.

`server/main.ts` reads these environment variables and calls `createApp()`:

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Network interface to listen on |
| `PORT` | `3000` | HTTP port |
| `DATABASE_PATH` | `data/staffing.sqlite` | SQLite file path |
| `PREVIEW_PASSWORD` | unset | Enables HTTP Basic Auth for a public preview |
| `LLM_API_KEY`, `LLM_MODEL` | unset | Enables model-backed assistant requests |
| `LLM_API_URL` | OpenAI-compatible Chat Completions URL | Optional model endpoint override |

`server/http/app.ts` opens the database once, creates the live-update hub once, and creates Node's `http` server. For each request it:

1. Checks the optional preview password.
2. Reads `X-Demo-Role` (`viewer` is the API default) for API requests.
3. Matches the URL and method against `server/http/routes.ts`.
4. Lets the route call a workflow and send a response.
5. Serves `index.html` and compiled `/assets/*` files for browser navigation.
6. Converts known errors into JSON; unexpected errors become HTTP 500.

On `SIGINT` or `SIGTERM`, `main.ts` closes SSE clients, the HTTP server, and SQLite cleanly.

## A request, end to end

### Loading the dashboard

1. `index.html` loads `/assets/app.js` and `/assets/app.css`.
2. `client/main.tsx` mounts `<App />`.
3. `client/staffing/useShift.ts` does both of the following for `shift-001`:
   - fetches `GET /api/shifts/shift-001` for an initial snapshot;
   - opens `GET /api/shifts/shift-001/events` with `EventSource` for live snapshots.
4. The route calls `staffing.snapshot()`. The workflow reads a consistent snapshot inside a SQLite read transaction.
5. The UI renders roster, counts, and activity from that one snapshot.

The client keeps the largest `revision` it has seen. This prevents a slow initial fetch or POST response from overwriting a newer SSE update.

### Manager invites a worker

```text
Roster "Invite"
  → useShift.invite()
  → POST /api/shifts/:shiftId/workers/:workerId/invite
     with X-Demo-Role: manager and Idempotency-Key
  → routes.ts calls staffing.invite()
  → workflow checks role, shift, worker, state, and request key
  → sqlite.ts inserts assignment + activity (+ receipt) in one transaction
  → route publishes the committed snapshot over SSE
  → POST response updates the initiating page immediately
  → SSE updates other open pages for that shift
```

Worker actions take the same path, but require `X-Demo-Role: worker`, a matching `X-Demo-Worker-Id`, and an `Idempotency-Key`. `availableActions()` determines whether an action is valid; SQLite constraints provide a final data-integrity backstop.

### Live updates

`server/http/live.ts` uses Server-Sent Events (SSE), not WebSockets. A new stream is registered and immediately receives a complete snapshot, so the small gap between the client’s initial fetch and opening the stream cannot lose an update. Each connection follows one shift. The hub sends a heartbeat every 15 seconds and retains only the newest pending snapshot for a slow client. Browser `EventSource` reconnects automatically.

### Assistant requests

The browser posts `{ "message": "..." }` to `/api/shifts/:shiftId/assistant`. The route obtains a fresh server-side snapshot; it never accepts snapshot data supplied by the browser. `server/assistant.ts` answers common staffing questions deterministically from that snapshot. Other requests may call the configured model and accept only a constrained JSON response. The model may suggest worker IDs, but it cannot change data. The UI always asks the manager to confirm, then uses the regular invitation endpoint.

## Server-side files

| File | Responsibility | Read this when… |
| --- | --- | --- |
| `server/main.ts` | Process entry point: reads environment settings, starts listening, handles shutdown signals. | You need to change host, port, DB location, or startup behavior. |
| `server/http/app.ts` | HTTP server setup, optional Basic Auth, role-header parsing, route matching, static files, and top-level error handling. | You need middleware-like behavior, static files, or cross-cutting HTTP handling. |
| `server/http/routes.ts` | Declarative list of every endpoint. It parses request-specific data, calls a workflow, publishes successful writes, and serializes the result. | You are adding or changing an API endpoint. |
| `server/http/responses.ts` | `ApiError`, domain-error-to-status mapping, and JSON response helper. | You add an error code or want consistent HTTP errors. |
| `server/http/live.ts` | In-memory SSE subscriber registry, initial snapshots, heartbeats, publication, and shutdown. | You change live-update behavior. |
| `server/workflows/staffing.ts` | Application use cases: list shifts, create a snapshot, invite, worker action, and reset. Every write is transactional. | You add a business operation or need to see the real use-case flow. |
| `server/domain/rules.ts` | Pure staffing rules: authorization, existence checks, idempotency-key validation, invitation eligibility, and counts. No HTTP or SQL. | You change business policy or validation. |
| `server/storage/sqlite.ts` | SQLite schema/versioning, seed data, transaction helper, prepared SQL, and persistence operations. | You alter tables, seed data, or a query. |
| `server/assistant.ts` | Builds the safe model prompt, calls the compatible chat endpoint, validates model JSON, and computes deterministic staffing answers. | You modify assistant behavior or LLM configuration. |

## Client-side files

| File | Responsibility |
| --- | --- |
| `client/main.tsx` | Browser entry point: imports global CSS and mounts React. |
| `client/App.tsx` | App shell, demo-role/worker selection stored in `sessionStorage`, overview/activity navigation, and selecting manager/viewer/worker screen. |
| `client/staffing/useShift.ts` | Central data hook. Loads the snapshot, owns SSE lifecycle and connection state, prevents stale revisions, and makes all POST requests. |
| `client/staffing/ShiftHeader.tsx` | Shift title, location, time, live status, accepted crew slots, and staffing metrics. |
| `client/staffing/Roster.tsx` | Manager/viewer roster table, invite and reset interactions, feedback messages, and assistant placement. |
| `client/staffing/WorkerShift.tsx` | Worker’s personal shift screen, permitted action buttons, progress steps, and action errors. |
| `client/staffing/ManagerAssistant.tsx` | Assistant conversation UI, ambiguous-person selection, and explicit invitation confirmation/retry. |
| `client/staffing/Activity.tsx` | Newest-first activity timeline, grouped by the shift’s local calendar day. |
| `client/staffing/WorkerStatus.tsx` | Converts an assignment into the displayed state and renders an animated status badge. Attendance overrides participation once checked in/out. |
| `client/staffing/format.ts` | Formats instants in the shift’s configured time zone, not the viewer’s machine time zone. |
| `client/ui/Portrait.tsx` | Maps known worker IDs to bundled photos and falls back to initials if an image fails or is unknown. |
| `client/ui/Icons.tsx` | Reusable inline SVG icons and decorative venue-plan graphic. |
| `client/ui/PhoneFrame.tsx` | Decorative responsive frame around the worker screen on wide displays. |
| `client/style.css` | All global layout, responsive, component, and animation styling. |
| `client/ui/portraits/*.jpg` | Bundled fictional worker portrait assets, copied into the browser build. |
| `client/ui/iphone-bezel.png` | Phone-frame image referenced by CSS during the client build. |

## Shared files and the state model

| File | Responsibility |
| --- | --- |
| `shared/api-types.ts` | The client/server contract: roles, shift, worker, assignment, activity, counts, snapshot, API replies, demo constants, and assistant reply types. |
| `shared/assignment-rules.ts` | The worker action names/labels and the allowed next actions for each assignment state. |

An assignment is created only when a worker is invited. It tracks two independent concerns:

- `participation`: `invited`, `accepted`, `declined`, or `cancelled`
- `attendance`: `not_started`, `checked_in`, or `checked_out`

Accepted assignments fill a required staffing place, including after check-in and check-out. The valid worker journey is:

```text
uninvited → invited → accepted → checked_in → checked_out
                │         │
                ↓         ↓
            declined   cancelled → accepted
```

## Database behavior

`server/storage/sqlite.ts` creates a new database automatically. It owns these tables:

| Table | What it stores |
| --- | --- |
| `shifts` | Event details and required headcount. |
| `workers` | Available people. |
| `assignments` | One worker’s invitation, response, and attendance on one shift. |
| `invitation_receipts` | Manager invitation idempotency records. |
| `activity` | Immutable timeline of staffing changes and resets. |
| `state` | Global monotonically increasing snapshot revision. |

The database file is normally `data/staffing.sqlite`; it is runtime data, not source code. On first startup, it seeds Jordan as checked in and both Alexes as uninvited. Schema versions are deliberately refused instead of migrated, preventing an old database from silently running against incompatible code.

Writes use `BEGIN IMMEDIATE`, so a workflow either commits all related changes (assignment, activity, receipt, revision) or rolls them all back. The server publishes SSE only after that commit succeeds.

## Routes at a glance

| Method | Path | What happens |
| --- | --- | --- |
| `GET` | `/api/shifts` | Returns summaries and counts for every shift. |
| `GET` | `/api/shifts/:shiftId` | Returns the full current snapshot. |
| `GET` | `/api/shifts/:shiftId/events` | Opens that shift’s SSE stream. |
| `POST` | `/api/shifts/:shiftId/workers/:workerId/invite` | Manager-only invitation. |
| `POST` | `/api/shifts/:shiftId/workers/:workerId/:action` | A selected worker accepts, declines, cancels, checks in, or checks out. |
| `POST` | `/api/shifts/:shiftId/assistant` | Answers or proposes an invitation without changing the roster. |
| `POST` | `/api/demo/reset` | Manager-only restoration of seed assignments. |

## Tooling, deployment, and tests

| File | Responsibility |
| --- | --- |
| `package.json` | Package metadata, Node requirement, dependencies, and commands such as build, start, test, and typecheck. |
| `package-lock.json` | Exact dependency versions used by `npm ci`. Do not edit by hand. |
| `scripts/build.mjs` | Bundles React/CSS with esbuild; copies HTML and portrait assets to `dist/client`. |
| `scripts/reset.mjs` | Calls the running server’s reset endpoint, including preview authentication when configured. |
| `index.html` | Minimal browser document and references to built CSS/JavaScript. |
| `tsconfig.json` | Strict TypeScript checking configuration; it intentionally does not emit files. |
| `playwright.config.ts` | Chromium end-to-end test configuration and failure traces. |
| `tests/api.test.ts` | Node API/integration tests for rules, transactions, persistence, streams, reset, preview protection, and more. |
| `tests/browser/dashboard.spec.ts` | Playwright tests for live UI updates, reconnection, actions, activity, portraits, and reset UI. |
| `Dockerfile` | Two-stage production image: builds browser assets, then runs the server as non-root user. |
| `compose.yaml` | Local Docker service, loopback port `3000`, `.env` loading, and persistent `staffing-data` volume. |
| `fly.toml` | Fly.io preview configuration. It assumes a single machine because SQLite and SSE hub are local to one process. |
| `.env.example` | Template for local assistant environment variables. Copy to `.env`; keep real keys private. |
| `.gitignore` | Files Git should not track, including local secrets, dependencies, builds, and runtime data. |
| `.dockerignore` | Files excluded from Docker build context. |
| `.prettierrc.json` / `.prettierignore` | Formatting rules and exclusions. |
| `README.md` | Setup instructions, API contract, demo behavior, and task background. |
| `docs/screenshots/*.png` | Images embedded by the README. |

## Safest places to make common changes

| Goal | Main files to change |
| --- | --- |
| Add a rule or change permissions | `server/domain/rules.ts`; possibly `shared/assignment-rules.ts` if the UI needs to know it. |
| Add an endpoint | `shared/api-types.ts` → `server/workflows/staffing.ts` → `server/http/routes.ts`; add tests. |
| Add/change persisted fields | `server/storage/sqlite.ts`, shared types, workflow, UI, and schema version. |
| Change a screen | The relevant `client/staffing/*.tsx` component, plus `useShift.ts` only if it needs new data/actions. |
| Change assistant policy | `server/assistant.ts` and `client/staffing/ManagerAssistant.tsx`; keep writes on the normal invitation route. |
| Change live behavior | `server/http/live.ts` and `client/staffing/useShift.ts` together. |

Before handing off a change, run `npm run typecheck`, `npm test`, and (when Chromium is installed) `npm run test:e2e`.
