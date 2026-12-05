-- 0004_inventory.sql
-- Milestone 3: stock ledger, purchasing, transfers with configurable approval
-- workflows, cross-branch reservations and barcode stock counts (SRS 3.3, 4.4, 5).
--
-- Design notes
--   * The ledger stays one table: stock_movements. Every change of stock is a
--     movement (FR-INV-02), now with the acting user and a bucket:
--       on_hand  - physical stock at the location
--       reserved - units held for approved customer reservations (FR-RES-03)
--     stock_levels keeps both running totals; available = on_hand - reserved.
--   * In-transit stock is owned by the transfer document (FR-TRF-03): it has
--     left the source (transfer_out) and not yet reached the destination
--     (transfer_in); it is derived from transfer_lines, never stored twice.
--   * One generic approval engine (approval_requests / _stages / _actions)
--     serves transfers, reservations and stock counts (and expenses in M4).
--     The tenant's chain lives in workflow_stages; when a document is
--     submitted, the stages that apply to it are COPIED into
--     approval_request_stages, so editing a workflow never changes a request
--     that is already in flight.
--   * Receipts, supplier payments and approval history are append-only for
--     the application role, like sales.

-- ---------------------------------------------------------------- ledger
alter table stock_levels add column reserved integer not null default 0;
alter table stock_levels add constraint stock_levels_reserved_check check (reserved >= 0);

alter table stock_movements drop constraint stock_movements_reason_check;
alter table stock_movements add constraint stock_movements_reason_check check (reason in (
  'opening', 'sale', 'return', 'exchange', 'adjustment',
  'purchase_receipt', 'manufacture_receipt', 'transfer_out', 'transfer_in',
  'count_adjustment', 'reservation_hold', 'reservation_release'
));
alter table stock_movements add column bucket text not null default 'on_hand' check (bucket in ('on_hand', 'reserved'));
alter table stock_movements add column user_id uuid;
alter table stock_movements add constraint stock_movements_user_fk
  foreign key (tenant_id, user_id) references users (tenant_id, id) on delete set null (user_id);
create index stock_movements_ref_idx on stock_movements (tenant_id, ref_type, ref_id) where ref_id is not null;
-- Slow-moving report: last sale per location/variant.
create index stock_movements_sales_idx on stock_movements (tenant_id, location_id, variant_id, created_at desc) where reason = 'sale';

-- ---------------------------------------------------------------- purchasing (FR-PUR-01..03)
create table suppliers (
  tenant_id   uuid not null references tenants (id) on delete cascade,
  id          uuid not null default gen_random_uuid(),
  code        text not null,
  name        text not null,
  phone       text,
  email       text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id)
);
create unique index suppliers_code_key on suppliers (tenant_id, lower(code));

create table purchase_orders (
  tenant_id     uuid not null,
  id            uuid not null default gen_random_uuid(),
  number        text not null,
  supplier_id   uuid not null,
  location_id   uuid not null,
  currency      char(3) not null,
  status        text not null default 'ordered' check (status in ('ordered', 'partially_received', 'received', 'cancelled')),
  expected_at   date,
  note          text,
  created_by    uuid,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, supplier_id) references suppliers (tenant_id, id) on delete restrict,
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete restrict,
  foreign key (tenant_id, created_by) references users (tenant_id, id) on delete set null (created_by)
);
create unique index purchase_orders_number_key on purchase_orders (tenant_id, number);
create index purchase_orders_location_idx on purchase_orders (tenant_id, location_id, created_at desc);
create trigger purchase_orders_updated_at before update on purchase_orders for each row execute function set_updated_at();

create table purchase_order_lines (
  tenant_id     uuid not null,
  po_id         uuid not null,
  line_no       smallint not null,
  variant_id    uuid not null,
  qty_ordered   integer not null check (qty_ordered > 0),
  qty_received  integer not null default 0 check (qty_received >= 0),
  unit_cost     numeric(14, 3) not null check (unit_cost >= 0),
  primary key (tenant_id, po_id, line_no),
  unique (tenant_id, po_id, variant_id),
  foreign key (tenant_id, po_id) references purchase_orders (tenant_id, id) on delete cascade,
  foreign key (tenant_id, variant_id) references product_variants (tenant_id, id) on delete restrict
);

