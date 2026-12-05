# Furoo (فروع): multi-branch retail SaaS

Multi-tenant SaaS for clothing retailers that run many branches: small shops and growing brands, in Egypt and the Gulf. Every company (tenant) gets the same way of working in every branch, and its data stays isolated from every other company **at the database level**.

This repository contains all of **phase 1**: **Milestone 1 (foundation)**, **Milestone 2 (point of sale, shifts and offline sync)**, **Milestone 3 (inventory: ledger, purchasing, transfers with approval workflows, reservations, stock counts, labels)** and **Milestone 4 (cash & reporting: branch cashboxes, remittances, expenses, owner dashboard, reports with Excel/PDF export)**.

| Area          | What is in M1                                                                                                                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tenancy       | Shared schema with `tenant_id` on every tenant table. PostgreSQL **Row-Level Security** is enforced through a per-transaction session variable, and composite foreign keys keep references inside one tenant.                                                                   |
| Subscriptions | Platform plans live in the DB: limits (branches, warehouses, users), prices and feature flags are all editable at runtime. Limits are enforced when creating branches, warehouses and users (and when reactivating a user); features gate seasons and collections.              |
| Auth          | JWT access tokens (15 min) and rotating refresh tokens with **reuse detection**: replaying an old token revokes the whole token family. Login is per company: company code + email + password.                                                                                  |
| RBAC          | Fully dynamic. Tenants compose their own roles from the permission catalogue (31 in M1, 36 as of M4). Each role **assignment** covers either specific branches/warehouses or all locations. Changes apply to signed-in users on their next request. Everything is audit-logged. |
| Locations     | Branches (each with its own currency and its own stock) and standalone warehouses.                                                                                                                                                                                              |
| Catalogue     | Central products. Each size × colour variant has its own SKU and EAN-13 barcode. One price list per currency, with per-variant prices, so XXL can cost more.                                                                                                                    |
| Back office   | React app in Arabic (RTL) and English: login, overview, branches & warehouses, roles & permissions editor, users with scoped role assignments, products with variant matrix and per-currency price editing, audit log.                                                          |

| Area         | What is in M2                                                                                                                                                                                                    |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Till app     | `apps/pos`: installable PWA (service worker app shell), Arabic RTL + English, works with no network. Catalogue and branch-currency prices cached in IndexedDB (Dexie) with delta sync.                           |
| Selling      | Keyboard-wedge barcode scanners, camera scanning (BarcodeDetector) as a fallback, search, cart, per-product discount caps, split payments in cash / card / e-wallet only (no credit), change, optional customer. |
| After-sales  | Returns and exchanges against the original receipt. An exchange is **one** document mixing returned and new lines, so its total is the price difference. Window and any-branch rules come from tenant settings.  |
| Shifts       | Open with a float, close with a counted cash amount; expected cash and variance computed on the till and recomputed on the server; audit-logged; a variance raises an alert.                                     |
| Offline sync | Ordered device outbox, batched idempotent ingestion (safe on replay and out of order), per-device sync health, offline **alert** and **lock** thresholds from tenant settings. Synced sales are never rejected.  |
| Hardware     | WebUSB ESC/POS printing (receipt rasterised on a canvas so Arabic prints on any printer), cash-drawer kick, `window.print()` fallback, receipt layout from the tenant receipt settings.                          |
| Back office  | Sales (filters, detail, receipt reprint), shifts (list + detail with cash count), tills & alerts (sync health badges, open alerts with resolve).                                                                 |

| Area               | What is in M3                                                                                                                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Stock ledger       | One append-only `stock_movements` ledger per location and variant, with two buckets (`on_hand`, `reserved`). `stock_levels` is the running balance, updated in the same transaction, and reconciles with the ledger (tested).  |
| Purchasing         | Suppliers, purchase orders, partial goods receipts with discrepancy alerts, supplier payments and an owed balance per currency. Manufacturing stock-in for brands. Each flow can be switched off per company.                  |
| Approval workflows | One configurable engine for transfers, reservations and stock counts: ordered stages, required permission (+ optional role), checked at the source / destination / counted location, quantity and value thresholds.            |
| Transfers          | Any branch or warehouse to any other. Approve → dispatch (stock leaves, in transit) → receive (partial or final). A final receipt that differs from the dispatch raises a `transfer_discrepancy` alert.                        |
| Reservations       | A branch asks another location to hold an item for a named customer (name + mobile). Stock is held **only after approval**, expires after `reservations.holdHours`, is excluded from sellable stock, and the till sees it.     |
| Stock counts       | Full or partial barcode counts. Submitting snapshots book stock and computes shortage/surplus; the ledger is adjusted **only after approval** (a zero-variance count needs none).                                              |
| Labels             | EAN-13 labels in the company label format: SVG through the print dialog (Arabic OK) or TSPL straight to a USB label printer via WebUSB.                                                                                        |
| Back office        | Stock on hand (by location, levels, movement ledger, inventory alerts), transfers with an approval inbox, reservations, stock counts with a scan screen, purchasing, low-stock / slow-moving reports, labels, workflow editor. |
| Till               | The cached catalogue carries `reserved`; the till shows available = on hand − reserved and warns before selling held units. Selling into a hold is still accepted and raises `reserved_stock_sold`.                            |

