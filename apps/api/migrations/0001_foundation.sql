-- 0001_foundation.sql
-- Platform tables (plans, tenants, permission catalogue), tenant-scoped identity
-- and access control, locations, audit log - all protected by Row-Level Security.
--
-- Isolation model (SRS FR-TEN-01/02):
--   * every tenant-owned table has a NOT NULL tenant_id;
--   * RLS policies compare it with app_current_tenant(), which reads the
--     transaction-local setting `app.tenant_id` set by the API per request;
--   * no setting => app_current_tenant() is NULL => no rows visible (fail closed);
--   * FORCE ROW LEVEL SECURITY applies the policies to the table owner as well;
--   * tenant relations use composite foreign keys (tenant_id, x_id) so a row can
--     never point at another tenant's row (FK checks themselves bypass RLS).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- roles
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'mbr_app') then
    create role mbr_app nologin;          -- tenant requests; subject to RLS
  end if;
  if not exists (select 1 from pg_roles where rolname = 'mbr_platform') then
    create role mbr_platform nologin;     -- operator console + provisioning
  end if;
end
$$;

-- ---------------------------------------------------------------- helpers
create or replace function app_current_tenant() returns uuid
  language sql stable
  as $$ select nullif(current_setting('app.tenant_id', true), '')::uuid $$;

create or replace function set_updated_at() returns trigger
  language plpgsql
  as $$ begin new.updated_at := now(); return new; end $$;

