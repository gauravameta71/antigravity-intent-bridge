# Intent Bridge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and install **Intent Bridge**, a native Antigravity side-pane MCP App (`aux_pane` + `global`) that continuously watches active project folders, silently decodes typos/rage prompts into senior-level engineering prompts with read-only file digging and hybrid EGM Goldfish review, and requires zero external API keys.

**Architecture:** A Node/TypeScript stdio MCP server (`intent-bridge_bridge`) maintains read-only Elephant watchers, secret redaction, personal phrase/typo glossaries, and eagerly persisted drafts under `${PLUGIN_DATA}`. A single-file React MCP App (`@modelcontextprotocol/ext-apps`) renders inside Antigravity's side pane, dispatches background translator (and optional second-pass stateless Goldfish) conversations via `app.sendMessage` (`_meta: {"com.google.antigravity/message": {"target": "new"}}`), polls for callback results, and hands off approved prompts to the active chat.

**Tech Stack:** Node.js `v26.15.1`, TypeScript, `@modelcontextprotocol/server@2.6.0`, `@modelcontextprotocol/ext-apps@2.2.0`, `zod@4.6.7`, React 19, Vite + `vite-plugin-singlefile@2.3.4`, `esbuild`, Node built-in test runner (`node --test`).

**Spec:** `/Volumes/SSD-EVM/ANTIGRAVITY WORK/Intent Bridge/docs/superpowers/specs/2026-12-25-intent-bridge-design.md`

## Global Constraints

- **Plugin identity:** `name: "intent-bridge"`, `displayName: "Intent Bridge"`, MCP server name: `intent-bridge_bridge` (namespaced `<plugin>_<server>`).
- **Source repo:** `/Volumes/SSD-EVM/ANTIGRAVITY WORK/Intent Bridge` (install target: `~/.gemini/config/plugins/intent-bridge/`, copied artifacts only—no symlinks because `/Volumes/SSD-EVM` is removable/exFAT).
- **`plugin.json` fields:** Only `name`, `displayName`, `version`, `description`, `logo`, `suggestedPrompts`, `author`, `homepage`, `repository`, `disabled`. No unknown top-level fields.
- **MCP App contract:** Single self-contained HTML under `10 MiB`, MIME `text/html;profile=mcp-app`, default CSP (`default-src 'none'`, zero external scripts/styles/fonts/fetches), `CallToolResult` stored on trajectory `< 1 MiB`, no `localStorage`/`IndexedDB`/cookies for persistent state, eager persistence to `${PLUGIN_DATA}` (no `ui/resource-teardown`).
- **Entrypoints:** `open_intent_bridge` declares `aux_pane` (`title: "Intent Bridge"`, `hideFloatingComposer: true`) and `global` (`title: "Intent Bridge"`).
- **Environment override:** Support `INTENT_BRIDGE_APP_HTML` env var in the server to read UI HTML directly during development.
- **Read-only guarantee:** Only read-only `git` subcommands via `execFile` (`rev-parse`, `status`, `diff`, `log`)—never shell interpolation, never mutating repo files except explicit user click **Save `.intent-bridge/context.md`**.
- **Hard secret denylist (server side):** `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `*.jks`, `id_rsa*`, `id_ed25519*`, `*secret*`, `*credential*`, `token.json`, `service-account*.json`, and `~/.gemini/config/config.json`.
- **Excludes & caps:** Skip `.git/`, `node_modules/`, `dist/`, `build/`, `out/`, `.next/`, `.turbo/`, `.dart_tool/`, `Pods/`, `DerivedData/`, `coverage/`, `__pycache__/`, `.venv/`, lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.lock`), media/binaries, files `> 256 KB`. Folder map cap: `200` paths. Diff cap: `16 KB`. `README.md` / `EGM.md` excerpt cap: `4 KB` each. Rolling change feed cap: `30` events. History cap: `50` entries per project. Candidate matched files: `15`. Concurrent watchers cap: `5` (LRU idle teardown `30 min`). Debounce: `1.5s`, git drift poll: `15s`, UI poll: `1.2s` → `2.5s` after `15s`, timeout UX: `90s`.
- **EGM integration:** Pass `target_filename="EGM.md"` in the copy-ready `/egm:egm-bootstrap` command (because `egm-bootstrap` has `disable-model-invocation: true`), scan `EGM.md` alongside `README.md`, and bundle concise Goldfish review rules locally.
- **Fallback policy (Task 1 gate):** If `target: "new"` fails or stalls on manual approval every turn, STOP immediately and report the exact host behavior to the user (offering Active-Chat Draft-First vs. optional API/local Fast Mode) instead of shipping a hanging loop.

## Review Focus

