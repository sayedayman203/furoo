// Writes a nested package.json declaring the module type of a build output
// directory. The shared package is published dual (ESM + CJS) so the NestJS API
// can `require` it and the Vite web app can `import` it.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, type] = process.argv.slice(2);
if (!dir || (type !== 'module' && type !== 'commonjs')) {
  throw new Error('usage: mark-module-type.mjs <dir> <module|commonjs>');
}
writeFileSync(join(dir, 'package.json'), JSON.stringify({ type }, null, 2) + '\n');
