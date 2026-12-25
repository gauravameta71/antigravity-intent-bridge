import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

const ALLOWED_PLUGIN_FIELDS = new Set([
  "name",
  "displayName",
  "version",
  "description",
  "logo",
  "suggestedPrompts",
  "author",
  "homepage",
  "repository",
  "disabled",
]);

const shouldCopy = (src) => {
  const base = path.basename(src);
  return !base.startsWith("._") && base !== ".DS_Store";
};

const rootDir = process.cwd();
const pluginManifestSrc = path.join(rootDir, "plugin", "plugin.json");
const mcpConfigSrc = path.join(rootDir, "plugin", "mcp_config.json");
const logoSrc = path.join(rootDir, "assets", "logo.svg");
const skillsSrc = path.join(rootDir, "plugin", "skills");
const distSrc = path.join(rootDir, "dist");

const manifest = JSON.parse(readFileSync(pluginManifestSrc, "utf8"));
const unexpectedKeys = Object.keys(manifest).filter(
  (k) => !ALLOWED_PLUGIN_FIELDS.has(k),
);
if (unexpectedKeys.length > 0) {
  throw new Error(
    `plugin.json contains unexpected top-level fields: ${unexpectedKeys.join(", ")}`,
  );
}

const targetDir = path.join(
  os.homedir(),
  ".gemini",
  "config",
  "plugins",
  "intent-bridge",
);
if (path.basename(targetDir) !== "intent-bridge") {
  throw new Error(`Refusing to wipe unexpected target path: ${targetDir}`);
}

rmSync(targetDir, { recursive: true, force: true });
mkdirSync(path.join(targetDir, "assets"), { recursive: true });

cpSync(pluginManifestSrc, path.join(targetDir, "plugin.json"));
cpSync(mcpConfigSrc, path.join(targetDir, "mcp_config.json"));
cpSync(logoSrc, path.join(targetDir, "assets", "logo.svg"));

if (existsSync(skillsSrc)) {
  cpSync(skillsSrc, path.join(targetDir, "skills"), {
    recursive: true,
    filter: shouldCopy,
  });
}

cpSync(distSrc, path.join(targetDir, "dist"), {
  recursive: true,
  filter: shouldCopy,
});

const serverEntry = path.join(targetDir, "dist", "server", "index.js");
chmodSync(serverEntry, 0o755);

console.log(`Installed intent-bridge plugin to ${targetDir}`);
