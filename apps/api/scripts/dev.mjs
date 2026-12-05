#!/usr/bin/env node
// Cross-platform dev runner: TypeScript in watch mode + the API restarted on every
// rebuild. (A shell `a & b` only works in POSIX shells; npm uses cmd.exe on Windows.)
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
const children = [];
const run = (args) => {
  const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit' });
  children.push(child);
  child.on('exit', (code) => {
    for (const c of children) if (c !== child) c.kill();
    process.exit(code ?? 0);
  });
  return child;
};

run([tsc, '-p', 'tsconfig.build.json', '--watch', '--preserveWatchOutput']);

// Start the server once the first build has produced dist/main.js.
const main = join(root, 'dist', 'main.js');
const start = () => run(['--watch-path=dist', '--env-file-if-exists=../../.env', 'dist/main.js']);
if (existsSync(main)) start();
else {
  const timer = setInterval(() => {
    if (existsSync(main)) {
      clearInterval(timer);
      start();
    }
  }, 500);
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => children.forEach((c) => c.kill(signal)));
