import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  isExcludedPath,
  isSecretPath,
  redactText,
  validateProjectRoot,
  verifyChildPath,
} from "../src/server/redaction.js";

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("isSecretPath flags secret files and allows normal source/docs", () => {
  const secretPaths = [
    ".env",
    ".env.local",
    "apps/api/.env.production",
    "certs/server.pem",
    "keys/priv.key",
    "certs/app.p12",
    "certs/app.pfx",
    "android/release.keystore",
    "android/release.jks",
    "id_ed25519",
    "id_ed25519_work",
    "id_rsa.pub",
    "id_rsa_prod",
    "id_rsa-backup",
    "id_rsa2",
    "config/client_secret.json",
    "auth/credentials.json",
    "token.json",
    "service-account-prod.json",
    "/Users/x/.gemini/config/config.json",
    path.join(os.homedir(), ".gemini", "config", "config.json"),
  ];
  for (const p of secretPaths) {
    assert.equal(isSecretPath(p), true, `Expected secret path to be true: ${p}`);
  }

  const safePaths = [
    "src/auth/login.ts",
    "src/utils/tokenizer.ts",
    "README.md",
    "EGM.md",
    "src/server/index.ts",
    "docs/designs/SITEMAP.md",
  ];
  for (const p of safePaths) {
    assert.equal(isSecretPath(p), false, `Expected safe path to be false: ${p}`);
  }
});

test("isExcludedPath flags ignored dirs, lockfiles, media, and secret paths", () => {
  const excludedPaths = [
    "node_modules/a.js",
    "packages/web/node_modules/react/index.js",
    ".git/HEAD",
    "dist/index.js",
    "build/bundle.js",
    "out/main.js",
    ".next/server/app.js",
    ".turbo/cache.json",
    ".dart_tool/package_config.json",
    "Pods/Foo/Foo.h",
    "DerivedData/Build/app",
    "coverage/lcov.info",
    "__pycache__/mod.cpython-315.pyc",
    ".venv/lib/site.py",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "Cargo.lock",
    "assets/photo.png",
    "video.mp4",
    ".env",
    "keys/priv.key",
    "/Users/x/.gemini/config/config.json",
  ];
  for (const p of excludedPaths) {
    assert.equal(isExcludedPath(p), true, `Expected excluded path to be true: ${p}`);
  }

  const includedPaths = [
    "src/server/index.ts",
    "docs/designs/SITEMAP.md",
    "README.md",
    "EGM.md",
    "assets/logo.svg",
  ];
  for (const p of includedPaths) {
    assert.equal(isExcludedPath(p), false, `Expected included path to be false: ${p}`);
  }
});

test("redactText masks credentials and PEM private keys while preserving normal TypeScript", () => {
  const pem = [
    "-----BEGIN PRIVATE KEY-----",
    "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQD1",
    "abcdef1234567890",
    "-----END PRIVATE KEY-----",
  ].join("\n");

  const sample = [
    'const label = "Intent Bridge";',
    "export function add(a: number, b: number): number {",
    "  return a + b;",
    "}",
    "const aws = 'AKIAIOSFODNN7EXAMPLE';",
    "const openai = 'sk-proj-1234567890abcdefghij';",
    "const github = 'ghp_1234567890abcdefghij123456';",
    "const auth = 'Bearer eyJhbGciOiJIUzI1NiJ9.abc.def';",
    "const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';",
    "const db = 'postgres://admin:superSecretPass99@db.example.com:5432/prod';",
    "const stripe = 'whsec_test_1234567890abcdef1234567890';",
    "const npmTok = 'npm_abcdefghijklmnopqrstuvwxyz123456';",
    "JWT_SECRET=my_super_secret_signing_key_2026",
    pem,
  ].join("\n");

  const redacted = redactText(sample);

  assert.doesNotMatch(redacted, /AKIAIOSFODNN7EXAMPLE/);
  assert.doesNotMatch(redacted, /sk-proj-1234567890abcdefghij/);
  assert.doesNotMatch(redacted, /ghp_1234567890abcdefghij123456/);
  assert.doesNotMatch(redacted, /eyJhbGciOiJIUzI1NiJ9\.abc\.def/);
  assert.doesNotMatch(redacted, /dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U/);
  assert.doesNotMatch(redacted, /superSecretPass99/);
  assert.doesNotMatch(redacted, /whsec_test_1234567890abcdef1234567890/);
  assert.doesNotMatch(redacted, /npm_abcdefghijklmnopqrstuvwxyz123456/);
  assert.doesNotMatch(redacted, /my_super_secret_signing_key_2026/);
  assert.doesNotMatch(redacted, /MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQD1/);
  assert.doesNotMatch(redacted, /abcdef1234567890/);

  assert.ok(redacted.includes('const label = "Intent Bridge";'));
  assert.ok(redacted.includes("export function add(a: number, b: number): number {"));
  assert.ok(redacted.includes("  return a + b;"));
  assert.ok(redacted.includes("Bearer [REDACTED]"));
});

