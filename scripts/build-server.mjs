import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, "..");
const entryPoint = path.join(rootDir, "src", "server", "index.ts");
const outfile = path.join(rootDir, "dist", "server", "index.js");
mkdirSync(path.dirname(outfile), { recursive: true });

await build({
  entryPoints: [entryPoint],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile,
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});

chmodSync(outfile, 0o755);
console.log(`Built ${outfile}`);
