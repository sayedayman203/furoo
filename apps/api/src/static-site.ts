import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { NextFunction, Request, Response } from 'express';

// Single-origin hosting: the API also serves the built back office at `/` and
// the till PWA at `/pos/`, so the refresh cookie and the API share one origin.
// Same rules as hosting/proxy.mjs: SPA fallback to each app's index.html,
// hashed assets cached forever, a missing asset is a real 404 (never HTML).

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};
const SECURITY = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY' };

function fileFor(root: string, rel: string): { full: string; size: number } | null {
  const full = normalize(join(root, rel));
  if (full !== root && !full.startsWith(root + sep)) return null;
  try {
    const st = statSync(full);
    return st.isFile() ? { full, size: st.size } : null;
  } catch {
    return null;
  }
}

/** Express middleware; anything under /api and /health falls through to Nest. */
export function staticSite(dir: string) {
  const base = resolve(dir);
  return (req: Request, res: Response, next: NextFunction): void => {
    const rawPath = req.url.split('?')[0] ?? '/';
    if (rawPath === '/api' || rawPath.startsWith('/api/') || rawPath === '/health') return next();
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let path: string;
    try {
      path = decodeURIComponent(rawPath);
    } catch {
      res.status(400).end();
      return;
    }
    if (path === '/pos') {
      res.redirect(301, '/pos/');
      return;
    }
    const isPos = path.startsWith('/pos/');
    const root = join(base, isPos ? 'pos' : 'web');
    const rel = isPos ? path.slice(4) : path;
    let file = rel !== '/' ? fileFor(root, rel) : null;
    if (!file && /\.[a-z0-9]+$/i.test(rel) && !rel.endsWith('.html')) {
      res.status(404).set(SECURITY).end('Not found');
      return;
    }
    file ??= fileFor(root, '/index.html');
    if (!file) {
      res.status(503).set(SECURITY).end('Front-end build missing');
      return;
    }
    const immutable = file.full.includes(`${sep}assets${sep}`);
    res.status(200).set({
      ...SECURITY,
      'content-type': TYPES[extname(file.full)] ?? 'application/octet-stream',
      'content-length': String(file.size),
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(file.full).pipe(res);
  };
}

/** 404 for the operator API when it is switched off (public deployments). */
export function hidePlatformApi(req: Request, res: Response, next: NextFunction): void {
  const path = req.url.split('?')[0] ?? '';
  if (path === '/api/v1/platform' || path.startsWith('/api/v1/platform/')) {
    res.status(404).json({ message: 'Not found' });
    return;
  }
  next();
}
