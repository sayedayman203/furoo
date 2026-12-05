import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;

// One of OWASP's equivalent scrypt profiles (N=2^15, r=8, p=3): ~32 MiB per hash,
// friendlier to small containers than N=2^17/p=1. Parameters are stored with each
// hash, so they can be raised later without breaking existing logins.
const N = 2 ** 15;
const R = 8;
const P = 3;
const KEY_LEN = 32;
const MAX_MEM = 64 * 1024 * 1024;

/** Format: `scrypt$N$r$p$<salt b64>$<hash b64>` */
export async function hashPassword(password: string, cost = N): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, KEY_LEN, { N: cost, r: R, p: P, maxmem: MAX_MEM });
  return ['scrypt', cost, R, P, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, saltB64, hashB64] = stored.split('$');
  if (algo !== 'scrypt' || !n || !r || !p || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const key = await scryptAsync(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: MAX_MEM,
  });
  return key.length === expected.length && timingSafeEqual(key, expected);
}
