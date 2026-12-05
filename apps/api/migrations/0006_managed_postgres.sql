-- 0006_managed_postgres.sql
-- Makes the schema safe and workable on managed Postgres (e.g. Supabase), where
-- the migration user is not a superuser and the database ships with extra roles.
--
--   1. platform_access policies: members of mbr_platform see and change every row.
--      This is what BYPASSRLS on the platform login role already gives; the
--      policies make it independent of that attribute, which a non-superuser
--      migration user may not be allowed to grant (see migrator.ensureLoginRole).
--      mbr_app is NOT a member of mbr_platform, so tenant isolation is unchanged.
--   2. Our functions are executable only by our roles (functions get EXECUTE for
--      PUBLIC by default; auth_resolve_tenant is SECURITY DEFINER).
--   3. If Supabase's Data API roles exist (anon, authenticated, service_role),
--      they lose every privilege on our tables, sequences and functions, now and
--      for objects created later by the migration user. Furoo never uses the
--      Data API; it should also be switched off in the Supabase dashboard.

do $$
declare
  t text;
begin
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
  loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = 'platform_access') then
      execute format('create policy platform_access on %I to mbr_platform using (true) with check (true)', t);
    end if;
  end loop;
end
$$;

revoke execute on function app_current_tenant(), auth_resolve_tenant(text) from public;
grant execute on function app_current_tenant() to mbr_app, mbr_platform;
grant execute on function auth_resolve_tenant(text) to mbr_app, mbr_platform;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema public from %I', r);
      execute format('revoke all on all sequences in schema public from %I', r);
      execute format('revoke all on all functions in schema public from %I', r);
      execute format('alter default privileges in schema public revoke all on tables from %I', r);
      execute format('alter default privileges in schema public revoke all on sequences from %I', r);
      execute format('alter default privileges in schema public revoke all on functions from %I', r);
    end if;
  end loop;
end
$$;
