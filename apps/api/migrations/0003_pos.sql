-- 0003_pos.sql
-- Milestone 2: point of sale, cashier shifts and offline sync (SRS 4.2-4.5, 8).
--
-- Design notes
--   * Ids of everything a till creates (devices, shifts, sales, lines,
--     customers seen offline) are generated ON THE DEVICE. Primary keys are
--     (tenant_id, id): another tenant can never collide with, probe or claim
--     an id, and replays are recognised per tenant.
--   * sync_events is the idempotency ledger: one row per event id ever
--     processed. A replayed or duplicated event finds its row and is skipped.
--   * Sales, sale lines, payments, stock movements and the sync ledger are
--     append-only for the application role (no UPDATE/DELETE grant): a
--     financial record, once synced, cannot be edited, only reversed by a
--     return.
--   * Every branch sells only its own stock (FR-INV-02). A synced sale is
--     never rejected for lack of stock: on_hand may go negative and an alert
--     is raised (FR-OFF-05).

alter table product_variants add column updated_at timestamptz not null default now();
create trigger product_variants_updated_at before update on product_variants for each row execute function set_updated_at();

-- ---------------------------------------------------------------- stock (minimal; M3 extends)
create table stock_levels (
  tenant_id    uuid not null,
  location_id  uuid not null,
  variant_id   uuid not null,
  on_hand      integer not null default 0,
  updated_at   timestamptz not null default now(),
  primary key (tenant_id, location_id, variant_id),
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete cascade,
  foreign key (tenant_id, variant_id) references product_variants (tenant_id, id) on delete cascade
);
create index stock_levels_updated_idx on stock_levels (tenant_id, location_id, updated_at);
create trigger stock_levels_updated_at before update on stock_levels for each row execute function set_updated_at();

create table stock_movements (
  id           bigint generated always as identity primary key,
  tenant_id    uuid not null,
  location_id  uuid not null,
  variant_id   uuid not null,
  qty          integer not null check (qty <> 0),          -- + in, - out
  reason       text not null check (reason in ('opening', 'sale', 'return', 'exchange', 'adjustment')),
  ref_type     text,
  ref_id       uuid,
  created_at   timestamptz not null default now(),
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete cascade,
  foreign key (tenant_id, variant_id) references product_variants (tenant_id, id) on delete cascade
);
create index stock_movements_lookup_idx on stock_movements (tenant_id, location_id, variant_id, created_at);

-- ---------------------------------------------------------------- tills
create table pos_devices (
  tenant_id          uuid not null references tenants (id) on delete cascade,
  id                 uuid not null,
  location_id        uuid not null,
  code               text not null,                         -- e.g. CAI-CS-01, prefix of receipt numbers
  name               text not null,
  registered_by      uuid,
  app_version        text,
  last_sync_at       timestamptz,
  last_seq           bigint not null default 0,
  pending_count      integer not null default 0,
  oldest_pending_at  timestamptz,
  is_active          boolean not null default true,
  created_at         timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete restrict,
  foreign key (tenant_id, registered_by) references users (tenant_id, id) on delete set null (registered_by)
);
create unique index pos_devices_code_key on pos_devices (tenant_id, lower(code));
create index pos_devices_location_idx on pos_devices (tenant_id, location_id);

-- FR-CUS-01: name + mobile only; the mobile identifies the customer.
create table customers (
  tenant_id   uuid not null references tenants (id) on delete cascade,
  id          uuid not null,
  name        text not null,
  mobile      text not null,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id)
);
create unique index customers_mobile_key on customers (tenant_id, mobile);

create table shifts (
  tenant_id       uuid not null,
  id              uuid not null,
  location_id     uuid not null,
  device_id       uuid not null,
  currency        char(3) not null,
  status          text not null default 'open' check (status in ('open', 'closed')),
  opened_by       uuid not null,
  opened_at       timestamptz not null,
  opening_float   numeric(14, 3) not null check (opening_float >= 0),
  closed_by       uuid,
  closed_at       timestamptz,
  counted_cash    numeric(14, 3),
  expected_cash   numeric(14, 3),
  variance        numeric(14, 3),
  close_note      text,
  synced_at       timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete restrict,
  foreign key (tenant_id, device_id) references pos_devices (tenant_id, id) on delete restrict,
  foreign key (tenant_id, opened_by) references users (tenant_id, id) on delete restrict,
  foreign key (tenant_id, closed_by) references users (tenant_id, id) on delete restrict,
  constraint shifts_closed_complete check (
    (status = 'open' and closed_at is null and counted_cash is null)
    or (status = 'closed' and closed_at is not null and counted_cash is not null and expected_cash is not null and variance is not null)
  )
);
-- One open shift per till at a time.
create unique index shifts_one_open_per_device on shifts (tenant_id, device_id) where status = 'open';
create index shifts_location_opened_idx on shifts (tenant_id, location_id, opened_at desc);

