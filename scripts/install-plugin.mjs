import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

function isMetadataJunk(filePath) {
  const base = path.basename(filePath);
  return base.startsWith("._") || base === ".DS_Store";
}

function shouldCopy(src) {
  if (isMetadataJunk(src)) {
    return false;
  }
  const stat = lstatSync(src);
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to copy symlink into plugin directory: ${src}`);
  }
  return true;
}

function normalizePermissions(dir, serverEntry) {
  chmodSync(dir, 0o755);
  for (const entry of readdirSync(dir)) {
    const fullPath = path.join(dir, entry);
    const stat = lstatSync(fullPath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Unexpected symlink in installed plugin: ${fullPath}`);
    }
    if (stat.isDirectory()) {
      normalizePermissions(fullPath, serverEntry);
    } else if (fullPath === serverEntry) {
      chmodSync(fullPath, 0o755);
    } else {
      chmodSync(fullPath, 0o644);
    }
  }
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, "..");
const pluginManifestSrc = path.join(rootDir, "plugin", "plugin.json");
const mcpConfigSrc = path.join(rootDir, "plugin", "mcp_config.json");
const logoSrc = path.join(rootDir, "assets", "logo.svg");
const skillsSrc = path.join(rootDir, "plugin", "skills");
const distSrc = path.join(rootDir, "dist");

for (const requiredFile of [pluginManifestSrc, mcpConfigSrc, logoSrc, distSrc]) {
  if (!existsSync(requiredFile)) {
    throw new Error(`Missing required source path: ${requiredFile}`);
  }
  if (lstatSync(requiredFile).isSymbolicLink()) {
    throw new Error(`Refusing to install from symlink: ${requiredFile}`);
  }
}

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

cpSync(pluginManifestSrc, path.join(targetDir, "plugin.json"), {
  dereference: false,
});
cpSync(mcpConfigSrc, path.join(targetDir, "mcp_config.json"), {
  dereference: false,
});
cpSync(logoSrc, path.join(targetDir, "assets", "logo.svg"), {
  dereference: false,
});

if (existsSync(skillsSrc)) {
  cpSync(skillsSrc, path.join(targetDir, "skills"), {
    recursive: true,
    dereference: false,
    filter: shouldCopy,
  });
}

cpSync(distSrc, path.join(targetDir, "dist"), {
  recursive: true,
  dereference: false,
  filter: shouldCopy,
});

const serverEntry = path.join(targetDir, "dist", "server", "index.js");
normalizePermissions(targetDir, serverEntry);

console.log(`Installed intent-bridge plugin to ${targetDir}`);
