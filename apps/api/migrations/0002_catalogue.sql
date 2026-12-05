-- 0002_catalogue.sql
-- Central catalogue (SRS 4.1): products defined once per tenant; variants are
-- size x colour only, each with its own SKU and barcode; prices live in one
-- price list per currency, at variant level (price may differ by size).

create table categories (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants (id) on delete cascade,
  name_en     text not null,
  name_ar     text not null,
  parent_id   uuid,
  created_at  timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, parent_id) references categories (tenant_id, id) on delete set null (parent_id)
);

create table sizes (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants (id) on delete cascade,
  code        text not null,
  sort_order  integer not null default 0,
  unique (tenant_id, id)
);
create unique index sizes_tenant_code_key on sizes (tenant_id, lower(code));

create table colours (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references tenants (id) on delete cascade,
  code       text not null,
  name_en    text not null,
  name_ar    text not null,
  hex        char(7) check (hex ~ '^#[0-9a-fA-F]{6}$'),
  unique (tenant_id, id)
);
create unique index colours_tenant_code_key on colours (tenant_id, lower(code));

-- Brand-tier features (FR-CAT-06): gated by the plan's `seasons` / `collections` features.
create table seasons (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants (id) on delete cascade,
  code        text not null,
  name_en     text not null,
  name_ar     text not null,
  created_at  timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index seasons_tenant_code_key on seasons (tenant_id, lower(code));

create table collections (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants (id) on delete cascade,
  code        text not null,
  name_en     text not null,
  name_ar     text not null,
  season_id   uuid,
  created_at  timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, season_id) references seasons (tenant_id, id) on delete set null (season_id)
);
create unique index collections_tenant_code_key on collections (tenant_id, lower(code));

create table products (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references tenants (id) on delete cascade,
  code              text not null,
  name_en           text not null,
  name_ar           text not null,
  description       text,
  category_id       uuid,
  season_id         uuid,
  collection_id     uuid,
  max_discount_pct  numeric(5, 2) not null default 0 check (max_discount_pct between 0 and 100),
  is_returnable     boolean not null default true,
  is_exchangeable   boolean not null default true,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, category_id) references categories (tenant_id, id) on delete set null (category_id),
  foreign key (tenant_id, season_id) references seasons (tenant_id, id) on delete set null (season_id),
  foreign key (tenant_id, collection_id) references collections (tenant_id, id) on delete set null (collection_id)
);
create unique index products_tenant_code_key on products (tenant_id, lower(code));
create index products_tenant_name_idx on products (tenant_id, name_en);
create trigger products_updated_at before update on products for each row execute function set_updated_at();

create table product_variants (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  product_id  uuid not null,
  size_id     uuid not null,
  colour_id   uuid not null,
  sku         text not null,
  barcode     text not null,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, product_id, size_id, colour_id),
  unique (tenant_id, barcode),
  foreign key (tenant_id, product_id) references products (tenant_id, id) on delete cascade,
  foreign key (tenant_id, size_id) references sizes (tenant_id, id) on delete restrict,
  foreign key (tenant_id, colour_id) references colours (tenant_id, id) on delete restrict
);
create unique index product_variants_tenant_sku_key on product_variants (tenant_id, lower(sku));

create table price_lists (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants (id) on delete cascade,
  currency    char(3) not null,
  name        text not null,
  created_at  timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, currency)          -- one price list per currency (FR-CAT-04)
);

create table variant_prices (
  tenant_id      uuid not null,
  price_list_id  uuid not null,
  variant_id     uuid not null,
  price          numeric(14, 3) not null check (price >= 0),
  updated_at     timestamptz not null default now(),
  primary key (tenant_id, price_list_id, variant_id),
  foreign key (tenant_id, price_list_id) references price_lists (tenant_id, id) on delete cascade,
  foreign key (tenant_id, variant_id) references product_variants (tenant_id, id) on delete cascade
);
create index variant_prices_variant_idx on variant_prices (tenant_id, variant_id);
create trigger variant_prices_updated_at before update on variant_prices for each row execute function set_updated_at();

do $$
declare
  t text;
begin
  foreach t in array array[
    'categories', 'sizes', 'colours', 'seasons', 'collections',
    'products', 'product_variants', 'price_lists', 'variant_prices'
  ]
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = app_current_tenant()) with check (tenant_id = app_current_tenant())',
      t
    );
    execute format('grant select, insert, update, delete on %I to mbr_app, mbr_platform', t);
  end loop;
end
$$;