-- A receipt document: against a purchase order, or a manufacture stock-in.
create table goods_receipts (
  tenant_id          uuid not null,
  id                 uuid not null default gen_random_uuid(),
  number             text not null,
  kind               text not null check (kind in ('purchase', 'manufacture')),
  purchase_order_id  uuid,
  supplier_id        uuid,
  location_id        uuid not null,
  currency           char(3),
  invoice_no         text,
  note               text,
  received_by        uuid,
  received_at        timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, purchase_order_id) references purchase_orders (tenant_id, id) on delete restrict,
  foreign key (tenant_id, supplier_id) references suppliers (tenant_id, id) on delete restrict,
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete restrict,
  foreign key (tenant_id, received_by) references users (tenant_id, id) on delete set null (received_by),
  constraint goods_receipts_kind_shape check (
    (kind = 'purchase' and purchase_order_id is not null and supplier_id is not null and currency is not null)
    or (kind = 'manufacture' and purchase_order_id is null and supplier_id is null)
  )
);
create unique index goods_receipts_number_key on goods_receipts (tenant_id, number);
create index goods_receipts_po_idx on goods_receipts (tenant_id, purchase_order_id) where purchase_order_id is not null;
create index goods_receipts_supplier_idx on goods_receipts (tenant_id, supplier_id) where supplier_id is not null;

create table goods_receipt_lines (
  tenant_id     uuid not null,
  receipt_id    uuid not null,
  line_no       smallint not null,
  variant_id    uuid not null,
  qty           integer not null check (qty >= 0),
  qty_expected  integer,                         -- outstanding on the order at receipt time (FR-PUR-03)
  unit_cost     numeric(14, 3),
  primary key (tenant_id, receipt_id, line_no),
  foreign key (tenant_id, receipt_id) references goods_receipts (tenant_id, id) on delete restrict,
  foreign key (tenant_id, variant_id) references product_variants (tenant_id, id) on delete restrict
);

create table supplier_payments (
  tenant_id    uuid not null,
  id           uuid not null default gen_random_uuid(),
  supplier_id  uuid not null,
  currency     char(3) not null,
  amount       numeric(14, 3) not null check (amount > 0),
  paid_at      date not null default current_date,
  reference    text,
  recorded_by  uuid,
  created_at   timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, supplier_id) references suppliers (tenant_id, id) on delete restrict,
  foreign key (tenant_id, recorded_by) references users (tenant_id, id) on delete set null (recorded_by)
);
create index supplier_payments_supplier_idx on supplier_payments (tenant_id, supplier_id);

-- ---------------------------------------------------------------- approval workflows (FR-WF-01..04)
create table workflow_stages (
  tenant_id        uuid not null references tenants (id) on delete cascade,
  process          text not null check (process in ('transfer', 'reservation', 'stock_count', 'expense')),
  stage_no         smallint not null check (stage_no between 1 and 6),
  name_en          text not null,
  name_ar          text not null,
  permission_code  text not null references permissions (code) on delete restrict,
  role_id          uuid,
  side             text not null check (side in ('source', 'destination', 'location')),
  min_qty          integer check (min_qty > 0),
  min_value        numeric(14, 3) check (min_value > 0),
  value_currency   char(3),
  primary key (tenant_id, process, stage_no),
  foreign key (tenant_id, role_id) references roles (tenant_id, id) on delete restrict,
  check (min_value is null or value_currency is not null)
);

create table approval_requests (
  tenant_id       uuid not null,
  id              uuid not null default gen_random_uuid(),
  process         text not null check (process in ('transfer', 'reservation', 'stock_count', 'expense')),
  document_id     uuid not null,
  document_number text not null,
  location_id     uuid not null,                 -- the document's home location (lists, audit)
  status          text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'returned', 'cancelled')),
  current_stage   smallint not null default 1,
  stage_count     smallint not null,
  qty             integer not null default 0,
  summary         text not null default '',
  requested_by    uuid,
  created_at      timestamptz not null default now(),
  decided_at      timestamptz,
  primary key (tenant_id, id),
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete restrict,
  foreign key (tenant_id, requested_by) references users (tenant_id, id) on delete set null (requested_by)
);
create index approval_requests_pending_idx on approval_requests (tenant_id, created_at) where status = 'pending';
create index approval_requests_document_idx on approval_requests (tenant_id, document_id, created_at);
-- At most one live request per document.
create unique index approval_requests_one_pending on approval_requests (tenant_id, document_id) where status = 'pending';

