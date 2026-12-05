import { deriveRoleUrl, pgConfig } from './pg-connection';
import { roleNameFromUrl } from './migrator';

const SUPABASE = 'postgresql://postgres.kguwmezrkshcstpchjwu:p%40ss@aws-1-eu-central-1.pooler.supabase.com:5432/postgres?sslmode=require';

describe('managed Postgres connection helpers', () => {
  it('leaves the connection string alone when DATABASE_SSL is unset or disable', () => {
    expect(pgConfig('postgres://a:b@h/db?sslmode=disable', {})).toEqual({ connectionString: 'postgres://a:b@h/db?sslmode=disable' });
    expect(pgConfig('postgres://a:b@h/db', { DATABASE_SSL: 'disable' }).ssl).toBeUndefined();
  });

  it('require: encrypts without CA verification and strips sslmode from the URL', () => {
    const c = pgConfig(SUPABASE, { DATABASE_SSL: 'require' });
    expect(c.ssl).toEqual({ rejectUnauthorized: false });
    expect(c.connectionString).not.toContain('sslmode');
    expect(c.connectionString).toContain('postgres.kguwmezrkshcstpchjwu');
  });

  it('verify: verifies, with an optional CA', () => {
    expect(pgConfig(SUPABASE, { DATABASE_SSL: 'verify', DATABASE_SSL_CA: 'PEM' }).ssl).toEqual({ rejectUnauthorized: true, ca: 'PEM' });
    expect(() => pgConfig(SUPABASE, { DATABASE_SSL: 'maybe' })).toThrow(/DATABASE_SSL/);
  });

  it('reads the role name without the pooler project suffix', () => {
    expect(roleNameFromUrl(SUPABASE)).toBe('postgres');
    expect(roleNameFromUrl('postgres://furoo_app:x@127.0.0.1:5432/db')).toBe('furoo_app');
  });

  it('derives role URLs that keep the pooler suffix, host and options', () => {
    const u = new URL(deriveRoleUrl(SUPABASE, 'furoo_app', 'n3w/pw#'));
    expect(decodeURIComponent(u.username)).toBe('furoo_app.kguwmezrkshcstpchjwu');
    expect(decodeURIComponent(u.password)).toBe('n3w/pw#');
    expect(u.host).toBe('aws-1-eu-central-1.pooler.supabase.com:5432');
    expect(u.pathname).toBe('/postgres');
    expect(roleNameFromUrl(u.toString())).toBe('furoo_app');
    expect(decodeURIComponent(new URL(deriveRoleUrl('postgres://owner:x@localhost/db', 'furoo_app', 'p')).username)).toBe('furoo_app');
  });
});