-- ---------------------------------------------------------------- platform
create table plans (
  id              uuid primary key default gen_random_uuid(),
  code            text not null unique check (code ~ '^[a-z0-9][a-z0-9_-]{1,31}$'),
  name_en         text not null,
  name_ar         text not null,
  price_monthly   numeric(12, 2) not null check (price_monthly >= 0),
  price_currency  char(3) not null default 'USD',
  max_branches    integer check (max_branches >= 0),     -- null = unlimited
  max_warehouses  integer check (max_warehouses >= 0),
  max_users       integer check (max_users >= 0),
  features        text[] not null default '{}',
  is_active       boolean not null default true,
  sort_order      integer not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create trigger plans_updated_at before update on plans for each row execute function set_updated_at();

create table tenants (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name        text not null,
  plan_id     uuid not null references plans (id),
  status      text not null default 'active' check (status in ('active', 'suspended')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create trigger tenants_updated_at before update on tenants for each row execute function set_updated_at();

-- The permission vocabulary; synced from @mbr/shared on every migrate.
create table permissions (
  code       text primary key,
  module     text not null,
  scope      text not null check (scope in ('tenant', 'location')),
  milestone  smallint not null,
  name_en    text not null,
  name_ar    text not null
);

-- Login needs the tenant id before a tenant context exists. This definer
-- function exposes exactly that lookup and nothing else.
create or replace function auth_resolve_tenant(p_slug text)
  returns table (id uuid, status text)
  language sql stable security definer set search_path = public
  as $$ select t.id, t.status from tenants t where t.slug = lower(p_slug) $$;

-- ---------------------------------------------------------------- tenant-owned
create table tenant_settings (
  tenant_id   uuid primary key references tenants (id) on delete cascade,
  settings    jsonb not null default '{}',
  updated_at  timestamptz not null default now()
);
create trigger tenant_settings_updated_at before update on tenant_settings for each row execute function set_updated_at();

-- Per-tenant counters (internal barcodes, document numbers later).
create table tenant_counters (
  tenant_id  uuid not null references tenants (id) on delete cascade,
  name       text not null,
  value      bigint not null default 0,
  primary key (tenant_id, name)
);

create table users (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references tenants (id) on delete cascade,
  email          text not null,
  full_name      text not null,
  password_hash  text not null,
  locale         text not null default 'ar' check (locale in ('ar', 'en')),
  is_active      boolean not null default true,
  is_owner       boolean not null default false,
  last_login_at  timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index users_tenant_email_key on users (tenant_id, lower(email));
create trigger users_updated_at before update on users for each row execute function set_updated_at();

create table roles (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references tenants (id) on delete cascade,
  name         text not null,
  description  text,
  is_system    boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index roles_tenant_name_key on roles (tenant_id, lower(name));
create trigger roles_updated_at before update on roles for each row execute function set_updated_at();

create table role_permissions (
  tenant_id        uuid not null,
  role_id          uuid not null,
  permission_code  text not null references permissions (code) on delete cascade on update cascade,
  primary key (tenant_id, role_id, permission_code),
  foreign key (tenant_id, role_id) references roles (tenant_id, id) on delete cascade
);

-- Branches and standalone warehouses are both stock locations (FR-INV-01).
-- Only branches sell, so only branches carry a currency.
create table locations (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants (id) on delete cascade,
  type        text not null check (type in ('branch', 'warehouse')),
  code        text not null,
  name_en     text not null,
  name_ar     text not null,
  currency    char(3),
  city        text,
  address     text,
  phone       text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, id),
  constraint locations_branch_currency check ((type = 'branch') = (currency is not null))
);
create unique index locations_tenant_code_key on locations (tenant_id, lower(code));
create index locations_tenant_type_idx on locations (tenant_id, type);
create trigger locations_updated_at before update on locations for each row execute function set_updated_at();

-- A role granted to a user over a scope: all locations, or the listed ones.
create table role_assignments (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null,
  user_id        uuid not null,
  role_id        uuid not null,
  all_locations  boolean not null default false,
  created_at     timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, user_id, role_id),
  foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
  foreign key (tenant_id, role_id) references roles (tenant_id, id) on delete restrict
);
create index role_assignments_role_idx on role_assignments (tenant_id, role_id);

create table role_assignment_locations (
  tenant_id      uuid not null,
  assignment_id  uuid not null,
  location_id    uuid not null,
  primary key (tenant_id, assignment_id, location_id),
  foreign key (tenant_id, assignment_id) references role_assignments (tenant_id, id) on delete cascade,
  foreign key (tenant_id, location_id) references locations (tenant_id, id) on delete cascade
);

create table refresh_tokens (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  user_id     uuid not null,
  family_id   uuid not null,
  token_hash  text not null,
  expires_at  timestamptz not null,
  revoked_at  timestamptz,
  created_at  timestamptz not null default now(),
  foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
);
create index refresh_tokens_family_idx on refresh_tokens (tenant_id, family_id);

-- Append-only: the app role may insert and read, never update or delete (FR-RBAC-05).
create table audit_logs (
  id             bigint generated always as identity primary key,
  tenant_id      uuid not null references tenants (id) on delete cascade,
  actor_user_id  uuid,
  action         text not null,
  entity_type    text not null,
  entity_id      text,
  location_id    uuid,
  before         jsonb,
  after          jsonb,
  ip             text,
  created_at     timestamptz not null default now()
);
create index audit_logs_tenant_created_idx on audit_logs (tenant_id, created_at desc);
create index audit_logs_tenant_entity_idx on audit_logs (tenant_id, entity_type, entity_id);

-- ---------------------------------------------------------------- RLS
do $$
declare
  t text;
begin
  foreach t in array array[
    'tenant_settings', 'tenant_counters', 'users', 'roles', 'role_permissions',
    'locations', 'role_assignments', 'role_assignment_locations', 'refresh_tokens', 'audit_logs'
  ]
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = app_current_tenant()) with check (tenant_id = app_current_tenant())',
      t
    );
  end loop;
end
$$;

-- A tenant can read its own tenant row (name, plan) and nothing else. Not FORCEd:
-- the owner must stay exempt so the auth_resolve_tenant() definer can see it.
alter table tenants enable row level security;
create policy tenant_self on tenants for select using (id = app_current_tenant());

-- ---------------------------------------------------------------- grants
grant usage on schema public to mbr_app, mbr_platform;

grant select on plans, permissions, tenants to mbr_app;
grant select, insert, update, delete on
  tenant_settings, tenant_counters, users, roles, role_permissions, locations,
  role_assignments, role_assignment_locations, refresh_tokens
  to mbr_app;
grant select, insert on audit_logs to mbr_app;
grant execute on function auth_resolve_tenant(text), app_current_tenant() to mbr_app;

grant select, insert, update, delete on all tables in schema public to mbr_platform;
grant usage on all sequences in schema public to mbr_app, mbr_platform;