create table approval_request_stages (
  tenant_id        uuid not null,
  request_id       uuid not null,
  stage_no         smallint not null,
  name_en          text not null,
  name_ar          text not null,
  permission_code  text not null references permissions (code) on delete restrict,
  role_id          uuid,
  location_id      uuid not null,
  primary key (tenant_id, request_id, stage_no),
  foreign key (tenant_id, request_id) references approval_requests (tenant_id, id) on delete restrict,
  foreign key (tenant_id, role_id) references roles (tenant_id, id) on delete set null (role_id),
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete restrict
);

create table approval_actions (
  id          bigint generated always as identity primary key,
  tenant_id   uuid not null,
  request_id  uuid not null,
  stage_no    smallint,
  action      text not null check (action in ('submit', 'approve', 'reject', 'return', 'auto_approve', 'cancel')),
  actor_id    uuid,
  comment     text,
  created_at  timestamptz not null default now(),
  foreign key (tenant_id, request_id) references approval_requests (tenant_id, id) on delete restrict,
  foreign key (tenant_id, actor_id) references users (tenant_id, id) on delete set null (actor_id)
);
create index approval_actions_request_idx on approval_actions (tenant_id, request_id, id);

-- ---------------------------------------------------------------- reservations (FR-RES-01..05)
create table reservations (
  tenant_id               uuid not null,
  id                      uuid not null default gen_random_uuid(),
  number                  text not null,
  source_location_id      uuid not null,
  requesting_location_id  uuid not null,
  variant_id              uuid not null,
  qty                     integer not null check (qty > 0),
  customer_id             uuid not null,
  status                  text not null default 'pending_approval'
                          check (status in ('pending_approval', 'returned', 'rejected', 'held', 'in_transit', 'arrived', 'expired', 'cancelled')),
  expires_at              timestamptz,
  note                    text,
  requested_by            uuid,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, source_location_id) references locations (tenant_id, id) on delete restrict,
  foreign key (tenant_id, requesting_location_id) references locations (tenant_id, id) on delete restrict,
  foreign key (tenant_id, variant_id) references product_variants (tenant_id, id) on delete restrict,
  foreign key (tenant_id, customer_id) references customers (tenant_id, id) on delete restrict,
  foreign key (tenant_id, requested_by) references users (tenant_id, id) on delete set null (requested_by),
  check (source_location_id <> requesting_location_id),
  check (status <> 'held' or expires_at is not null)
);
create unique index reservations_number_key on reservations (tenant_id, number);
create index reservations_expiry_idx on reservations (expires_at) where status = 'held';
create index reservations_customer_idx on reservations (tenant_id, customer_id);
create trigger reservations_updated_at before update on reservations for each row execute function set_updated_at();

