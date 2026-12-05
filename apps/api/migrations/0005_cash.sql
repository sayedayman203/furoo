-- 0005_cash.sql
-- Milestone 4: branch cashbox periods, remittances, expenses and report
-- exports (SRS 6.1 - 6.3).
--
-- Design notes
--   * A cashbox is a LEDGER (cashbox_movements, append-only) grouped into
--     open-ended PERIODS (cashbox_periods). A period opens with the cash
--     carried over from the previous one, receives the cash of every cashier
--     shift that closes at the branch, pays expenses, and closes when the
--     manager counts the box and remits cash. Expected cash = sum of the
--     period's movements; it is never stored as a running number that could
--     drift from the ledger.
--   * At most one open period per branch (partial unique index). A closed
--     period is frozen by a trigger, even for the application role.
--   * Remittances behave like stock in transit (M3): the cash leaves the box
--     when the period closes; the approval engine releases it; head office or
--     the bank confirms what actually arrived. A rejection puts the cash back
--     into the branch's open period as a new movement (never an edit).
--   * Expenses reuse the approval engine with amount thresholds; branch limits
--     (single / monthly) add a mandatory approval when exceeded. Paid expenses
--     are final.
--   * Export jobs are tenant rows like everything else, so a file can only be
--     listed or downloaded inside its own company's RLS context.

-- ---------------------------------------------------------------- business day per branch
alter table locations add column timezone text not null default 'Africa/Cairo';

-- ---------------------------------------------------------------- approval engine: new processes
alter table workflow_stages drop constraint workflow_stages_process_check;
alter table workflow_stages add constraint workflow_stages_process_check
  check (process in ('transfer', 'reservation', 'stock_count', 'expense', 'remittance'));
alter table approval_requests drop constraint approval_requests_process_check;
alter table approval_requests add constraint approval_requests_process_check
  check (process in ('transfer', 'reservation', 'stock_count', 'expense', 'remittance'));
-- Money documents show their amount in the approval inbox.
alter table approval_requests add column amount numeric(14, 3);
alter table approval_requests add column currency char(3);

-- ---------------------------------------------------------------- cashbox periods + ledger
create table cashbox_periods (
  tenant_id        uuid not null,
  id               uuid not null default gen_random_uuid(),
  number           text not null,
  location_id      uuid not null,
  currency         char(3) not null,
  status           text not null default 'open' check (status in ('open', 'closed')),
  opening_balance  numeric(14, 3) not null default 0,
  opened_at        timestamptz not null default now(),
  closed_at        timestamptz,
  expected_cash    numeric(14, 3),
  counted_cash     numeric(14, 3),
  variance         numeric(14, 3),
  remitted         numeric(14, 3),
  carried_over     numeric(14, 3),
  closed_by        uuid,
  note             text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete cascade,
  foreign key (tenant_id, closed_by) references users (tenant_id, id) on delete set null (closed_by),
  check (status = 'open' or (closed_at is not null and counted_cash is not null and expected_cash is not null))
);
create unique index cashbox_periods_number_key on cashbox_periods (tenant_id, number);
create unique index cashbox_periods_one_open on cashbox_periods (tenant_id, location_id) where status = 'open';
create index cashbox_periods_location_idx on cashbox_periods (tenant_id, location_id, opened_at desc);
create trigger cashbox_periods_updated_at before update on cashbox_periods for each row execute function set_updated_at();

-- A closed period is history: nobody (not even a buggy service) can reopen or edit it.
create or replace function cashbox_period_guard() returns trigger
language plpgsql as $$
begin
  if old.status = 'closed' then
    raise exception 'cashbox period % is closed', old.number using errcode = 'check_violation';
  end if;
  return new;
end
$$;
create trigger cashbox_periods_guard before update on cashbox_periods for each row execute function cashbox_period_guard();

create table cashbox_movements (
  id           bigint generated always as identity,
  tenant_id    uuid not null,
  period_id    uuid not null,
  location_id  uuid not null,
  currency     char(3) not null,
  kind         text not null check (kind in ('opening', 'shift_close', 'expense', 'count_variance', 'remittance', 'remittance_reversal')),
  amount       numeric(14, 3) not null,               -- + into the box, - out of it
  ref_type     text,
  ref_id       uuid,
  note         text,
  user_id      uuid,
  created_at   timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, period_id) references cashbox_periods (tenant_id, id) on delete cascade,
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete cascade,
  foreign key (tenant_id, user_id) references users (tenant_id, id) on delete set null (user_id)
);
create index cashbox_movements_period_idx on cashbox_movements (tenant_id, period_id, id);
-- Movements only ever land in an OPEN period.
create or replace function cashbox_movement_guard() returns trigger
language plpgsql as $$
begin
  if not exists (select 1 from cashbox_periods p where p.tenant_id = new.tenant_id and p.id = new.period_id and p.status = 'open') then
    raise exception 'cashbox period is closed' using errcode = 'check_violation';
  end if;
  return new;
end
$$;
create trigger cashbox_movements_guard before insert on cashbox_movements for each row execute function cashbox_movement_guard();

-- One inflow per shift, ever (shift close events can be re-delivered by the sync).
create unique index cashbox_movements_shift_once on cashbox_movements (tenant_id, ref_id) where kind = 'shift_close';