test("validateProjectRoot rejects sensitive/invalid roots and returns canonical realpath", (t) => {
  const tmpDir = makeTempDir(t, "ib-root-");
  const realProject = path.join(tmpDir, "project");
  fs.mkdirSync(realProject);

  const regularFile = path.join(tmpDir, "file.txt");
  fs.writeFileSync(regularFile, "hello");

  const homeSymlink = path.join(tmpDir, "home-link");
  fs.symlinkSync(os.homedir(), homeSymlink);

  const geminiConfigDir = path.join(os.homedir(), ".gemini", "config");
  const geminiSymlink = path.join(tmpDir, "gemini-link");
  if (fs.existsSync(geminiConfigDir)) {
    fs.symlinkSync(geminiConfigDir, geminiSymlink);
  }

  assert.throws(() => validateProjectRoot("/"), /root|sensitive|forbidden|disallowed/i);
  assert.throws(() => validateProjectRoot(os.homedir()), /home|sensitive|forbidden|disallowed/i);
  assert.throws(
    () => validateProjectRoot(geminiConfigDir),
    /gemini|config|sensitive|forbidden|disallowed|exist/i,
  );
  assert.throws(() => validateProjectRoot(path.join(tmpDir, "does-not-exist")), /exist|not found|directory/i);
  assert.throws(() => validateProjectRoot(regularFile), /directory/i);
  assert.throws(() => validateProjectRoot(homeSymlink), /home|sensitive|forbidden|disallowed/i);
  if (fs.existsSync(geminiConfigDir)) {
    assert.throws(() => validateProjectRoot(geminiSymlink), /gemini|config|sensitive|forbidden|disallowed/i);
  }

  const canonical = validateProjectRoot(realProject);
  assert.equal(canonical, fs.realpathSync(realProject));

  const projectSymlink = path.join(tmpDir, "project-link");
  fs.symlinkSync(realProject, projectSymlink);
  assert.equal(validateProjectRoot(projectSymlink), fs.realpathSync(realProject));
});

test("verifyChildPath prevents traversal and symlink escapes", (t) => {
  const tmpDir = makeTempDir(t, "ib-child-");
  const projectRoot = path.join(tmpDir, "repo");
  const outsideDir = path.join(tmpDir, "outside");
  fs.mkdirSync(path.join(projectRoot, "src"), { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const insideFile = path.join(projectRoot, "src", "index.ts");
  fs.writeFileSync(insideFile, "export const ok = true;\n");

  const outsideFile = path.join(outsideDir, "secret.txt");
  fs.writeFileSync(outsideFile, "nope");

  const escapeLink = path.join(projectRoot, "escape.txt");
  fs.symlinkSync(outsideFile, escapeLink);

  const escapeDirLink = path.join(projectRoot, "escape-dir");
  fs.symlinkSync(outsideDir, escapeDirLink);

  assert.deepEqual(verifyChildPath(projectRoot, "../../etc/passwd"), {
    safe: false,
    exists: false,
  });
  assert.deepEqual(verifyChildPath(projectRoot, "/etc/passwd"), {
    safe: false,
    exists: false,
  });
  assert.deepEqual(verifyChildPath(projectRoot, "escape.txt"), {
    safe: false,
    exists: false,
  });
  assert.deepEqual(verifyChildPath(projectRoot, "escape-dir/future.txt"), {
    safe: false,
    exists: false,
  });

  const existing = verifyChildPath(projectRoot, "src/index.ts");
  assert.equal(existing.safe, true);
  assert.equal(existing.exists, true);
  assert.equal(existing.resolved, fs.realpathSync(insideFile));

  const missing = verifyChildPath(projectRoot, "src/not-created-yet.ts");
  assert.equal(missing.safe, true);
  assert.equal(missing.exists, false);
  assert.equal(missing.resolved, path.resolve(fs.realpathSync(projectRoot), "src/not-created-yet.ts"));
});

test("validateProjectRoot rejects case-variant $HOME on case-insensitive filesystems", () => {
  if (process.platform !== "darwin" && process.platform !== "win32") {
    return;
  }
  const home = os.homedir();
  const upperHome = home.toUpperCase();
  if (upperHome !== home && fs.existsSync(upperHome)) {
    assert.throws(
      () => validateProjectRoot(upperHome),
      /home|sensitive|forbidden|disallowed/i,
    );
  }
  const geminiConfigUpper = path.join(home, ".GEMINI", "CONFIG");
  if (fs.existsSync(geminiConfigUpper)) {
    assert.throws(
      () => validateProjectRoot(geminiConfigUpper),
      /gemini|config|sensitive|forbidden|disallowed/i,
    );
  }
});