-- A sale document. kind = sale | return | exchange (FR-RET-02: an exchange is ONE
-- operation; its lines mix returned (qty < 0) and new (qty > 0) items).
create table sales (
  tenant_id         uuid not null,
  id                uuid not null,
  receipt_no        text not null,
  kind              text not null check (kind in ('sale', 'return', 'exchange')),
  location_id       uuid not null,
  device_id         uuid not null,
  shift_id          uuid not null,
  cashier_id        uuid not null,
  customer_id       uuid,
  original_sale_id  uuid,
  currency          char(3) not null,
  subtotal          numeric(14, 3) not null,
  discount_total    numeric(14, 3) not null,
  total             numeric(14, 3) not null,
  occurred_at       timestamptz not null,      -- device clock, when the customer paid
  synced_at         timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete restrict,
  foreign key (tenant_id, device_id) references pos_devices (tenant_id, id) on delete restrict,
  foreign key (tenant_id, shift_id) references shifts (tenant_id, id) on delete restrict,
  foreign key (tenant_id, cashier_id) references users (tenant_id, id) on delete restrict,
  foreign key (tenant_id, customer_id) references customers (tenant_id, id) on delete restrict,
  foreign key (tenant_id, original_sale_id) references sales (tenant_id, id) on delete restrict
);
create unique index sales_receipt_no_key on sales (tenant_id, lower(receipt_no));
create index sales_location_occurred_idx on sales (tenant_id, location_id, occurred_at desc);
create index sales_shift_idx on sales (tenant_id, shift_id);
create index sales_customer_idx on sales (tenant_id, customer_id) where customer_id is not null;
create index sales_original_idx on sales (tenant_id, original_sale_id) where original_sale_id is not null;

create table sale_lines (
  tenant_id         uuid not null,
  id                uuid not null,
  sale_id           uuid not null,
  line_no           smallint not null,
  variant_id        uuid not null,
  qty               integer not null check (qty <> 0),
  unit_price        numeric(14, 3) not null check (unit_price >= 0),
  discount_pct      numeric(5, 2) not null default 0 check (discount_pct between 0 and 100),
  discount_amount   numeric(14, 3) not null,
  line_total        numeric(14, 3) not null,
  original_line_id  uuid,
  primary key (tenant_id, id),
  unique (tenant_id, sale_id, line_no),
  foreign key (tenant_id, sale_id) references sales (tenant_id, id) on delete restrict,
  foreign key (tenant_id, variant_id) references product_variants (tenant_id, id) on delete restrict,
  foreign key (tenant_id, original_line_id) references sale_lines (tenant_id, id) on delete restrict
);
create index sale_lines_original_idx on sale_lines (tenant_id, original_line_id) where original_line_id is not null;

create table sale_payments (
  tenant_id  uuid not null,
  sale_id    uuid not null,
  seq        smallint not null,
  method     text not null check (method in ('cash', 'card', 'ewallet')),   -- no credit (FR-POS-05)
  amount     numeric(14, 3) not null check (amount <> 0),                   -- negative = refund
  tendered   numeric(14, 3),
  reference  text,
  primary key (tenant_id, sale_id, seq),
  foreign key (tenant_id, sale_id) references sales (tenant_id, id) on delete restrict
);

-- ---------------------------------------------------------------- sync + alerts
create table sync_events (
  tenant_id    uuid not null,
  event_id     uuid not null,
  device_id    uuid not null,
  seq          bigint not null,
  type         text not null,
  status       text not null check (status in ('applied', 'rejected')),
  error        jsonb,
  payload      jsonb,                         -- kept for rejected events, so nothing a till sent is ever lost
  occurred_at  timestamptz not null,
  received_at  timestamptz not null default now(),
  primary key (tenant_id, event_id),
  foreign key (tenant_id, device_id) references pos_devices (tenant_id, id) on delete cascade
);
create index sync_events_device_idx on sync_events (tenant_id, device_id, seq);

create table pos_alerts (
  tenant_id    uuid not null,
  id           uuid not null default gen_random_uuid(),
  location_id  uuid not null,
  device_id    uuid,
  type         text not null,
  ref_type     text,
  ref_id       uuid,
  details      jsonb not null default '{}',
  created_at   timestamptz not null default now(),
  resolved_at  timestamptz,
  resolved_by  uuid,
  primary key (tenant_id, id),
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete cascade,
  foreign key (tenant_id, device_id) references pos_devices (tenant_id, id) on delete cascade,
  foreign key (tenant_id, resolved_by) references users (tenant_id, id) on delete set null (resolved_by)
);
create index pos_alerts_open_idx on pos_alerts (tenant_id, location_id, created_at desc) where resolved_at is null;

-- ---------------------------------------------------------------- RLS + grants
do $$
declare
  t text;
begin
  foreach t in array array[
    'stock_levels', 'stock_movements', 'pos_devices', 'customers', 'shifts',
    'sales', 'sale_lines', 'sale_payments', 'sync_events', 'pos_alerts'
  ]
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = app_current_tenant()) with check (tenant_id = app_current_tenant())',
      t
    );
    execute format('grant select, insert, update, delete on %I to mbr_platform', t);
  end loop;
end
$$;

-- Mutable operational state.
grant select, insert, update on stock_levels, pos_devices, customers, shifts, pos_alerts to mbr_app;
-- Append-only records.
grant select, insert on stock_movements, sales, sale_lines, sale_payments, sync_events to mbr_app;
grant usage on all sequences in schema public to mbr_app, mbr_platform;