-- ---------------------------------------------------------------- transfers (FR-TRF-01..04)
create table transfers (
  tenant_id                uuid not null,
  id                       uuid not null default gen_random_uuid(),
  number                   text not null,
  source_location_id       uuid not null,
  destination_location_id  uuid not null,
  status                   text not null default 'draft'
                           check (status in ('draft', 'pending_approval', 'returned', 'rejected', 'approved', 'in_transit', 'partially_received', 'received', 'cancelled')),
  reservation_id           uuid,
  note                     text,
  has_discrepancy          boolean not null default false,
  requested_by             uuid,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  approved_at              timestamptz,
  dispatched_at            timestamptz,
  dispatched_by            uuid,
  received_at              timestamptz,
  received_by              uuid,
  primary key (tenant_id, id),
  foreign key (tenant_id, source_location_id) references locations (tenant_id, id) on delete restrict,
  foreign key (tenant_id, destination_location_id) references locations (tenant_id, id) on delete restrict,
  foreign key (tenant_id, reservation_id) references reservations (tenant_id, id) on delete restrict,
  foreign key (tenant_id, requested_by) references users (tenant_id, id) on delete set null (requested_by),
  foreign key (tenant_id, dispatched_by) references users (tenant_id, id) on delete set null (dispatched_by),
  foreign key (tenant_id, received_by) references users (tenant_id, id) on delete set null (received_by),
  check (source_location_id <> destination_location_id)
);
create unique index transfers_number_key on transfers (tenant_id, number);
create unique index transfers_reservation_key on transfers (tenant_id, reservation_id) where reservation_id is not null;
create index transfers_source_idx on transfers (tenant_id, source_location_id, created_at desc);
create index transfers_destination_idx on transfers (tenant_id, destination_location_id, created_at desc);
create trigger transfers_updated_at before update on transfers for each row execute function set_updated_at();

create table transfer_lines (
  tenant_id       uuid not null,
  transfer_id     uuid not null,
  line_no         smallint not null,
  variant_id      uuid not null,
  qty_requested   integer not null check (qty_requested > 0),
  qty_dispatched  integer not null default 0 check (qty_dispatched >= 0),
  qty_received    integer not null default 0 check (qty_received >= 0),
  primary key (tenant_id, transfer_id, line_no),
  unique (tenant_id, transfer_id, variant_id),
  foreign key (tenant_id, transfer_id) references transfers (tenant_id, id) on delete cascade,
  foreign key (tenant_id, variant_id) references product_variants (tenant_id, id) on delete restrict
);

-- ---------------------------------------------------------------- stock counts (FR-STK-01..04)
create table stock_counts (
  tenant_id     uuid not null,
  id            uuid not null default gen_random_uuid(),
  number        text not null,
  location_id   uuid not null,
  scope         text not null check (scope in ('full', 'partial')),
  status        text not null default 'counting' check (status in ('counting', 'pending_approval', 'returned', 'approved', 'rejected', 'cancelled')),
  note          text,
  started_by    uuid,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  submitted_at  timestamptz,
  decided_at    timestamptz,
  primary key (tenant_id, id),
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete restrict,
  foreign key (tenant_id, started_by) references users (tenant_id, id) on delete set null (started_by)
);
create unique index stock_counts_number_key on stock_counts (tenant_id, number);
create index stock_counts_location_idx on stock_counts (tenant_id, location_id, created_at desc);
create trigger stock_counts_updated_at before update on stock_counts for each row execute function set_updated_at();

create table stock_count_lines (
  tenant_id    uuid not null,
  count_id     uuid not null,
  variant_id   uuid not null,
  counted_qty  integer not null default 0 check (counted_qty >= 0),
  book_qty     integer,                          -- snapshot taken when the count is submitted
  primary key (tenant_id, count_id, variant_id),
  foreign key (tenant_id, count_id) references stock_counts (tenant_id, id) on delete cascade,
  foreign key (tenant_id, variant_id) references product_variants (tenant_id, id) on delete restrict
);

-- ---------------------------------------------------------------- RLS + grants
do $$
declare
  t text;
begin
  foreach t in array array[
    'suppliers', 'purchase_orders', 'purchase_order_lines', 'goods_receipts', 'goods_receipt_lines',
    'supplier_payments', 'workflow_stages', 'approval_requests', 'approval_request_stages', 'approval_actions',
    'reservations', 'transfers', 'transfer_lines', 'stock_counts', 'stock_count_lines'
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

-- Documents with a lifecycle (status changes).
grant select, insert, update on suppliers, purchase_orders, purchase_order_lines, approval_requests, reservations, transfers, stock_counts to mbr_app;
-- Editable while the document is a draft / being counted / being configured.
grant select, insert, update, delete on transfer_lines, stock_count_lines, workflow_stages to mbr_app;
-- Append-only records.
grant select, insert on goods_receipts, goods_receipt_lines, supplier_payments, approval_request_stages, approval_actions to mbr_app;
grant usage on all sequences in schema public to mbr_app, mbr_platform;