| Area             | What is in M4                                                                                                                                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cashbox          | One cashbox per branch with an **open-ended period** (it can stay open for days). Closed shifts pour their cash in automatically; paid expenses take it out; every movement is an append-only ledger row with a running balance.                            |
| Count & remit    | Closing a period = counting the box and remitting to head office or the bank in one step. Shortage/surplus is recorded (and alerted above a tenant threshold), what stays carries into the next period, the remitted cash is **in transit**.                |
| Remittances      | Approved through the M3 workflow engine (new `remittance` process), then confirmed at the other end by someone with `cashbox.confirm`. A different received amount raises `remittance_discrepancy`; a rejected/cancelled remittance goes back into the box. |
| Expenses         | Company-defined categories, per-branch limits (per expense and per month), receipt photo upload (optional or required per company), amount-based approval stages per currency, paid from the cashbox (refused if the box can't cover it).                   |
| Owner dashboard  | Sales today vs yesterday vs the same day last week with a 14-day trend, branch ranking, top products, low stock, slow movers, cashbox shortages and balances, cash in transit, open alerts and pending approvals: scoped and **per currency**.              |
| Reports & export | Sales by branch / product / cashier, stock on hand, stock movements, transfers, cashbox periods, expenses. Excel (RTL sheets, numeric money cells) and PDF (embedded Noto fonts, correct Arabic RTL) built as **background jobs**.                          |
| Hardening        | Back-office refresh token moved to an **httpOnly SameSite=Strict cookie**; optional **four-eyes rule** (no one decides their own request or confirms their own remittance) as a tenant setting; the web bundle is code-split per page.                      |

Screenshots: `../screenshots/` (12–14 are M3, 15–18 are M4, 19–22 are phone/tablet layouts).

**Responsive.** Both apps work from a 360 px phone to a wide desktop, in Arabic (RTL) and English (LTR). The back office turns its sidebar into an off-canvas drawer (hamburger in a top bar) below 1024 px; tables scroll inside their card, forms and grids drop to one column on phones, and dialogs go full screen. The till stacks cart and totals below 900 px with the total and Pay button pinned to the bottom, uses two-line cart rows on phones and 44 px touch targets on touch screens. Arabic text uses a bundled Noto Sans Arabic (no system font needed).

---

## Quick start

Requirements: Node ≥ 22, npm 10, and PostgreSQL ≥ 15 (Docker, or the embedded option below).

```bash
npm install
cp .env.example .env            # then replace the secrets

# Option A: Docker
docker compose up -d            # postgres:17 + redis:7

# Option B: no Docker. A real PostgreSQL 17 from npm binaries (port 54329)
npm run db:local                # keep it running in its own terminal
#   then point the three DB URLs in .env at localhost:54329

npm run build                   # shared → api → web → pos
npm run db:migrate              # schema, RLS policies, DB roles, permission catalogue
npm run db:seed                 # demo plans + two demo companies (add -- --reset to reload)

npm run dev:api                 # http://localhost:3000/api/v1
npm run dev:web                 # http://localhost:5173 back office (proxies /api to the API)
npm run dev:pos                 # http://localhost:5174 till app (proxies /api to the API)
```

The web and till apps call the API on the same origin (`/api/v1`, proxied by Vite in dev and preview); `VITE_API_URL` is only needed if the API lives on another origin, and Vite reads it from `apps/web/.env` / `apps/pos/.env`, not the root `.env`. Build the till with `POS_BASE=/pos/` to serve it under a sub-path. Scripts are cross-platform (no `rm -rf` or `&`), so the same commands work on Windows.

The till's service worker is only registered in a production build (`npm run build -w @mbr/pos && npx vite preview` in `apps/pos`, port 4174). That is the mode to use when testing offline behaviour: load once online, then cut the network.

### Demo tills (seeded for `nile-threads`)

On a new browser the till asks for a sign-in, then registers itself at a branch (only branch staff with `pos.sell` there can do this). The seed also creates four tills with history so the back office has something to show:

| Till         | State                                                                                        |
| ------------ | -------------------------------------------------------------------------------------------- |
| `CAI-CS-01`  | Healthy, synced minutes ago; 3 closed shifts (one with a −35.00 EGP variance) + 1 open shift |
| `CAI-MAA-01` | Healthy; a +10.00 EGP variance on its first shift                                            |
| `RUH-NKH-01` | 30 h without a sync → offline **alert**, 7 events still queued on the till                   |
| `JED-RSM-01` | 80 h without a sync → **locked** (no new sales until it syncs), 23 events queued             |

Every branch and warehouse gets opening stock (about 12 % of branch variants start at zero so negative-stock alerts are easy to trigger).

### Demo inventory (seeded for `nile-threads`)

| Document                  | State                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Workflows                 | Transfers: area supervisor at the destination, plus head office (Owner role) at the source from 20 units. Reservations: 1 stage. Counts: supervisor, plus Owner from 10 units of variance. |
| Suppliers                 | `DELTA-TEX`, `ALX-DENIM`, `RUH-FAB` (with a payment and an owed balance)                                                                                                                   |
| `PO-000001` / `PO-000002` | Received in two receipts with one short line (alert) / still ordered                                                                                                                       |
| `GR-000003`               | Manufacturing batch into `WH-OCT`                                                                                                                                                          |
| `TR-000001`…`TR-000007`   | Received; in transit; waiting for stage 1 (×2, in Karim's inbox); received with a discrepancy; returned for changes; approved for a reservation                                            |
| `RS-000001` / `RS-000002` | Held at `CAI-MAA` for a customer (expires in ~40 h) / waiting for approval                                                                                                                 |
| `SC-000001` / `SC-000002` | `CAI-CS` count approved and posted (−2, +1, −1) / `CAI-HEL` count waiting for approval                                                                                                     |

### Demo cash (seeded for `nile-threads`, M4)

About two weeks of sales across 7 branches (so the dashboard has a real yesterday and last week), with cashbox periods derived from the closed shifts:

| Document                  | State                                                                                                    |
| ------------------------- | -------------------------------------------------------------------------------------------------------- |
| Workflows                 | Expenses: supervisor from EGP 500 / SAR 100, Owner from EGP 5,000. Remittances: area supervisor.         |
| Limits                    | `CAI-CS` 2,000 / 8,000 EGP, `CAI-MAA` 1,500 / 6,000 EGP, `RUH-NKH` 500 / 2,000 SAR (per expense / month) |
| `CB-000002`               | `CAI-CS` period closed **150 EGP short** (shortage alert)                                                |
| `RM-000001` … `RM-000004` | Received; in transit to the bank; waiting for approval (Karim's inbox); received **20 SAR short**        |
| `EX-000001` … `EX-000011` | Paid, pending (one over the branch limit), returned for changes, rejected, cancelled                     |

### Demo accounts (password `Demo@12345`)

| Company code   | Email                                 | What it shows                                                                                        |
| -------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `nile-threads` | `owner@nile-threads.example`          | Owner, _Brand_ plan, 10 branches (7 EGP + 3 SAR), 2 warehouses                                       |
| `nile-threads` | `karim.fathy@nile-threads.example`    | Area supervisor, scoped to 3 Cairo branches only; pending transfer, expense and remittance approvals |
| `nile-threads` | `sara.ibrahim@nile-threads.example`   | Branch manager, CAI-CS                                                                               |
| `nile-threads` | `omar.hassan@nile-threads.example`    | Cashier: no admin screens                                                                            |
| `nile-threads` | `mona.adel@nile-threads.example`      | Head-office admin, all locations; confirms remittances received (M4)                                 |
| `nile-threads` | `fahad.alotaibi@nile-threads.example` | Branch manager, RUH-NKH (SAR); good for trying the till in a second currency                         |
| `nile-threads` | `youssef.nabil@nile-threads.example`  | Warehouse keeper, WH-OCT: dispatch, receipts, counts, labels (M3)                                    |
| `bayt-alazyaa` | `owner@bayt-alazyaa.example`          | Second company on the _Starter_ plan (1 branch, SAR), already at its branch limit                    |

Both companies have a product coded `POLO-01` and a role named `Cashier`. Codes are unique per tenant, not globally.

### Scripts

| Command                          |                                                                |
| -------------------------------- | -------------------------------------------------------------- |
| `npm run build`                  | Build all workspaces                                           |
| `npm run lint`                   | ESLint (typescript-eslint, react-hooks), zero warnings allowed |
| `npm run typecheck`              | `tsc --noEmit` in every workspace                              |
| `npm test`                       | Unit and e2e tests against a **real PostgreSQL** (see below)   |
| `npm run db:migrate` / `db:seed` | Apply migrations / load demo data                              |

### Tests

```bash
npm test                                   # boots a throwaway PostgreSQL 17 (embedded-postgres)
TEST_PG_ADMIN_URL=postgres://postgres:postgres@localhost:5432/postgres npm test   # or use any server you have
```

The jest global setup creates a fresh database, runs the real migrations and drops the database afterwards. No mocks: RLS is a database feature, so it is tested on the database.

- `apps/api/test/rls.e2e-spec.ts` (34 tests): isolation proven with deliberately careless queries, including all 10 POS tables, all 16 inventory tables and all 7 cash/report tables, append-only ledgers and receipts (`UPDATE`/`DELETE` refused for the app role), lifecycle documents that cannot be deleted, closed cashbox periods and settled expenses frozen by triggers, one open period per branch, one inflow per shift, cross-tenant foreign keys, and stock and cash ledger reconciliation.
- `apps/api/test/api.e2e-spec.ts` (21 tests): auth, RBAC, plan limits, catalogue and settings over HTTP.
- `apps/api/test/pos.e2e-spec.ts` (19 tests): till registration and scope, branch-currency catalogue + delta, a full offline shift synced as one batch, replays, out-of-order batches, malformed events, alerts (negative stock, discount over cap, missing permission, sale after close), exchanges, after-sales rule breaches, device health/lock, back-office scoping, receipt data.
- `apps/api/test/inventory.e2e-spec.ts` (26 tests): workflow engine (one and two stages, thresholds, wrong approver, reject, return and resubmit, auto-approval, in-flight requests keep their stages), transfer maths (dispatch into transit, partial and final receipt, discrepancy alert, insufficient stock), reservations (nothing held before approval, hold, till catalogue, selling into a hold, double-promise refused, expiry sweep, dispatch and arrival), stock counts (one open per location, scanning, variance, adjustment only after approval, rejection, full-count zeros), purchasing (partial receipts, discrepancy, payables), manufacturing switch, labels, report scoping, inventory alerts for warehouse keepers.
- `apps/api/test/cash.e2e-spec.ts` (15 tests): cashbox scope and balance = ledger, a real till shift flowing into the box exactly once, expenses (paid at once, amount stage, over-limit flag + implicit stage, insufficient cash, reject, return and resubmit, required receipt upload and download), count & remit with shortage, approval, confirmation with discrepancy, rejection putting cash back, four-eyes on and off, cookie refresh flow and body-mode refresh.
- `apps/api/test/reports.e2e-spec.ts` (11 tests): dashboard figures recomputed independently from the seeded sales (per branch time zone, per currency), ranking and tiles, supervisor scope, every report, report totals vs raw sales, Excel parsed back with ExcelJS (RTL, numeric cells), PDFs with the embedded Arabic font, export isolation between users and tenants.
- `apps/api/src/**/*.spec.ts` (50 tests): money and totals, discount caps, return/exchange windows and branch rules, shift maths, offline thresholds, receipt layout, access grants, barcodes, settings merge, and the inventory rules (stage thresholds, stage transitions, count variances, in-transit maths, EAN-13 encoding, TSPL), cashbox maths (shift inflow, balance, close, limits, remittance difference) and the PDF bidi layout.
- `apps/pos/src/sync/engine.spec.ts` (7 tests): the till's sync engine (offline queueing, lost responses, retries, rejected events set aside, batching, heartbeat, single flight).

- `apps/api/src/database/pg-connection.spec.ts` (5 tests): managed-Postgres helpers (TLS modes, pooler user `role.projectref` parsing and derivation).

Total: **188 tests** (181 API + 7 POS).

### Deploying (Render + Supabase)

A root `Dockerfile` builds one container that serves the back office at `/`, the till at `/pos/` and the API at `/api/v1` (`node dist/deploy/start.js`: migrations on every start, demo seed only into an empty database, then the API). `render.yaml` is a Render Blueprint for a free web service in Frankfurt using a Supabase database through its session pooler. Step-by-step in Arabic and English: [DEPLOY_RENDER.md](DEPLOY_RENDER.md).

---

## Architecture

```
apps/
  api/        NestJS 11 + Kysely (typed SQL) + pg
    migrations/        plain SQL, applied in order by src/database/migrator.ts
    src/database/      TenantDb (per-request transaction + RLS context), schema types, seed
    src/tenancy/       request interceptor, plan limits/features
    src/auth/          login, JWT guard, refresh-token rotation, scrypt hashing
    src/rbac/          roles, permission catalogue endpoint, grant evaluation
    src/{users,locations,catalog,settings,audit,platform}/
    test/              e2e + RLS suites
    src/pos/           till registration, catalogue delta, sync ingestion, shifts, sales, alerts, stock
    src/inventory/     workflow engine, transfers, reservations (+ expiry sweeper), purchasing, stock counts, stock queries/reports/labels
    src/cash/          cashbox periods & ledger, remittances, expenses, categories & limits
    src/reports/       dashboard, report definitions, export queue, render/{pdf,xlsx,bidi}
    src/storage/       FileStorage interface + local-disk implementation (receipts, exports)
    assets/fonts/      Noto Sans + Noto Sans Arabic (OFL) embedded in PDFs
  web/        React 19 + Vite 7 + TanStack Query + React Router; no UI kit, handcrafted CSS
  pos/        React 19 + Vite 7 PWA + Dexie (IndexedDB); tiny custom service-worker plugin
    src/sync/          SyncEngine (outbox flush, transport/store injected, unit-tested)
    src/print/         ESC/POS raster encoder, WebUSB driver, window.print() fallback
    src/scan/          keyboard-wedge + camera scanners
    src/screens/       onboarding, sell, payment, returns/exchanges, close shift
packages/
  shared/     Contracts used by both sides: zod schemas, permission catalogue,
              currencies, tenant-settings schema, error codes (dual ESM/CJS build),
              and the POS rules: money (integer minor units), totals, discount caps,
              after-sales checks, shift maths, offline thresholds, receipt layout.
              The till and the server run the same code, so they always agree.
```

### Request lifecycle

1. `JwtAuthGuard` verifies the access token (`sub` = user, `tid` = tenant). Routes marked `@Public()` skip it.
2. `TenantRequestInterceptor` opens **one transaction per request** and runs `set_config('app.tenant_id', <tid>, true)`, which is local to that transaction. It then loads the user's current grants from the DB and enforces the route's `@RequirePermission(code, { locationParam })`.
3. Services call `tenantDb.db()`, which always returns the request's transaction. Their queries do not need to filter by tenant, and RLS makes that safe.
4. Audit rows are written in the same transaction, so a change and its audit entry commit or roll back together.

### Row-Level Security: how isolation works

Three database roles are created by the migrator:

| Role                                                | Used by                          | RLS                       |
| --------------------------------------------------- | -------------------------------- | ------------------------- |
| `DATABASE_ADMIN_URL` user                           | migrations only                  | owner                     |
| `mbr_app` (login from `DATABASE_URL`)               | all tenant traffic               | **NOBYPASSRLS**, enforced |
| `mbr_platform` (login from `PLATFORM_DATABASE_URL`) | operator API, provisioning, seed | BYPASSRLS                 |

Every table with a `tenant_id` gets:

```sql
alter table x enable row level security;
alter table x force row level security;          -- applies even to the table owner
create policy tenant_isolation on x
  using      (tenant_id = app_current_tenant())  -- what you can see/update/delete
  with check (tenant_id = app_current_tenant()); -- what you can write
```

`app_current_tenant()` reads `current_setting('app.tenant_id', true)`. Without a context it returns `NULL`, and `tenant_id = NULL` matches nothing, so the system **fails closed**.

A few details that are easy to get wrong, and are handled and tested here:

- **Foreign keys bypass RLS.** A plain `role_id → roles(id)` FK would let tenant B link its row to tenant A's role. Every tenant reference is therefore a composite `(tenant_id, x_id) → (tenant_id, id)`.
- **Pooled connections.** The setting is transaction-local (`set_config(..., true)`), so it can never leak into the next request on the same connection.
- **Login before a tenant is known.** A `SECURITY DEFINER` function `auth_resolve_tenant(slug)` resolves only the tenant id, which is all login needs.
- **Append-only audit.** The app role has only `SELECT, INSERT` on `audit_logs`.
- **Future tables.** A test fails if any table with `tenant_id` lacks enabled and forced RLS.
- **Managed Postgres (Supabase, Render, …).** The migration user there is not a superuser. It can create the login roles (CREATEROLE) but can grant BYPASSRLS only if it holds it itself. When it cannot, the platform login role is created without it, and migration `0006` gives `mbr_platform` its own `platform_access` policy (`using (true)`) on every RLS table, so provisioning and the seed still work while `mbr_app` stays fully isolated. `0006` also revokes everything on our tables from Supabase's Data API roles (`anon`, `authenticated`, `service_role`) when they exist. Pooler user names like `postgres.<project-ref>` are understood (`role.<project-ref>`).

### RBAC model

- `permissions`: the catalogue, synced from `packages/shared/src/permissions.ts` on every migrate. Each permission has a **scope**:
  - `tenant` permissions, such as editing roles, are company-wide.
  - `location` permissions, such as approving a transfer, apply only inside the locations that the granting assignment covers.
- `roles` and `role_permissions` are defined by each tenant. The system **Owner** role always holds every permission and cannot be edited or deleted.
- `role_assignments` (user × role × `all_locations`) plus `role_assignment_locations`. A user can be _Branch Manager at CAI-CS_ and _Area Supervisor at three branches_ at the same time.
- Grants are reloaded on every request, so revoking a permission takes effect immediately without waiting for tokens to expire.
- The UI reads the same grants from `/auth/me` to hide what the user can't do. The API remains the authority.

### Plans

`plans` holds `max_branches / max_warehouses / max_users` (`NULL` = unlimited), monthly/yearly price and `features[]`. `PlanService.assertCanAdd()` takes a per-tenant advisory lock before counting, so two concurrent creates can't both slip past the limit. The operator edits plans through `/api/v1/platform/plans` (bearer `PLATFORM_ADMIN_TOKEN`), and changes apply immediately.

### Offline sync design (M2)

The till must keep selling with no network for hours, and the server must end up with exactly one copy of every sale, in the right shift, whatever the network did in between.

1. **Everything is an event.** `shift.open`, `sale` (sale / return / exchange) and `shift.close` are written to a Dexie `outbox` table in the same IndexedDB transaction that updates the till's local state (sale list, cached stock, returned quantities). Each event has a client UUID (`eventId`), a per-device monotonic `seq`, and the client-generated UUIDs of the records it creates. Receipt numbers are allocated on the device (`CAI-CS-01-00042`) so a receipt can be printed offline.
2. **Flush in order, in batches.** `SyncEngine` posts up to 50 events per request to `POST /pos/sync`. Only one flush runs at a time; it runs every 30 s, when the browser comes back online, and after each sale.
3. **Exactly once on the server.** `sync_events (tenant_id, event_id)` is the ledger. Each event runs inside its own savepoint and first claims its ledger row with `INSERT … ON CONFLICT DO NOTHING`; a replay finds the row and returns `duplicate`. Records also keep their client ids as primary keys, so the same sale re-queued under a new event id is still a duplicate.
4. **Per-event outcomes.** `applied` / `duplicate` → removed from the outbox. `retry` (e.g. a sale whose shift has not arrived yet: `SHIFT_NOT_SYNCED`, `ORIGINAL_NOT_SYNCED`) → kept; every later event in the batch is marked `BLOCKED_BY_EARLIER`, so order is preserved even if batches arrive out of order. `rejected` (malformed or impossible: bad payload, payments not matching the total, unknown variant) → moved to a local `rejected` table and stored server-side with its payload for support.
5. **Never reject a real sale.** Business-rule breaches that happened while offline are accepted and raise a `pos_alerts` row instead: stock going negative, discount above the product cap, an action without the permission, a return outside the window or from the wrong branch, a sale made while the till was locked, a sale arriving after its shift closed (the shift is then recomputed and re-audited).
6. **Heartbeat and health.** Every sync (even an empty one) reports the till's pending count, oldest pending event and app version. `pos_devices.last_sync_at` drives the two tenant settings: after `offline.alertAfterHours` (default 24) the till warns and an `offline_threshold` alert is raised; after `offline.lockAfterHours` (default 72) the till blocks new sales until a sync succeeds. The same `offlineStatus()` function runs on the till and in the back office.
7. **Append-only.** The app's DB role can only `INSERT` into `sales`, `sale_lines`, `sale_payments`, `stock_movements` and `sync_events`; corrections are new documents (returns), never edits.

**Why no Redis/BullMQ (deviation from the SRS).** The till needs a per-event answer in the HTTP response to know what to delete from its outbox, and the `sync_events` primary key already gives exactly-once processing inside the same transaction as the business writes. A queue in front would add a second source of truth and an "accepted but not yet applied" state the till would have to poll. Ingestion is therefore synchronous in PostgreSQL and runs without Redis (as in this VM). Redis stays in `docker-compose.yml` for asynchronous fan-out that doesn't need to block the till: report aggregation, notifications and e-invoicing submission (M3/M4).

### Stock ledger (M3)

- **Ledger first.** Every stock change is one row in `stock_movements`: `(location, variant, qty ±, bucket, reason, ref_type, ref_id, user)`. Reasons: `opening`, `sale`, `return`, `exchange`, `adjustment`, `purchase_receipt`, `manufacture_receipt`, `transfer_out`, `transfer_in`, `count_adjustment`, `reservation_hold`, `reservation_release`. The app role can only `INSERT` (append-only, tested).
- **Running balance.** `stock_levels (on_hand, reserved)` is updated by `StockService.applyChange()` in the same transaction as the movement, so the two cannot drift; a test sums the ledger and compares it with every balance. `reserved` has a `CHECK (reserved >= 0)`; `on_hand` may go negative because offline sales are never rejected.
- **Available = on hand − reserved.** Transfers dispatch, reservation holds and stock checks lock the affected `stock_levels` rows (`SELECT … FOR UPDATE`) and refuse with `INSUFFICIENT_STOCK` when available stock is short. Sales are the exception (see M2): they are accepted and raise `negative_stock` / `reserved_stock_sold` alerts.
- **In transit** is not a location: it is `dispatched − received` on open transfer lines, shown as "arriving" at the destination and "leaving" at the source.
- **Documents never move stock until they reach their stock step**: transfers at dispatch and receipt, counts at approval, reservations at approval (hold) and dispatch (release), receipts when posted. Receipts, receipt lines, supplier payments, approval stages and approval actions are append-only; lifecycle documents (transfers, counts, reservations, POs) can change status but cannot be deleted.

### Approval workflow engine (M3)

- `workflow_stages (process, stage_no, name_en/ar, permission, role_id?, side, min_qty?, min_value?, value_currency?)`, edited per company at `PUT /workflows/:process` (`workflows.manage`).
- **Which stages apply** is decided once, at submit: a stage applies when the document meets every threshold it sets (quantity in units; value = retail price-list value in that currency, never converted). The applicable stages are **snapshotted** into `approval_request_stages`, so editing a workflow never changes a request in flight. No applicable stage → automatic approval (`auto_approve` action).
- **Who may act**: a user who holds the stage permission _at the stage's location_ (source, destination or the counted location), and the stage role if one is set, through the same scoped RBAC grants as everything else. Others get `NOT_APPROVER`.
- **Decisions**: approve (next stage, or approved), reject (final, reason required), return for changes (reason required; the requester edits and resubmits, which opens a new round; the history of every round is kept in `approval_actions`).
- The engine knows nothing about transfers or counts: each process registers a handler (`onApproved`, `onRejected`, `onReturned`, `describe`) in `WorkflowService`. Adding expenses or cash remittances in M4 means writing one handler.
- `GET /approvals/inbox` lists only what the viewer can act on now; `GET /approvals/summary` drives the badge in the sidebar.

### Background jobs (M3, M4)

Report exports (M4) are described above. Reservation expiry runs **in process**: a `setInterval` sweeper (`RESERVATION_SWEEP_MS`, default 60 s, off in tests) finds tenants with due holds through the platform connection, then expires them per tenant inside a normal RLS transaction with `FOR UPDATE SKIP LOCKED` (safe with several API instances), releasing the hold, cancelling the not-yet-dispatched transfer and raising `reservation_expired`. Alerts are written synchronously in the same transaction as the event that caused them. **No Redis/BullMQ** is needed (this VM has none): both jobs are small, idempotent and database-driven, and a queue would add a second source of truth. For M4's exports the same database-driven approach is the default, with BullMQ used when `REDIS_URL` is set.

### Cashbox and remittances (M4)

- **Periods.** `cashbox_periods` has at most one `open` period per branch (partial unique index). It opens on demand with an `opening` movement equal to the previous period's carry-over, so the chain is unbroken (tested). A closed period is frozen by a trigger.
- **Ledger.** `cashbox_movements` is append-only for the app role; a trigger refuses any movement into a closed period. Kinds: `opening`, `shift_close` (counted cash − opening float; unique per shift, so a re-delivered close cannot count twice), `expense`, `count_variance`, `remittance`, `remittance_reversal`. The balance is always `sum(amount)` of the open period.
- **Close = count + remit.** The counted amount is compared with the ledger; the difference is booked as `count_variance` (note recommended, alert above `cash.shortageAlertAbove`), the remitted amount leaves the box at once (like stock in transit), the rest is carried over into a new period. The remittance then follows the workflow engine: approve → `in_transit` → confirmed at head office/bank (`cashbox.confirm`) → `received`, with `remittance_discrepancy` if the amount differs. Reject or cancel → a `remittance_reversal` puts the money back into the open period.
- **Business day per branch.** Locations now have a `timezone` (default `Africa/Cairo`; the Saudi branches are `Asia/Riyadh`). "Today" in the dashboard, report date ranges and an expense's date all use the branch's own day.

### Expenses (M4)

- Tenant categories (bilingual, can be deactivated, never deleted) and per-branch limits (`per expense`, `monthly`, either optional).
- On submit, the amount is checked against the limits (`overLimit` flags + an `expense_over_limit` alert) and an approval round starts with the stages whose currency threshold the amount meets. If **no** configured stage applies but the expense is over the branch limit, the engine adds an implicit "Above branch limit" stage (`expenses.approve` at that branch).
- When approved (or immediately, if no stage applies) the expense is **paid from the cashbox**: if the open period can't cover it the decision is refused with `INSUFFICIENT_CASH` and nothing changes. Paid, rejected and cancelled expenses are frozen by a trigger.
- Receipt photos (JPEG/PNG/WebP/PDF ≤ 5 MB) go through a `FileStorage` interface (local disk under `STORAGE_DIR` in dev; an S3/R2 implementation slots in for production) and are served only through the API, inside the tenant's RLS transaction. `cash.receiptRequired` makes them mandatory.

### Dashboard, reports and exports (M4)

- **Per currency, never converted.** Every figure is grouped by currency; EGP and SAR branches are ranked separately and shown side by side.
- **Scope.** The dashboard and every report are limited to the branches where the viewer holds `reports.view`; an area supervisor sees three branches.
- **Reports** are declared once (columns with Arabic/English labels and types, a SQL query, which columns total) and power the screen, Excel and PDF alike. Totals are one row per currency. Reports are capped at 5,000 rows (flagged as truncated) and one year per run.
- **Exports run as background jobs.** `POST /exports` stores a job row and returns at once. Without `REDIS_URL`, a small in-process worker claims queued jobs with `FOR UPDATE SKIP LOCKED` (safe with several API instances) and builds them inside the requester's RLS transaction with their current grants; with `REDIS_URL` the same job is pushed to BullMQ instead. Files go to `FileStorage` under `<tenant>/exports/`; only the user who asked can list or download them.
- **Arabic PDF.** pdfkit shapes Arabic letters but has no bidirectional layout or font fallback, so `render/bidi.ts` splits each line into direction runs (a practical subset of UAX #9) and the renderer draws each run with Noto Sans Arabic or Noto Sans, right-aligned in RTL tables. Excel sheets are set right-to-left with numeric money cells, so totals still work in Excel.

### Auth hardening (M4)

- The back office logs in with `x-auth-mode: cookie`: the refresh token is set as an `httpOnly`, `SameSite=Strict` cookie scoped to `/api/v1/auth` (`Secure` in production) and the body carries an empty token, so JavaScript never sees it. Refresh and logout read the cookie. The till keeps body tokens (it must refresh after long offline periods from IndexedDB).
- `approvals.fourEyes` (default off): the approval engine refuses a decision by the person who submitted the request (`SELF_APPROVAL`) and the inbox marks such requests; the same rule blocks confirming a remittance you sent.

### Printing and hardware

- **WebUSB** (Chrome/Edge on desktop and Android): pair once from the till's sync panel; the printer is remembered. The receipt is drawn on a canvas and sent as an ESC/POS raster image (`GS v 0`, in bands), so Arabic shaping works on printers without an Arabic code page. With the `barcode` receipt field enabled, a CODE128 barcode of the receipt number makes returns a single scan.
- **Cash drawer**: `ESC p` pulse through the printer's drawer port, sent after cash payments and from the panel.
- **Fallback**: without WebUSB or a paired printer, the same receipt layout is printed through `window.print()` (also used by the back office reprint).
- Layout (header, footer, which fields to show, paper width 58/80 mm, return policy line) comes from the tenant's receipt settings.
- **Labels (M3)**: the back office renders EAN-13 labels as SVG at the company label size (mm) for the print dialog, or sends TSPL (203 dpi) to a USB label printer over WebUSB. TSPL uses the printer's built-in Latin fonts, so USB labels show the English name; Arabic labels go through the print dialog.
- Tested with the encoder's unit tests and the print preview; **not yet tested on a physical printer**.

### API overview (`/api/v1`)

`POST auth/login | refresh | logout`, `GET auth/me` ·
`GET/POST/PATCH locations` ·
`GET/POST/PATCH/DELETE roles`, `POST roles/:id/copy`, `GET permissions` ·
`GET/POST/PATCH users`, `PUT users/:id/assignments` ·
`GET/POST/PATCH products`, `POST products/:id/variants`, `PATCH variants/:id` ·
`GET/POST catalog/{sizes,colours,categories,seasons,collections}` ·
`GET/POST price-lists`, `PUT price-lists/:id/prices` ·
`GET/PATCH settings`, `GET subscription`, `GET audit-logs` ·
till: `GET pos/branches`, `POST/GET pos/devices`, `POST pos/devices/:id/{activate,deactivate}`, `GET pos/devices/:id/catalog?since=`, `POST pos/sync`, `GET pos/sales/lookup`, `GET pos/customers?mobile=`, `GET pos/alerts`, `POST pos/alerts/:id/resolve` ·
back office: `GET shifts`, `GET shifts/:id`, `GET sales`, `GET sales/:id`, `GET sales/:id/receipt` ·
inventory: `GET stock`, `GET stock/summary`, `GET stock/movements`, `GET variants/lookup`, `GET reports/{low-stock,slow-moving}`, `GET labels` ·
`GET/POST suppliers`, `POST suppliers/:id/payments`, `GET/POST purchase-orders`, `POST purchase-orders/:id/{receive,cancel}`, `GET goods-receipts`, `POST goods-receipts/manufacture` ·
`GET/POST/PUT transfers`, `POST transfers/:id/{submit,dispatch,receive,cancel}`, `GET/POST reservations`, `POST reservations/:id/{resubmit,cancel}` ·
`GET/POST stock-counts`, `POST stock-counts/:id/{scan,submit,cancel}` ·
`GET approvals/inbox`, `GET approvals/summary`, `POST approvals/:id/decide`, `GET workflows`, `PUT workflows/:process` ·
cash: `GET cashboxes`, `GET cashboxes/:locationId`, `POST cashboxes/:locationId/close`, `GET cashbox-periods(/:id)`, `GET remittances(/:id)`, `POST remittances/:id/{resubmit,cancel,confirm}` ·
`GET/POST/PATCH expense-categories`, `GET expense-limits`, `PUT expense-limits/:locationId`, `GET/POST expenses` (multipart with `receipt`), `GET/PATCH expenses/:id`, `POST expenses/:id/{resubmit,cancel,receipt}`, `GET expenses/:id/receipt` ·
reports: `GET dashboard`, `GET reports/run/:key?from&to&locationId&locale`, `POST/GET exports`, `GET exports/:id`, `GET exports/:id/download` ·
operator: `GET/POST/PATCH platform/{plans,tenants}`

Errors share one shape: `{ statusCode, code, message, details? }`. The `code` values are stable (`PLAN_LIMIT_REACHED`, `OUT_OF_SCOPE`, `INSUFFICIENT_STOCK`, `NOT_APPROVER`, `INVALID_STATE`, `PROCESS_DISABLED`, `INSUFFICIENT_CASH`, `SELF_APPROVAL`, `RECEIPT_REQUIRED`, …) and the UI translates them.

---

## Roadmap

| Milestone                 | Scope                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1, Foundation** ✅     | Tenancy + RLS, plans, auth, dynamic RBAC, branches/warehouses, catalogue/variants/price lists, bilingual back office                                                                                                                                                                                                                                                              |
| **M2, POS & shifts** ✅   | PWA point of sale: barcode scanning, cart, discounts within product limits, cash/card/e-wallet payments, returns and exchanges, shifts with opening/closing cash count. Offline-first with IndexedDB and an idempotent sync queue (synchronous in PostgreSQL; see above). Offline alert and lock thresholds are already tenant settings. WebUSB/ESC-POS receipts and cash drawer. |
| **M3, Inventory** ✅      | Append-only stock ledger per location, purchase orders/receipts with payables, manufacturing stock-in, configurable multi-stage approval engine, transfers with in-transit stock and discrepancy alerts, customer reservations with expiry, barcode stock counts with variance approval, EAN-13 labels (print dialog + WebUSB TSPL), low-stock/slow-moving reports                |
| **M4, Cash & reports** ✅ | Cashbox periods per branch with shift inflows, count & remit, remittances in transit with approval and receipt confirmation; expenses with categories, branch limits, receipts and amount-based approvals paid from the box; owner dashboard; 8 reports with Excel/PDF export as background jobs; httpOnly refresh cookie; four-eyes option                                       |

**Phase 1 is complete.** Candidates for phase 2 (to be scoped with the client): checklists and HR/staff management (explicitly out of phase 1), accounting (build vs integrate) with stock valuation, tax and e-invoicing (Egypt ETA / Saudi ZATCA), loyalty, seasons/collections pricing and bulk discounts for brands, the receipt/label design engine, notifications (email/WhatsApp), a password-reset/invite flow and an operator console.

## Known gaps

- Escalation guard: only the owner can grant the Owner role, but a user with `roles.manage` can still build a powerful custom role. A "can only grant what you hold" rule is planned.
- There is no password-reset or invite email flow yet; admins set temporary passwords.
- The till still keeps its refresh token in IndexedDB (it needs to refresh after long offline periods); a device-bound credential is the production answer. The back office now uses an httpOnly cookie.
- The operator console has no UI or real operator accounts yet: a static bearer token protects `/platform/*`.
- Exports: the BullMQ path (when `REDIS_URL` is set) is written but has not been run against a real Redis on this machine; the default in-process Postgres queue is what the tests exercise. Export files are kept indefinitely: there is no retention or cleanup job yet.
- Files (receipt photos, exports) are stored on local disk in dev. Production needs the S3/R2 `FileStorage` implementation and a backup policy.
- No stock valuation or cost of goods yet (receipts record unit cost); workflow and expense thresholds use retail value / face amount, not cost. Payables are a running balance per currency without due dates or ageing.
- Cash: one cashbox per branch in its single currency (no foreign-currency cash), no petty-cash advances or bank reconciliation; a closed period cannot be reopened (corrections go through the next period).
- Reports are capped at 5,000 rows and one year per run; there are no saved/scheduled reports or charts beyond the dashboard trend.
- Transfers are one document per source → destination (no batch picking list or carrier tracking). The till sees reserved quantities from its last catalogue sync.
- Looking up a receipt from **another** till for a return needs a connection; the till's own receipts work offline.
- No tax / e-invoicing yet: waiting on the accounting build-vs-integrate decision.
- WebUSB printing, the drawer kick and USB label printing have not been tried on real hardware yet (USB labels print Latin text only).