-- ---------------------------------------------------------------- remittances
create table remittances (
  tenant_id        uuid not null,
  id               uuid not null default gen_random_uuid(),
  number           text not null,
  location_id      uuid not null,
  period_id        uuid not null,
  currency         char(3) not null,
  amount           numeric(14, 3) not null check (amount > 0),
  destination      text not null check (destination in ('head_office', 'bank')),
  reference        text,
  note             text,
  status           text not null default 'pending_approval'
                   check (status in ('pending_approval', 'returned', 'in_transit', 'received', 'rejected', 'cancelled')),
  received_amount  numeric(14, 3) check (received_amount >= 0),
  received_by      uuid,
  received_at      timestamptz,
  received_note    text,
  requested_by     uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete cascade,
  foreign key (tenant_id, period_id) references cashbox_periods (tenant_id, id) on delete cascade,
  foreign key (tenant_id, received_by) references users (tenant_id, id) on delete set null (received_by),
  foreign key (tenant_id, requested_by) references users (tenant_id, id) on delete set null (requested_by),
  check (status <> 'received' or received_amount is not null)
);
create unique index remittances_number_key on remittances (tenant_id, number);
create unique index remittances_one_per_period on remittances (tenant_id, period_id);
create index remittances_status_idx on remittances (tenant_id, status, created_at);
create trigger remittances_updated_at before update on remittances for each row execute function set_updated_at();

-- ---------------------------------------------------------------- expenses
create table expense_categories (
  tenant_id   uuid not null references tenants (id) on delete cascade,
  id          uuid not null default gen_random_uuid(),
  name_en     text not null,
  name_ar     text not null,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id)
);
create unique index expense_categories_name_key on expense_categories (tenant_id, lower(name_en));

create table expense_limits (
  tenant_id    uuid not null,
  location_id  uuid not null,
  per_expense  numeric(14, 3) check (per_expense > 0),
  monthly      numeric(14, 3) check (monthly > 0),
  updated_at   timestamptz not null default now(),
  primary key (tenant_id, location_id),
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete cascade
);
create trigger expense_limits_updated_at before update on expense_limits for each row execute function set_updated_at();

create table expenses (
  tenant_id         uuid not null,
  id                uuid not null default gen_random_uuid(),
  number            text not null,
  location_id       uuid not null,
  category_id       uuid not null,
  currency          char(3) not null,
  amount            numeric(14, 3) not null check (amount > 0),
  description       text not null,
  payee             text,
  spent_on          date not null,
  status            text not null default 'pending_approval'
                    check (status in ('pending_approval', 'returned', 'paid', 'rejected', 'cancelled')),
  over_per_expense  boolean not null default false,
  over_monthly      boolean not null default false,
  receipt_key       text,
  receipt_name      text,
  receipt_type      text,
  receipt_size      integer,
  paid_at           timestamptz,
  period_id         uuid,
  requested_by      uuid,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete cascade,
  foreign key (tenant_id, category_id) references expense_categories (tenant_id, id) on delete restrict,
  foreign key (tenant_id, period_id) references cashbox_periods (tenant_id, id) on delete restrict,
  foreign key (tenant_id, requested_by) references users (tenant_id, id) on delete set null (requested_by),
  check (status <> 'paid' or (paid_at is not null and period_id is not null))
);
create unique index expenses_number_key on expenses (tenant_id, number);
create index expenses_location_idx on expenses (tenant_id, location_id, spent_on desc);
create trigger expenses_updated_at before update on expenses for each row execute function set_updated_at();

-- Paid, rejected and cancelled expenses are final.
create or replace function expense_guard() returns trigger
language plpgsql as $$
begin
  if old.status in ('paid', 'rejected', 'cancelled') then
    raise exception 'expense % is %', old.number, old.status using errcode = 'check_violation';
  end if;
  return new;
end
$$;
create trigger expenses_guard before update on expenses for each row execute function expense_guard();

-- ---------------------------------------------------------------- report exports
create table export_jobs (
  tenant_id     uuid not null references tenants (id) on delete cascade,
  id            uuid not null default gen_random_uuid(),
  report        text not null,
  format        text not null check (format in ('xlsx', 'pdf')),
  locale        text not null default 'ar' check (locale in ('ar', 'en')),
  params        jsonb not null default '{}',
  status        text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  file_key      text,
  file_name     text,
  size_bytes    integer,
  row_count     integer,
  error         text,
  requested_by  uuid not null,
  created_at    timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz,
  primary key (tenant_id, id),
  foreign key (tenant_id, requested_by) references users (tenant_id, id) on delete cascade
);
create index export_jobs_user_idx on export_jobs (tenant_id, requested_by, created_at desc);
create index export_jobs_queued_idx on export_jobs (created_at) where status in ('queued', 'running');

-- ---------------------------------------------------------------- reporting indexes
create index sales_location_time_idx on sales (tenant_id, location_id, occurred_at);

-- ---------------------------------------------------------------- RLS + grants
do $$
declare
  t text;
begin
  foreach t in array array[
    'cashbox_periods', 'cashbox_movements', 'remittances', 'expense_categories', 'expense_limits', 'expenses', 'export_jobs'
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

-- Documents with a lifecycle.
grant select, insert, update on cashbox_periods, remittances, expense_categories, expenses, export_jobs to mbr_app;
-- Configuration.
grant select, insert, update, delete on expense_limits to mbr_app;
-- Append-only ledger.
grant select, insert on cashbox_movements to mbr_app;
grant usage on all sequences in schema public to mbr_app, mbr_platform;
