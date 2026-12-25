import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const outfile = path.resolve("dist/server/index.js");
mkdirSync(path.dirname(outfile), { recursive: true });

await build({
  entryPoints: ["src/server/index.ts"],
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
