// Cross-platform `rm -rf` for build scripts (npm runs scripts with cmd.exe on Windows).
import { rmSync } from 'node:fs';

for (const target of process.argv.slice(2)) rmSync(target, { recursive: true, force: true });