1. **Symlink escape in `projectRoot` or `referencedFiles`:** A `projectRoot` symlink resolving to `/`, `$HOME`, or `~/.gemini/config` must be rejected; a callback citing `../../etc/passwd` or a symlink pointing outside `projectRoot` must be marked `verified: false` (never read/opened). *(Pinned in Tasks 2 & 6.)*
2. **Paths with spaces, unicode, or quotes (including this repo's own path `/Volumes/SSD-EVM/ANTIGRAVITY WORK/Intent Bridge`):** `git` invocations must use `execFile` (no shell interpolation), and the `/egm:egm-bootstrap` copy command must escape embedded quotes cleanly. *(Pinned in Tasks 4 & 5.)*
3. **Corrupt or truncated JSON under `${PLUGIN_DATA}` after abrupt reload:** Because Antigravity sends no `ui/resource-teardown`, a truncated JSON file must be backed up as `<file>.corrupt-<timestamp>` and replaced with clean defaults without crashing server startup. *(Pinned in Task 3.)*
4. **Malformed/oversized translator callback payloads:** Missing fields, non-array lists, or huge strings in `save_translation_result` / `save_goldfish_audit` must be rejected by Zod validation with `isError: true` and clear message, enforcing safe length caps. *(Pinned in Tasks 6 & 7.)*
5. **Reopening the side panel mid-translation or right after completion:** `get_workspace_state` must return the latest `pending`/`translating`/`goldfish_pending`/`ready` draft for that `projectId` so reopening restores live progress or the review card instead of an empty screen. *(Pinned in Tasks 7 & 8.)*

---

## File Map

- `package.json`, `tsconfig.json`, `tsconfig.server.json`, `vite.config.ts`, `index.html` — build, test, and single-file UI config.
- `scripts/build-server.mjs` — bundles `src/server/index.ts` → `dist/server/index.js` via `esbuild` (ESM, Node target, zero runtime `node_modules` needed in installed bundle).
- `scripts/install-plugin.mjs` — builds server + UI and copies runtime files (`plugin.json`, `mcp_config.json`, `assets/logo.svg`, `skills/`, `dist/`) into `~/.gemini/config/plugins/intent-bridge/`.
- `plugin/plugin.json`, `plugin/mcp_config.json`, `plugin/skills/intent-bridge/SKILL.md`, `assets/logo.svg` — Antigravity plugin manifest and helper skill.
- `src/shared/types.ts` — canonical shared TypeScript interfaces and literal unions.
- `src/server/redaction.ts` — secret/excluded path predicates, safe `projectRoot` validator, token redactor.
- `src/server/storage.ts` — atomic JSON persistence, `projectId` hashing, seeded starter glossary, corruption recovery.
- `src/server/git.ts` — read-only `execFile("git", ...)` helpers and redacted/truncated diff reader.
- `src/server/elephant.ts` — stack detector, folder map, doc excerpts (`README.md`, `EGM.md`, rules, EGM docs, `.intent-bridge/context.md`), snapshot delta calculator, LRU `WatcherManager`.
- `src/server/matching.ts` — fuzzy token + trigram scoring for repo file paths and glossary phrase/typo entries.
- `src/server/prompts.ts` — Pass-1 senior-engineer translator prompt (read-only digging + anti-bloat + silent typo/rage decoding + optional inline Goldfish checklist), Pass-2 isolated Goldfish audit prompt, and Active-Chat fallback wrapper + EGM bootstrap command formatter.
- `src/server/drafts.ts` — draft lifecycle state machine, `callbackToken` verification, disk path verification, history writer.
- `src/server/archive.ts` — best-effort `ConversationService.UpdateConversation` client + `archiveStatus` probe.
- `src/server/transport.ts` — `TranslatorTransport` interface + `BackgroundConversationTransport` metadata helper.
- `src/server/server.ts`, `src/server/index.ts` — MCP server factory registering all tools + `ui://intent-bridge/app.html` resource, and stdio CLI entrypoint.
- `src/ui/main.tsx`, `src/ui/api.ts`, `src/ui/styles.css`, `src/ui/App.tsx`, `src/ui/components/{HeaderBar,TranslateTab,ContextTab,GlossaryTab,HistoryTab}.tsx` — React single-file side-pane UI.
- `test/{redaction,storage,elephant,matching,prompts,drafts,archive,server}.test.ts` — automated test suite run via `node --test`.

---

### Task 1: Project Scaffold & Pre-Implementation Host Validation Spike

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsconfig.server.json`, `vite.config.ts`, `index.html`
- Create: `scripts/build-server.mjs`, `scripts/install-plugin.mjs`
- Create: `plugin/plugin.json`, `plugin/mcp_config.json`, `assets/logo.svg`
- Create (throwaway spike, replaced cleanly in Tasks 7–8): `src/server/index.ts`, `src/ui/main.tsx`, `src/ui/App.tsx`

**Interfaces:**
- Produces: working npm scripts (`build:server`, `build:ui`, `build`, `test`, `typecheck`, `install-plugin`) and verified answers to Spec §5.7 Questions (1) and (2).

- [ ] **Step 1: Initialize git repo and install pinned dependencies**

Run:
```bash
cd "/Volumes/SSD-EVM/ANTIGRAVITY WORK/Intent Bridge" && git init && npm init -y
npm install @modelcontextprotocol/server@2.6.0 @modelcontextprotocol/ext-apps@2.2.0 zod@4.6.7 react@^19.0.0 react-dom@^19.0.0
npm install -D typescript @types/node @types/react @types/react-dom vite @vitejs/plugin-react vite-plugin-singlefile@2.3.4 esbuild tsx
```
Note: If `@modelcontextprotocol/ext-apps@2.2.0` reports peer warnings for `@modelcontextprotocol/core`/`@modelcontextprotocol/client`, confirm npm resolves them cleanly or install matching `^2.0.0` explicitly.

- [ ] **Step 2: Configure `package.json` scripts, TypeScript configs, Vite single-file config, and plugin manifests**

- `package.json`: `"type": "module"`, scripts:
  - `"build:server": "node scripts/build-server.mjs"`
  - `"build:ui": "vite build"`
  - `"build": "npm run build:server && npm run build:ui"`
  - `"typecheck": "tsc --noEmit && tsc -p tsconfig.server.json --noEmit"`
  - `"test": "node --import tsx --test test/*.test.ts"`
  - `"install-plugin": "npm run build && node scripts/install-plugin.mjs"`
- `vite.config.ts`: uses `@vitejs/plugin-react` and `viteSingleFile()`, outputs `dist/ui/index.html`.
- `scripts/build-server.mjs`: `esbuild.build({ entryPoints: ["src/server/index.ts"], bundle: true, platform: "node", format: "esm", target: "node22", outfile: "dist/server/index.js", banner: { js: "#!/usr/bin/env node\nimport { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } })` (banner keeps any CJS dependency working in ESM bundle).
- `scripts/install-plugin.mjs`: wipes and recreates `~/.gemini/config/plugins/intent-bridge/` cleanly (preserving nothing outside it), copies `plugin/plugin.json`, `plugin/mcp_config.json`, `assets/logo.svg`, `plugin/skills/` (if present), and `dist/`. Sets `chmod 0755` on `dist/server/index.js`.
- `plugin/plugin.json`: exact allowed fields only:
  - `name`: `"intent-bridge"`
  - `displayName`: `"Intent Bridge"`
  - `version`: `"0.1.0"`
  - `description`: `"Side-pane senior-engineer prompt translator that watches your project, decodes typos and rough prompts, and runs EGM Goldfish clarity checks with zero external API keys."`
  - `logo`: `"assets/logo.svg"`
  - `suggestedPrompts`: 3 concise prompts (`"Open Intent Bridge for this project"`, `"Translate my rough idea into a senior-level engineering prompt"`, `"Set up Intent Bridge context for this repo"`).
- `plugin/mcp_config.json`:
  ```json
  {
    "mcpServers": {
      "bridge": {
        "command": "node",
        "args": ["${PLUGIN_ROOT}/dist/server/index.js", "--data-dir=${PLUGIN_DATA}"]
      }
    }
  }
  ```
- `assets/logo.svg`: clean 128×128 geometric SVG with transparent background, high contrast on light/dark themes, ~10% empty margin.

- [ ] **Step 3: Write minimal throwaway spike (`open_intent_bridge`, `spike_record`, `spike_status`) and install plugin**

Spike UI renders:
- A button **"Run Spike: send `target: 'new'`"** calling `app.sendMessage({ role: "user", content: [{ type: "text", text: "Do not edit any files. Call intent-bridge_bridge tool spike_record with {token: '<t>', note: 'ok'} and stop." }], _meta: { "com.google.antigravity/message": { target: "new" } } })`.
- Live readout of `hasLsAddress` and `hasCsrfToken` booleans (never prints token value!) and callback arrival timestamp.

Run: `npm run install-plugin`
Expected: `~/.gemini/config/plugins/intent-bridge/{plugin.json,mcp_config.json,assets/logo.svg,dist/server/index.js,dist/ui/index.html}` exist; `ls -lh` shows `index.html` well under 10 MiB.

- [ ] **Step 4: Execute live Spike verification in Antigravity and record results (STOP-GATE)**

Ask the user to open **Intent Bridge** from the side pane `+` menu and click **Run Spike** (and refresh/restart Antigravity only if the newly created plugin isn't yet cached in the UI). Verify:
1. Does the `target: "new"` conversation receive and execute `spike_record` automatically with no manual permission stall?
2. Are `ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN` present inside the MCP server process (`true`/`false` only)?
3. Does `aux_pane` hide the floating composer when `hideFloatingComposer: true` is set?

**STOP-GATE:** If (1) fails or stalls on manual approval every turn, STOP here and present the exact behavior to the user with the two spec fallback choices: (a) Active-Chat Draft-First transport, or (b) optional direct-API / local-model Fast Mode. Do not proceed to Task 2 until resolved.

- [ ] **Step 5: Commit scaffold + spike notes**

```bash
git add -A && git commit -m "chore: scaffold intent-bridge plugin and verify host spike"
```

---

### Task 2: Shared Types, Secret Redaction & Path Safety

**Files:**
- Create: `src/shared/types.ts`
- Create: `src/server/redaction.ts`
- Test: `test/redaction.test.ts`

**Interfaces:**
- Produces in `src/shared/types.ts`: `TranslationDepth`, `GoldfishMode`, `DraftStatus`, `GoldfishLens`, `GoldfishSeverity`, `ScopeLabel`, `ConfidenceLevel`, `GlossaryKind`, `GlossaryScope`, `ArchiveStatus`, `ChangeEvent`, `ReferencedFile`, `GoldfishFinding`, `ClarifyingQuestion`, `SuggestedGlossaryEntry`, `TranslationResult`, `DraftRecord`, `GlossaryEntry`, `Preferences`, `ElephantBrief`, `ProjectDelta`, `ProjectRecord`, `WorkspaceState`, `HistorySummary`, `TranslatorTransport`.
- Produces in `src/server/redaction.ts`:
  - `isExcludedPath(relPath: string): boolean`
  - `isSecretPath(relPath: string): boolean`
  - `redactText(text: string): string`
  - `validateProjectRoot(rawPath: string): string` (returns canonical `realpath`, throws descriptive `Error` on non-dir, `/`, `$HOME`, `~/.gemini/config`, or symlink resolving there)
  - `verifyChildPath(projectRoot: string, relPath: string): { safe: boolean; exists: boolean; resolved?: string }`

- [ ] **Step 1: Write failing tests in `test/redaction.test.ts`**

Assertions:
- `isSecretPath`: returns `true` for `.env`, `.env.local`, `apps/api/.env.production`, `certs/server.pem`, `keys/priv.key`, `id_ed25519`, `id_rsa.pub`, `config/client_secret.json`, `auth/credentials.json`, `token.json`, `service-account-prod.json`, `/Users/x/.gemini/config/config.json`; returns `false` for `src/auth/login.ts`, `src/utils/tokenizer.ts`, `README.md`, `EGM.md`.
- `isExcludedPath`: returns `true` for `node_modules/a.js`, `.git/HEAD`, `dist/index.js`, `package-lock.json`, `pnpm-lock.yaml`, `assets/photo.png`, `video.mp4`, and any secret path; returns `false` for `src/server/index.ts`, `docs/designs/SITEMAP.md`.
- `redactText`: masks `AKIAIOSFODNN7EXAMPLE`, `sk-proj-1234567890abcdefghij`, `ghp_1234567890abcdefghij123456`, `Bearer eyJhbGciOiJIUzI1NiJ9.abc.def`, and `PRIVATE KEY` PEM blocks while preserving normal TypeScript code untouched.
- `validateProjectRoot`: rejects `/`, `os.homedir()`, `path.join(os.homedir(), ".gemini/config")`, a nonexistent path, a regular file path, and a symlink inside `tmpDir` pointing to `os.homedir()` *(Review Focus #1)*. Accepts a real temp directory and returns its `fs.realpathSync` value.
- `verifyChildPath`: returns `{ safe: false, exists: false }` for `../../etc/passwd`, absolute `/etc/passwd`, and a symlink inside `projectRoot` targeting a file outside `projectRoot` *(Review Focus #1)*; returns `{ safe: true, exists: true }` for a real file inside `projectRoot` and `{ safe: true, exists: false }` for a non-existent relative path inside `projectRoot`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL (`Cannot find module '../src/server/redaction.ts'`).

- [ ] **Step 3: Implement `src/shared/types.ts` and `src/server/redaction.ts`**

Exact values from Global Constraints:
- `TranslationDepth = "match_scope" | "quick_fix" | "senior_spec" | "architecture"`
- `GoldfishMode = "auto" | "deep" | "off"`
- `DraftStatus = "pending" | "translating" | "goldfish_pending" | "ready" | "cancelled" | "failed"`
- `DEFAULT_PREFERENCES`: `{ autoArchiveTranslator: true, defaultDepth: "match_scope", defaultGoldfishMode: "auto", timeoutSeconds: 90 }`.
- `verifyChildPath` resolves `path.resolve(projectRoot, relPath)`, rejects `..` escapes, and if the target exists calls `fs.realpathSync` and verifies it stays within `fs.realpathSync(projectRoot) + path.sep` (or exact root).

- [ ] **Step 4: Run tests to verify pass**

Run: `node --import tsx --test test/redaction.test.ts`
Expected: PASS (all assertions green).

- [ ] **Step 5: Commit**

```bash
git add src/shared/types.ts src/server/redaction.ts test/redaction.test.ts
git commit -m "feat: add shared types, secret redaction, and path safety checks"
```

---

### Task 3: Atomic Persistent Storage & Seeded Glossary

**Files:**
- Create: `src/server/storage.ts`
- Test: `test/storage.test.ts`

**Interfaces:**
- Consumes: types from `src/shared/types.ts`.
- Produces:
  - `computeProjectId(canonicalRoot: string): string` (`sha256(canonicalRoot).slice(0, 12)`)
  - `STARTER_GLOSSARY: Omit<GlossaryEntry, "id" | "createdAt" | "updatedAt">[]` (8 concise universal phrase/typo items including `"exceptionally powerful system"` → `"enterprise-grade security architecture with RBAC, audit logging, input validation, and least-privilege defaults"` and `"built insight panel"` → `"built-in side panel"`)
  - `class Store`:
    - `constructor(dataDir: string)`
    - `getState(): AppState` / `setLastProjectId(projectId: string | null): void` / `getPreferences(): Preferences` / `savePreferences(patch: Partial<Preferences>): Preferences`
    - `listProjects(): ProjectRecord[]` / `getProject(projectId: string): ProjectRecord | null` / `saveProject(record: ProjectRecord): void`
    - `listGlossary(projectId?: string): GlossaryEntry[]` / `upsertGlossaryEntry(entry: UpsertGlossaryInput): GlossaryEntry` / `deleteGlossaryEntry(id: string): boolean`
    - `getDraft(draftId: string): DraftRecord | null` / `saveDraft(draft: DraftRecord): void` / `listDraftsForProject(projectId: string, limit?: number): DraftRecord[]` / `getLatestDraft(projectId: string): DraftRecord | null`

- [ ] **Step 1: Write failing tests in `test/storage.test.ts`**

Assertions:
- `computeProjectId` is deterministic, 12 lowercase hex chars, and differs for distinct roots.
- Fresh `Store(tmpDir)` seeds `STARTER_GLOSSARY` (8 entries) once and preserves user deletions on reload (does not re-seed after user deletes an entry, tracked by `glossarySeeded: true` in `state.json`).
- `saveProject` / `getProject`, `upsertGlossaryEntry` (global & project-scoped, updates existing when `id` matches), `deleteGlossaryEntry`, `saveDraft` / `getLatestDraft` persist across a brand-new `new Store(tmpDir)` instance.
- History/draft retention trims older records past `50` per project (`listDraftsForProject`).
- **Corrupt JSON recovery *(Review Focus #3)*:** write `"{broken"` into `state.json` and `glossary.json`; instantiating `new Store(tmpDir)` does not throw, backs up each corrupt file as `*.corrupt-<timestamp>`, and returns safe defaults.
- Atomic writes leave no stray `*.tmp` files behind.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test test/storage.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/server/storage.ts`**

Write via temp file (`<target>.<pid>.<rand>.tmp`) + `fs.renameSync`. Ensure directories (`projects/`, `drafts/`) are created lazily with `mkdirSync(..., { recursive: true })`.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --import tsx --test test/storage.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/storage.ts test/storage.test.ts
git commit -m "feat: add atomic plugin storage with seeded glossary and corruption recovery"
```

---

### Task 4: Read-Only Git Reader & Elephant Context Engine

**Files:**
- Create: `src/server/git.ts`
- Create: `src/server/elephant.ts`
- Test: `test/elephant.test.ts`

**Interfaces:**
- Consumes: `isExcludedPath`, `isSecretPath`, `redactText` from `src/server/redaction.ts`; `Store`, `computeProjectId` from `src/server/storage.ts`; types from `src/shared/types.ts`.
- Produces in `src/server/git.ts`:
  - `readGitSnapshot(projectRoot: string): Promise<GitSnapshot>` (`isGitRepo`, `branch`, `head`, `dirtyFiles`, `recentCommits`, `diffExcerpt` capped at `16 * 1024` bytes, redacted, secret paths excluded via git pathspec `:!<pattern>` AND post-filtered per diff hunk)
- Produces in `src/server/elephant.ts`:
  - `scanElephantBrief(projectRoot: string, userProductNote?: string): ElephantBrief`
  - `buildFileFingerprintMap(projectRoot: string): Record<string, FileFingerprint>` (mtimeMs + size)
  - `computeDelta(prev: PromptSnapshot | null, curr: PromptSnapshot, git: GitSnapshot): ProjectDelta`
  - `class WatcherManager`:
    - `constructor(store: Store, opts?: { maxWatchers?: number; idleMs?: number; debounceMs?: number; driftPollMs?: number })`
    - `ensureWatching(projectId: string, canonicalRoot: string): Promise<ProjectRecord>`
    - `refreshNow(projectId: string): Promise<ProjectRecord>`
    - `recordPromptSnapshot(projectId: string): Promise<{ delta: ProjectDelta; git: GitSnapshot; brief: ElephantBrief }>`
    - `dispose(): void`

- [ ] **Step 1: Write failing tests in `test/elephant.test.ts`**

Assertions:
- Real temporary git repo **whose path contains spaces** (e.g. `path.join(tmpRoot, "my test repo")`) *(Review Focus #2)*:
  - Detects stack (`Node.js / TypeScript` from `package.json`), extracts `README.md`, `EGM.md`, `docs/designs/SITEMAP.md`, `AGENTS.md`, and `.intent-bridge/context.md` (each doc capped at `4 KB`).
  - Excludes `node_modules/`, `.git/`, `dist/`, `.env`, `secret.key`, and files `> 256 KB` from `folderMap` (capped at `200` paths).
  - Modifies `src/auth.ts` and `.env` (containing `OPENAI_API_KEY=sk-1234567890abcdef1234567890`); `readGitSnapshot` includes `src/auth.ts` diff and **never** includes `.env` diff or the secret string; hard-redacts any `sk-...` token accidentally placed in `src/auth.ts`.
  - Truncates diffs larger than `16 KB` (`16384` bytes) cleanly with a truncation marker.
  - `computeDelta` between `snapshotA` and `snapshotB` accurately lists `modifiedFiles`, `addedFiles`, `deletedFiles`, and `newCommits`.
- Non-git temp folder: `readGitSnapshot` returns `{ isGitRepo: false, branch: null, head: null, dirtyFiles: [], recentCommits: [], diffExcerpt: "" }` without throwing; `scanElephantBrief` still builds the folder map and stack.
- `WatcherManager`: rolling change feed caps at `30` events; LRU evicts the oldest watcher when `maxWatchers` (`5`) is exceeded (`activeWatcherCount === 5`); `dispose()` closes all handles cleanly.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test test/elephant.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/server/git.ts` and `src/server/elephant.ts`**

Use `execFile("git", args, { cwd: projectRoot, maxBuffer: 2 * 1024 * 1024 })` (zero shell interpolation!). Filter diff output by splitting on `diff --git ` headers and dropping any hunk whose `a/` or `b/` path matches `isSecretPath` or `isExcludedPath`, then `redactText`, then truncate to `16 * 1024` bytes. Handle macOS `fs.watch(..., { recursive: true })` errors gracefully by falling back to the `15s` drift poll.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --import tsx --test test/elephant.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/git.ts src/server/elephant.ts test/elephant.test.ts
git commit -m "feat: add read-only git reader and multi-project Elephant watcher"
```

---

### Task 5: Fuzzy File/Glossary Matcher & Prompt Builder

**Files:**
- Create: `src/server/matching.ts`
- Create: `src/server/prompts.ts`
- Test: `test/matching.test.ts`
- Test: `test/prompts.test.ts`

**Interfaces:**
- Consumes: types from `src/shared/types.ts`.
- Produces in `src/server/matching.ts`:
  - `matchCandidateFiles(rawText: string, filePaths: string[], limit?: number): string[]` (default `limit = 15`)
  - `matchGlossaryEntries(rawText: string, entries: GlossaryEntry[]): GlossaryEntry[]`
- Produces in `src/server/prompts.ts`:
  - `buildTranslatorPrompt(input: TranslatorPromptInput): string`
  - `buildGoldfishAuditPrompt(input: GoldfishAuditPromptInput): string`
  - `buildActiveChatFallbackPrompt(rawText: string, brief: ElephantBrief, delta: ProjectDelta, matchedFiles: string[]): string`
  - `formatEgmBootstrapCommand(canonicalRoot: string): string`

- [ ] **Step 1: Write failing tests in `test/matching.test.ts` and `test/prompts.test.ts`**

`matching.test.ts` assertions:
- Heavily misspelled input `"wtf this authh logn thing is brokn again"` ranks `src/auth/login.ts` above unrelated `src/billing/invoice.ts`.
- Respects `limit` (default `15`).
- `matchGlossaryEntries` matches exact phrases case-insensitively AND fuzzy typos (`"excepcionally powerfull system"` matches `"exceptionally powerful system"`; `"built insight panel"` matches `"built insight panel"`).

`prompts.test.ts` assertions:
- `buildTranslatorPrompt` includes:
  - exact `projectRoot` absolute path (even with spaces), `draftId`, `callbackToken`, and tool name `save_translation_result`.
  - explicit **read-only file digging** permission + explicit prohibition on edits, mutating shell commands, and secret files (`.env*`, `*.pem`, `*.key`, `*secret*`, `*credential*`, `~/.gemini/config/config.json`).
  - silent typo/rage decoding instruction and anti-bloat / proportional-scope instruction.
  - matched glossary hints and delta summary.
  - inline Goldfish checklist when `goldfishMode === "auto"`, omitted when `goldfishMode === "off"` or `"deep"` (since `deep` runs Pass 2 separately).
- `buildGoldfishAuditPrompt` includes `draftId`, `callbackToken`, tool name `save_goldfish_audit`, `seniorPrompt`, and verified `referencedFiles`, and **MUST NOT** contain `rawText`, `correctedInput`, or glossary entries (enforces true stateless Goldfish isolation!).
- `formatEgmBootstrapCommand('/Volumes/SSD-EVM/ANTIGRAVITY WORK/My "App"')` properly escapes embedded quotes and includes `target_filename="EGM.md"` *(Review Focus #2)*.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --import tsx --test test/matching.test.ts test/prompts.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/server/matching.ts` and `src/server/prompts.ts`**

- `matching.ts`: combine normalized token overlap, prefix matching, and character trigram Dice similarity so typos like `logn`/`authh`/`excepcionally` still score cleanly.
- `prompts.ts`: concise, authoritative senior-engineer instructions; bundle the core EGM `comprehension`, `design_critic`, and `implementation_readiness` checks locally so Intent Bridge works even if `egm` is disabled later. Include exact JSON schema example matching `save_translation_result` / `save_goldfish_audit`.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --import tsx --test test/matching.test.ts test/prompts.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/matching.ts src/server/prompts.ts test/matching.test.ts test/prompts.test.ts
git commit -m "feat: add fuzzy file/glossary matching and EGM-informed prompt builders"
```

---

### Task 6: Draft Lifecycle, Optional LS Archiver & Transport Abstraction

**Files:**
- Create: `src/server/drafts.ts`
- Create: `src/server/archive.ts`
- Create: `src/server/transport.ts`
- Test: `test/drafts.test.ts`
- Test: `test/archive.test.ts`

**Interfaces:**
- Consumes: `Store`, `verifyChildPath`, `buildTranslatorPrompt`, `buildGoldfishAuditPrompt`, `matchCandidateFiles`, `matchGlossaryEntries`, `types`.
- Produces in `src/server/drafts.ts`:
  - `class DraftManager`:
    - `prepareTranslation(input: PrepareTranslationInput): Promise<{ draft: DraftRecord; translatorPrompt: string; crossWorkspaceNote?: string }>`
    - `prepareGoldfishAudit(draftId: string): { draft: DraftRecord; auditPrompt: string }`
    - `attachConversation(draftId: string, conversationId: string, pass: "translate" | "goldfish"): DraftRecord`
    - `saveTranslationResult(payload: SaveTranslationPayload): Promise<{ draft: DraftRecord; needsDeepGoldfish: boolean; archived: boolean }>`
    - `saveGoldfishAudit(payload: SaveGoldfishPayload): Promise<{ draft: DraftRecord; archived: boolean }>`
    - `cancelDraft(draftId: string): DraftRecord`
    - `updateDraftText(draftId: string, seniorPrompt: string): DraftRecord`
    - `getStatus(draftId: string): DraftRecord | null`
- Produces in `src/server/archive.ts`:
  - `class ConversationArchiver`:
    - `getStatus(): ArchiveStatus` (`"active" | "unavailable"`)
    - `archiveTranslatorConversation(conversationId: string, shortSummary: string, enabled: boolean): Promise<boolean>`
- Produces in `src/server/transport.ts`:
  - `TranslatorTransport` helper exporting `buildBackgroundMessageMeta()` (`{ "com.google.antigravity/message": { target: "new" } }`) and `parseConversationId(meta: unknown): string | null`.

- [ ] **Step 1: Write failing tests in `test/drafts.test.ts` and `test/archive.test.ts`**

`drafts.test.ts` assertions:
- `auto` mode transitions `pending → translating → ready`, verifies each `referencedFiles[].path` on disk (`verified: true` for real file, `verified: false` for hallucinated path or `../../etc/passwd` symlink escape *(Review Focus #1)*).
- `deep` mode transitions `pending → translating → goldfish_pending → ready`, rotates a fresh `goldfishCallbackToken` for Pass 2, sets `goldfishModeUsed: "deep_verified"`, and rejects Pass 2 callback using Pass 1's token.
- Wrong `callbackToken` is rejected with descriptive error and does NOT overwrite the draft.
- `cancelled` draft ignores any subsequent `saveTranslationResult` / `saveGoldfishAudit` callback (returns error, status stays `"cancelled"`).
- Oversized `seniorPrompt` (> 32 KB) or malformed callback payload fails Zod validation cleanly *(Review Focus #4)*.
- `updateDraftText` updates `seniorPrompt` and persists across reload without altering `rawText` or `correctedInput`.

`archive.test.ts` assertions:
- Returns `archiveStatus: "unavailable"` when `ANTIGRAVITY_LS_ADDRESS` or `ANTIGRAVITY_CSRF_TOKEN` is missing and returns `false` without throwing.
- When both env vars are set and injected `fetch` returns HTTP 200, posts to `http://<addr>/product.v1.ConversationService/UpdateConversation` with headers `Content-Type: application/json`, `Connect-Protocol-Version: 1`, `x-antigravity-csrf-token`, and body `{ conversationId, annotations: { title: "[IB] ...", tags: ["intent-bridge-translator"], archived: true } }`.
- When `enabled` is `false`, sets title + tags without archiving (`archived` omitted or `false`).
- When `fetch` rejects or returns 500, swallows error and returns `false`.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --import tsx --test test/drafts.test.ts test/archive.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/server/drafts.ts`, `src/server/archive.ts`, `src/server/transport.ts`**

Use `crypto.randomUUID()` for `draftId` and `crypto.randomBytes(16).toString("hex")` for `callbackToken` / `goldfishCallbackToken`. Use `crypto.timingSafeEqual` for token comparisons. Strip `callbackToken` and `goldfishCallbackToken` from any object returned to the UI (`redactDraftForUi`).

- [ ] **Step 4: Run tests to verify pass**

Run: `node --import tsx --test test/drafts.test.ts test/archive.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/drafts.ts src/server/archive.ts src/server/transport.ts test/drafts.test.ts test/archive.test.ts
git commit -m "feat: add draft lifecycle state machine, path verification, and LS archiver"
```

---

### Task 7: MCP Server Wiring, Skill & End-to-End Server Tests

**Files:**
- Modify: `src/server/server.ts` (new factory), `src/server/index.ts` (replace spike)
- Create: `plugin/skills/intent-bridge/SKILL.md`
- Test: `test/server.test.ts`

**Interfaces:**
- Consumes: Tasks 2–6 modules.
- Produces:
  - `createIntentBridgeServer(opts: { dataDir: string; appHtmlPath?: string }): { server: McpServer; dispose: () => void }`
  - Registers all 17 tools from Spec §5.5:
    - `open_intent_bridge` (model + app; `_meta.ui.resourceUri = "ui://intent-bridge/app.html"`, `_meta["com.google.antigravity/ui"].entrypoints = [{ type: "aux_pane", title: "Intent Bridge", hideFloatingComposer: true }, { type: "global", title: "Intent Bridge" }]`)
    - `save_translation_result` (model only: `visibility: ["model"]`)
    - `save_goldfish_audit` (model only: `visibility: ["model"]`)
    - App-only tools (`visibility: ["app"]`): `get_workspace_state`, `select_project`, `save_product_context`, `refresh_project_scan`, `prepare_translation`, `prepare_goldfish_audit`, `attach_draft_conversation`, `get_translation_status`, `cancel_translation`, `update_draft_text`, `list_glossary`, `upsert_glossary_entry`, `delete_glossary_entry`, `save_preferences`.
  - Note on `open_intent_bridge`: returns compact summary (`< 64 KB`), accepts optional `{ projectRoot?: string; initialPrompt?: string }` (all optional because entrypoint launches call with `{}`!).
  - Resource `ui://intent-bridge/app.html`: MIME `RESOURCE_MIME_TYPE` (`text/html;profile=mcp-app`), `_meta: { ui: { prefersBorder: false } }`, reads `process.env.INTENT_BRIDGE_APP_HTML || appHtmlPath`.

- [ ] **Step 1: Write failing integration tests in `test/server.test.ts`**

Using `@modelcontextprotocol/client` (or in-memory transport pair from `@modelcontextprotocol/core` / direct handler invocation — verify exact export in installed `node_modules` first):
- `open_intent_bridge({})` succeeds with empty input and returns `< 64 KB` payload.
- `open_intent_bridge` metadata contains `aux_pane` with `hideFloatingComposer: true` and `global`.
- `save_translation_result` and `save_goldfish_audit` have `visibility: ["model"]`; all panel tools have `visibility: ["app"]`.
- End-to-end flow: `select_project` → `prepare_translation` (`depth: "match_scope"`, `goldfishMode: "deep"`) → `save_translation_result` → `prepare_goldfish_audit` → `save_goldfish_audit` → `get_translation_status` verifies `status === "ready"`, `goldfishModeUsed === "deep_verified"`, and zero leaked `callbackToken` in UI response!
- Re-opening `get_workspace_state({ projectId })` mid-translation returns `latestDraft` with `status: "translating"` *(Review Focus #5)*.
- Calling `save_translation_result` with missing `seniorPrompt` returns `isError: true` *(Review Focus #4)*.
- `save_product_context({ projectId, productNote, writeToRepo: true })` writes `<tempRepo>/.intent-bridge/context.md` and does NOT touch any other file in the repo.
- `readResource("ui://intent-bridge/app.html")` returns `mimeType: "text/html;profile=mcp-app"` and respects `INTENT_BRIDGE_APP_HTML`.

- [ ] **Step 2: Run test to verify failure**

Run: `node --import tsx --test test/server.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/server/server.ts`, `src/server/index.ts`, and `plugin/skills/intent-bridge/SKILL.md`**

- `src/server/index.ts`: parses `--data-dir=<path>` (default `~/.gemini/config/plugins/intent-bridge-data`), connects `StdioServerTransport`, logs diagnostic warnings strictly to `stderr` (never `stdout`!), calls `dispose()` on `SIGINT` / `SIGTERM`.
- `plugin/skills/intent-bridge/SKILL.md`: tiny skill instructing Antigravity to call `open_intent_bridge` (passing the active workspace root when known) whenever the user asks to open Intent Bridge or set up a project folder for it.

- [ ] **Step 4: Run tests to verify pass**

Run: `npm test`
Expected: PASS (all server + unit tests green).

- [ ] **Step 5: Commit**

```bash
git add src/server/server.ts src/server/index.ts plugin/skills/intent-bridge/SKILL.md test/server.test.ts
git commit -m "feat: wire Intent Bridge MCP server tools, resource, and helper skill"
```

---

### Task 8: Single-File React MCP App Side-Pane UI, Full Build & Live Verification

**Files:**
- Create: `src/ui/api.ts`, `src/ui/styles.css`
- Modify: `src/ui/main.tsx`, `src/ui/App.tsx`
- Create: `src/ui/components/HeaderBar.tsx`
- Create: `src/ui/components/TranslateTab.tsx`
- Create: `src/ui/components/ContextTab.tsx`
- Create: `src/ui/components/GlossaryTab.tsx`
- Create: `src/ui/components/HistoryTab.tsx`

**Interfaces:**
- Consumes: `@modelcontextprotocol/ext-apps/react` (`useApp`, `useHostStyles`), `@modelcontextprotocol/ext-apps` (`applyDocumentTheme`, `applyHostStyleVariables`), `src/shared/types.ts`, and MCP tools from Task 7.
- Produces: single self-contained `dist/ui/index.html` (`< 10 MiB`, zero external URLs) installed into `~/.gemini/config/plugins/intent-bridge/`.

- [ ] **Step 1: Build `src/ui/api.ts` and `src/ui/styles.css`**

- `api.ts`: typed helpers wrapping `app.callServerTool` (checking `result.isError` and throwing clean errors), `sendBackgroundPrompt(app, text)` (uses `role: "user"` + `buildBackgroundMessageMeta()`, extracts returned `conversationId`), `sendToActiveChat(app, seniorPrompt, referencedFiles, includeFiles)`, `attachContextPill(app, draft, changeSummary)` (labels via `_meta["com.google.antigravity/ui"]`), `openFileInSidePane(app, absPath)` (`app.request({ method: "com.google.antigravity/toggle-aux-pane", params: { tabType: "fileView", uri: pathToFileUri } })`, catching `-32601` / `isError` gracefully).
- `styles.css`: compact, calm side-pane design built entirely on MCP host CSS tokens (`--color-background-*`, `--color-text-*`, `--color-border-*`, `--color-ring-*`, `--font-sans`) with clean light/dark fallback variables so switching host theme updates immediately.

- [ ] **Step 2: Build `App.tsx` and the 5 focused components**

- `App.tsx`: initializes `useApp` + `useHostStyles`, registers `ontoolinput`/`ontoolresult`/`onhostcontextchanged` before connect (handled cleanly inside `useApp` `onAppCreated` or manual `App`), gates **Send to Chat** / **Attach Pill** / **Deep Goldfish** on `app.getHostCapabilities()?.message` and `updateModelContext`, calls `get_workspace_state` on load to restore any pending/ready draft *(Review Focus #5)*, manages debounced `1.2s → 2.5s` polling loop (cleans up on unmount).
- `HeaderBar.tsx`: project switcher pill (recent projects + manual folder path input), live watcher pulse badge (`Watching · N changed` / `No git`), 4 tabs (`Translate`, `Context`, `Glossary`, `History`).
- `TranslateTab.tsx`:
  - Empty state: 2-line product summary + *"Since last prompt: N changed"* collapsible chip + 3 quick starters (`Fix a bug`, `Make it stand out`, `Harden architecture`).
  - Pending state: calm progress card with live elapsed timer, stage label (`Reading project files & decoding intent…` / `Running Deep Goldfish Audit…`), `Cancel`, and after `timeoutSeconds` (`90s`) shows `Retry`, `Copy Translator Prompt`, and `Send Raw + Context to Active Chat`.
  - Ready state (Review Card): `scopeLabel` + `confidence` + Goldfish status badge + collapsed `"Read as…"` disclosure (`correctedInput`, zero red underlines), **What I understood**, clickable verified file pills + `changeSummary`, editable auto-sized `seniorPrompt` textarea (debounced `update_draft_text`), `"Include referenced file list"` checkbox (default checked), **Goldfish Check** section with severity pills + clickable clarifying option chips + **Deep Goldfish Audit** button (when Pass 2 hasn't run), one-click **Suggested mappings** save row, and action bar (`Send to Chat` · `Attach Pill` · `Copy` · `Re-translate`).
  - Pinned bottom composer: multi-line textarea (`Enter` translates, `Shift+Enter` newline), `Depth` selector, `Goldfish` selector (`Auto` / `Deep` / `Off`).
- `ContextTab.tsx`: stack, branch/HEAD, recent change feed, `archiveStatus` badge (`Auto-archive active` / `Manual cleanup — [IB] titles`), editable product brief, **Refresh Scan**, **Save `.intent-bridge/context.md`**, and **EGM Bootstrap (`EGM.md`)** card showing the escaped copy-ready `/egm:egm-bootstrap path="..." target_filename="EGM.md"` command.
- `GlossaryTab.tsx`: searchable Global + Project lists for `phrase` and `typo` mappings with add/edit/delete.
- `HistoryTab.tsx`: searchable past translations for the active project with restore-to-review and copy actions.

- [ ] **Step 3: Build, typecheck, test, and install plugin**

Run:
```bash
npm run typecheck && npm test && npm run install-plugin
ls -lh ~/.gemini/config/plugins/intent-bridge/dist/ui/index.html ~/.gemini/config/plugins/intent-bridge/dist/server/index.js
```
Expected: `typecheck` clean, all unit/integration tests pass, `dist/ui/index.html` present and `< 10 MiB`, zero external `<script src="http` or `<link href="http` tags in `dist/ui/index.html`.

- [ ] **Step 4: Live end-to-end verification in Antigravity**

Verify manually in Antigravity (ask user to confirm UI checks):
1. Open **Intent Bridge** in `aux_pane` and in `global` sidebar (confirm chat-send buttons hide cleanly in `global`).
2. Bind a test project folder, edit a real file, submit a heavily misspelled rage prompt (e.g., `"wtf this authh thing is brokn again make it exceptionally powerfull"`).
3. Confirm: live change detected, typos decoded silently, calm `understoodSummary`, verified real file pill opens in `fileView`, proportional `seniorPrompt`, Goldfish notes + **Deep Goldfish Audit** Pass 2, **Save mapping**, **Send to Chat**, **Attach Pill**, light/dark theme toggle, and reopening panel restores draft state.
4. Check `plugin.json` inventory link (`[Intent Bridge](customization://intent-bridge)`) and `archiveStatus`.

- [ ] **Step 5: Final commit**

```bash
git add -A && git commit -m "feat: implement Intent Bridge side-pane MCP App UI and complete v1"
```

---

## Self-Review Check

- **Spec coverage:** Every requirement in Spec §§1–5.8 maps cleanly to Tasks 1–8 (multi-project LRU watchers, secret denylist + read-only digging, silent typo/rage decoding, hybrid EGM Goldfish Pass 1 + stateless Pass 2, `EGM.md` bootstrap copy helper, exact `Send`/`Attach` payloads, `archiveStatus`, `INTENT_BRIDGE_APP_HTML`, `hideFloatingComposer: true`, `global` capability gating, `90s` timeout fallback, Task 1 spike stop-gate).
- **Type & signature consistency:** `projectId`, `draftId`, `callbackToken`, `goldfishCallbackToken`, `archiveStatus`, `GoldfishMode` (`"auto" | "deep" | "off"`), `TranslationDepth` (`"match_scope" | "quick_fix" | "senior_spec" | "architecture"`), and all 17 tool names match across Tasks 2–8 and the spec.
- **Proportion:** Concise task specs, zero unnecessary code transcripts, clear TDD steps and exact verification commands.
