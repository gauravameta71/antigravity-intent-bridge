# Intent Bridge — Design Document

**Date:** 2026-12-25  
**Status:** Approved by user  
**Plugin / MCP Identity:** `intent-bridge` (display name: **Intent Bridge**, MCP server: `intent-bridge_bridge`)  
**Source Repo:** `/Volumes/SSD-EVM/ANTIGRAVITY WORK/Intent Bridge`  
**Installed Plugin Target:** `~/.gemini/config/plugins/intent-bridge/`

---

## 1. Intent & Why

When building products and software inside Antigravity, the user often knows the outcome they want—or feels frustrated when the agent misses the mark—but does not have the exact senior-level engineering vocabulary ready in the moment. They frequently type quickly with spelling errors, doubled or substituted words (e.g., `"built insight panel"` for `"built-in side panel"`, `"bug product"` for `"big product"`), informal phrasing (e.g., `"I want an exceptionally powerful system"` for `"enterprise-grade security architecture"`), or frustrated "rage prompts."

Because the main coding agent receives those raw words literally, it guesses poorly and produces generic output that fails to make the product stand out.

**Intent Bridge** is a native Antigravity side-pane companion (`aux_pane` MCP App, with an optional `global` sidebar view) that acts like a calm senior engineer sitting between the user and the coding agent:

1. It continuously watches the active project folder (Elephant context: product purpose, architecture, docs, and what changed since the last prompt) at zero token cost.
2. It accepts raw, rough, misspelled, or frustrated prompts directly in the side pane.
3. It decodes the real intent, silently fixes spelling and word errors, maps everyday phrases to concrete engineering specifications, runs a fresh-eyes Goldfish clarity check (inspired by the installed Elephant-Goldfish Model `egm` plugin), and drafts a sharp, senior-level prompt grounded in the actual codebase.
4. It holds that draft for quick review before handing it off to the active Antigravity chat—never leaving the screen and never requiring an external API key.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Native side pane (`aux_pane`)** inside Antigravity using the MCP Apps spec (`@modelcontextprotocol/ext-apps`), with `"hideFloatingComposer": true` so its bottom input bar is never covered. Also expose a `global` sidebar entrypoint for reviewing project context, glossary entries, and translation history (gating out conversation-only buttons when `message` / `updateModelContext` capabilities are absent).
- **Zero external API keys in v1:** Translation runs through Antigravity itself via a background conversation (`app.sendMessage` with `_meta: {"com.google.antigravity/message": {"target": "new"}}`).
- **Continuous read-only Elephant watcher:** Tracks project structure, git branch/status/log, uncommitted diffs, recent file modifications, manifests/dependencies, and existing docs (`README.md`, `EGM.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `docs/designs/**`, `_agents/skills/*_elephant/**`). Computes a *"what changed since your last prompt"* delta on every translate request.
- **One-click project setup:** Lets the user bind any folder as the active project, auto-builds a compact product profile, optionally creates `.intent-bridge/context.md` (only on explicit user click), and offers a safe `egm-bootstrap` helper using `target_filename: "EGM.md"` (with copy-command fallback if `disable-model-invocation: true` blocks sending it from chat).
- **Silent typo, grammar & rage-prompt decoding:** Gracefully interprets misspellings, phonetic typos, repeated words, broken grammar, and frustrated tone without lecturing or red-penning the user. Optionally displays a quiet, collapsible *"Read as:"* line so the user can verify it caught the right meaning.
- **Proportional senior-engineer translation:** Produces clear, actionable, codebase-grounded engineering prompts sized to the actual task (`Quick Fix`, `Feature`, `Senior Spec`, `Architecture + Security`, or `Match Scope` auto mode).
- **Hybrid EGM Goldfish check:** Runs a fast single-turn Goldfish self-check by default (`Auto` — adapting `comprehension`, `design_critic`, and `implementation_readiness` lenses from `egm`) to catch leftover vagueness or missing decisions immediately. Also offers a **Deep Goldfish Audit** toggle / post-draft button that spawns a *second*, truly stateless background conversation seeing **only** the drafted `seniorPrompt` and verified cited files (zero raw-rant history) for high-stakes architectural prompts.
- **Personal phrase & typo glossary:** Global and per-project mappings (e.g., `"exceptionally powerful system"` → `"enterprise-grade security architecture with RBAC, audit logging, input validation, least-privilege defaults"`), editable by the user and growable via one-click **"Save mapping"** from any translation.
- **Clean Antigravity handoff:** Supports **Send to Chat** (`app.sendMessage`), **Attach Context Pill** (`app.updateModelContext`), **Copy**, **Edit Draft**, and **Clarify & Re-translate**. Clicking a referenced file opens it in Antigravity's side pane via `com.google.antigravity/toggle-aux-pane` (`fileView`).
- **Eager persistence:** Every draft, preference, and glossary change is persisted server-side in `${PLUGIN_DATA}` immediately (no reliance on browser storage or `ui/resource-teardown`).

### Non-Goals (v1)
- No standalone external web app, browser tab, or separate Electron window.
- No auto-executing changes directly in the main chat without user review.
- No required `GEMINI_API_KEY`, OpenAI key, or Ollama setup in v1 (though the translator transport is abstracted behind an interface so a fast direct-API mode can be added later).
- No autonomous modification of application source code while watching or translating.
- No automatic voice transcription / audio capture in v1 (user can rely on OS dictation into the text box).

### Anti-Goals (Failure Conditions)
- **Over-engineered buzzword bloat:** Turning a small UI tweak into a bloated enterprise architecture spec. Senior-level means precise, minimal, grounded, and proportional.
- **Hallucinated codebase references:** Naming files, endpoints, modules, or dependencies that do not exist in the watched project.
- **Noisy sidebar spam:** Filling the user's Antigravity conversation list with dozens of orphaned translator threads without tagging/titling/archiving or clear mitigation.
- **Performance stalls on large repos:** Watching `node_modules/`, `.git/`, build outputs, or giant diffs and freezing the IDE/server.
- **Secret leakage:** The server watcher and snapshot builder hard-block `.env*`, private keys, credentials, and `~/.gemini/config/config.json`. Because the user explicitly chose **read-only file digging** inside the background translator, direct agent file reads outside the server snapshot rely on strict read-only + secret-exclusion instructions in the translator prompt (and Antigravity's own permission grants); the translator must never edit files or run mutating commands.

---

## 3. Constraints

- **Runtime environment (verified):** macOS, Node `v26.15.1`, `npm`, Python `3.15.3`. `GEMINI_API_KEY` is unset and `ollama` is not installed.
- **Antigravity MCP App contract:**
  - App HTML must be a single self-contained HTML document under 10 MiB, served via a `ui://` resource with MIME `text/html;profile=mcp-app`.
  - Default CSP blocks external fetches/scripts/styles (`default-src 'none'`); all JS/CSS must be bundled inline (Vite + `vite-plugin-singlefile`).
  - Trajectory `CallToolResult` payloads are capped at 1 MiB; large data (diffs, history, full drafts) must be fetched via app-only tools (`visibility: ["app"]`).
  - Browser storage (`localStorage`, `IndexedDB`, cookies) is isolated/ephemeral; state must live in `${PLUGIN_DATA}`.
  - Antigravity does not send `ui/resource-teardown`; persist state eagerly and expect in-flight requests to abort on reload/close.
  - `plugin.json` permits only known top-level fields (`name`, `displayName`, `version`, `description`, `logo`, `suggestedPrompts`, `author`, `homepage`, `repository`, `disabled`). Unknown fields are silently dropped.
  - MCP server names are globally namespaced as `<plugin>_<server>` (`intent-bridge_bridge`).
- **Protected paths & read-only rule:** Watching and translating are strictly read-only (`git` read-only commands only: `rev-parse`, `status`, `diff`, `log`). Never touch `~/.gemini/config/config.json`. Never write into any repo unless the user explicitly clicks **Save Product Note** (which writes only `.intent-bridge/context.md`).
- **Installed `egm` plugin:** Present at `~/.gemini/config/plugins/egm/` (`egm-bootstrap`, `egm-drift-report`, and persona files under `agents/`). Intent Bridge integrates conceptually and via optional `/egm:egm-bootstrap` handoff, and bundles concise Goldfish rules locally so it stays self-contained even if `egm` is later disabled.

---

## 4. Approaches Considered

| Approach | Summary | Tradeoff | Decision |
| --- | --- | --- | --- |
| **1. Pure Antigravity MCP App + Background Translator (`target: "new"`)** | Native `aux_pane` panel + local read-only MCP watcher + background Antigravity conversation that writes the translated draft back via `save_translation_result`. | Zero external API keys; translator can read real repo files; slight latency (~5–15s per rewrite); requires a spike to confirm `target: "new"` MCP callback behavior and sidebar hygiene. | **Picked by user** — matches working exclusively inside Antigravity with zero extra setup. |
| **2. Direct API / Local Model Rewrite inside MCP Server** | Same side panel and watcher, calling Gemini API (`GEMINI_API_KEY`) or Ollama directly. | ~1–2s rewrites and zero background conversations, *but* neither `GEMINI_API_KEY` nor Ollama is installed today. | Deferred; `TranslatorTransport` interface allows adding it later as an optional Fast Mode. |
| **3. Zero-Wait Context Injection into Active Chat** | Panel attaches Elephant snapshot + glossary + "rewrite first, ask OK before coding" wrapper directly into the main chat thread. | Instant, zero extra threads, zero keys, *but* puts rough drafts in the main chat instead of polishing them privately in the side panel first. | Rejected as primary mode; retained as a **fallback action** in the panel if a background translation times out or fails. |

---

## 5. Architecture & Data Flow

### 5.1 Plugin Layout & Packaging
- **Dev workspace:** `/Volumes/SSD-EVM/ANTIGRAVITY WORK/Intent Bridge`
  - `src/server/` — MCP server, tools, file/git watcher, redaction filter, draft store, glossary store, prompt builder, optional `ConversationService` archiver.
  - `src/ui/` — React + TypeScript single-file MCP App (`vite-plugin-singlefile`), themed with host CSS variables (`applyDocumentTheme`, `applyHostStyleVariables` / `useHostStyles`).
  - `test/` — Unit & integration tests (`node:test`).
  - `scripts/install-plugin.mjs` — Builds server + single-file HTML and copies runtime bundle (no dev sources) into `~/.gemini/config/plugins/intent-bridge/`.
- **Installed plugin (`~/.gemini/config/plugins/intent-bridge/`):**
  - `plugin.json`
  - `mcp_config.json` (uses `${PLUGIN_ROOT}` and `${PLUGIN_DATA}`; supports `INTENT_BRIDGE_APP_HTML` env override for fast UI iteration)
  - `dist/server/index.js` + `dist/ui/index.html` + `assets/logo.svg`
  - `skills/intent-bridge/SKILL.md` (optional tiny helper skill so typing in chat can also open the panel or trigger project setup via `open_intent_bridge`)
  - *Builder's call:* Copy compiled artifacts (with bundled server JS via `esbuild` so zero runtime `node_modules` resolution issues) into `~/.gemini/config/plugins/intent-bridge/`.

### 5.2 Runtime Components

```text
┌──────────────────────────── Antigravity Host ────────────────────────────┐
│                                                                          │
│  ┌─────────────────────────┐        ┌─────────────────────────────────┐  │
│  │ Side Pane MCP App       │        │ Active Coding Chat              │  │
│  │ (aux_pane / global)     │◄──────►│ (receives approved prompt or    │  │
│  │                         │ send   │  context pill on user click)    │  │
│  │ - Project / Delta bar   │ / pill └─────────────────────────────────┘  │
│  │ - Raw/Vent input box    │                                             │
│  │ - Draft review card     │        ┌─────────────────────────────────┐  │
│  │ - Goldfish check & chips│───────►│ Background Translator Conv      │  │
│  │ - Glossary manager      │ target │ (target: "new", read-only)      │  │
│  └────────────┬────────────┘  "new" │ - Reads Elephant snapshot       │  │
│               │ app-only             │ - Fixes typos + rage intent     │  │
│               │ tools                │ - Runs Goldfish check           │  │
│               ▼                      │ - Calls save_translation_result │  │
│  ┌──────────────────────────────────┴─────────────────────────────────┐  │
│  │ MCP Server: intent-bridge_bridge (Node + TypeScript, stdio)        │  │
│  │  - Elephant Watcher (fs.watch + polling fallback + git read-only)  │  │
│  │  - Secret/Path Redactor                                            │  │
│  │  - Glossary & Fuzzy Typo Hints                                     │  │
│  │  - Draft Store & Translation History (${PLUGIN_DATA})              │  │
│  │  - Optional ConversationService auto-tag/archive hook              │  │
│  └────────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────┘
```

### 5.3 Elephant Context Engine (Live Project Watcher)
- **Multi-project scoping (builder's call):** Projects are keyed by `projectId` (`sha256(realpath(projectRoot)).slice(0, 12)`) and stored in `${PLUGIN_DATA}/projects/<projectId>.json`. Multiple concurrent watchers are supported lazily (capped at 5 active roots with LRU idle teardown after 30 minutes) so switching repos in one panel or conversation never clobbers another project's watcher, `lastPromptSnapshot`, or drafts.
  - When `open_intent_bridge` is called from a chat with `projectRoot`, it binds that panel view to that `projectId`. Otherwise the panel defaults to the last used project (`state.json#lastProjectId`) and exposes a switcher pill.
  - In `global` sidebar view (no owning conversation), the user switches across all tracked projects cleanly.
  - *Builder's call:* Validate that `projectRoot` is an existing directory and refuse sensitive system roots (`/` itself, `$HOME` directly, `~/.gemini/config`).
- **Continuous watching:**
  - `fs.watch` (recursive on macOS) with a 1.5s debounce, plus a lightweight fallback check every 15s for git HEAD/status drift or missed events.
  - Excludes: `.git/`, `node_modules/`, `dist/`, `build/`, `out/`, `.next/`, `.turbo/`, `.dart_tool/`, `Pods/`, `DerivedData/`, `coverage/`, `__pycache__/`, `.venv/`, lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.lock`), media/binary extensions, and files > 256 KB.
  - **Hard secret denylist (never read, never diff, never include in server-built snippets):** `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `*.jks`, `id_rsa*`, `id_ed25519*`, `*secret*`, `*credential*`, `token.json`, `service-account*.json`, and `~/.gemini/config/config.json`.
  - Keeps a **rolling change feed** (max 30 events) noting relative path, change kind (`modified` / `added` / `deleted`), and timestamp.
- **What changed since last prompt:**
  - Snapshots `lastPromptSnapshot` (file mtime/size map + git HEAD + `git status --porcelain` lines) per `projectId` every time a translation request is created.
  - Next translation computes a crisp delta: new commits, newly dirty files, files touched since last prompt, and a capped `git diff` excerpt (max 16 KB, redacted through the secret denylist + basic token-pattern scrubbing such as `AKIA...`, `sk-...`, `Bearer ...`).
- **Product understanding (Elephant Brief):**
  - On project bind/refresh, extracts: repo name, detected stack (from `package.json`, `pyproject.toml`, `pubspec.yaml`, `Cargo.toml`, `go.mod`, etc.), top-level folder map (capped at 200 paths), `README.md` and `EGM.md` summary excerpts (capped at 4 KB each), agent rule files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md` presence & short excerpt), `.intent-bridge/context.md` (if user saved one), and any EGM docs (`docs/designs/SITEMAP.md`, listing of `docs/designs/*.md`, `_agents/skills/*_elephant/SKILL.md`).
  - Does **not** spend LLM tokens on watching.

### 5.4 Translation + Hybrid EGM Goldfish Pipeline
1. **User submits raw input** from the bottom composer with controls:
   - `depth`: `match_scope` (default) | `quick_fix` | `senior_spec` | `architecture`
   - `goldfishMode`: `auto` (default — fast single-turn Goldfish self-check) | `deep` (spawns a 2nd truly stateless Goldfish conversation) | `off`
   - Optional `replyToDraftId` when answering a clarifying chip or refining an existing draft.
2. **Server creates draft (`prepare_translation`, app-only tool):**
   - Requires/resolves `projectId` explicitly (so concurrent panels never cross-talk).
   - Persists `drafts/<draftId>.json` with `status: "pending"` (transitions: `pending → translating → ready`, or `pending → translating → goldfish_pending → ready` in `deep` mode, plus `cancelled` / `failed`).
   - Computes delta since that project's `lastPromptSnapshot`, updates `lastPromptSnapshot` *only after* packaging the diff.
   - Scores up to 15 relevant repo file paths using simple case-insensitive token + fuzzy/trigram matching against the raw input (so even misspelled words like `"logn"` or `"authh"` surface `src/auth/login.ts`).
   - Matches relevant **global + project glossary entries** (exact + fuzzy substring matching) and attaches them as explicit hints.
   - Builds a strict, self-contained **translator prompt** containing:
     - Senior-engineer persona & anti-bloat rule (*"proportional, concrete, zero buzzword padding, reference only verified paths"*).
     - Silent typo/spelling/word-substitution & rage-prompt decoding instructions (*"strip frustration, preserve urgency and quality bar, never scold"*).
     - **Read-only file digging enabled (user's explicit choice):** *"Start from the Elephant snapshot and git delta below, and freely inspect any relevant project source files (read-only) to verify behavior, types, contracts, and edge cases so your prompt is deeply accurate. Strictly DO NOT edit, create, or delete any files, DO NOT run mutating shell commands, and DO NOT read secret/credential files (`.env*`, `*.pem`, `*.key`, `*secret*`, `*credential*`, `~/.gemini/config/config.json`). Finish by calling `intent-bridge_bridge` tool `save_translation_result` with exact `draftId` and `callbackToken`."*
     - Note on cross-workspace roots: always pass absolute file paths for `projectRoot` in the translator prompt so file inspection works even if the active workspace differs (with a clear UI warning badge when `projectRoot` does not match the active workspace).
     - In `auto` mode, appends the concise single-turn Goldfish review checklist (adapted from `egm`'s `comprehension`, `design_critic`, and `implementation_readiness` mandates) to audit the rewritten prompt before calling `save_translation_result`.
     - Structured JSON field contract for `save_translation_result`.
   - Includes a random `callbackToken` checked on callback so stray tool calls cannot overwrite another draft.
3. **UI dispatches background Antigravity conversation (Pass 1 — Translate):**
   - Calls `app.sendMessage({content: [{type: "text", text: translatorPrompt}], _meta: {"com.google.antigravity/message": {"target": "new"}}})`.
   - Saves returned `conversationId` via `attach_draft_conversation` (app-only).
   - Starts polling `get_translation_status({draftId})` every 1.2s (backing off to 2.5s after 15s).
   - Timeout UX at **90s** (configurable — raised from 60s to accommodate read-only file digging): keeps polling quietly if still running, while showing **Retry**, **Copy Translator Prompt**, and **Send Raw + Context to Active Chat** (Approach 3 fallback) so the user is never stuck.
4. **Translator calls `save_translation_result` (model-visible tool):**
   - Validates `draftId` and `callbackToken`, verifies every `referencedFiles[].path` exists under `projectRoot` (tagging any missing path instead of trusting it blindly), and persists result.
   - Output schema:
     - `understoodSummary` (1–2 calm plain-English sentences: what the user actually wants to achieve)
     - `correctedInput` (clean spelling/grammar version of their raw request—shown only in a collapsed *"Read as"* disclosure)
     - `scopeLabel` (`Quick Fix` | `Feature` | `Refactor` | `Architecture` | `Debug` | `Review`)
     - `seniorPrompt` (the polished, actionable engineering prompt ready to send to the coding agent)
     - `referencedFiles` (list of `{path, reason, verified}` checked against disk)
     - `changeSummary` (short line on what recent repo changes mattered, or `"No relevant changes since last prompt"`)
     - `goldfishFindings` (optional array of `{severity: "Blocker"|"Major"|"Nit", lens: "clarity"|"design"|"readiness", note}`)
     - `clarifyingQuestions` (optional max 3 items, each `{question, options: string[]}` so the user can click to refine)
     - `suggestedGlossaryEntries` (optional array of `{rawPhrase, engineeringMeaning, kind: "phrase"|"typo"}`)
     - `confidence` (`"high"` | `"medium"` | `"low"`)
   - In `auto` / `off` mode: status flips straight to `"ready"`.
   - In `deep` mode (or when user clicks **Deep Goldfish Audit** on any ready draft): server moves draft to `"goldfish_pending"` and returns a **second, strictly isolated Goldfish prompt** containing **only** `seniorPrompt` + `referencedFiles` (zero raw rant, zero glossary, zero earlier conversation). UI dispatches a second `target: "new"` conversation whose sole job is read-only audit + calling `save_goldfish_audit({draftId, callbackToken, goldfishFindings, clarifyingQuestions})`, then status flips to `"ready"` with badge `Deep Goldfish Verified`.
   - **Sidebar hygiene (best-effort, visible status):** If `ANTIGRAVITY_LS_ADDRESS` & `ANTIGRAVITY_CSRF_TOKEN` are present in the server env, calls `POST /product.v1.ConversationService/UpdateConversation` to tag `["intent-bridge-translator"]`, set title `"[IB] <short summary>"`, and archive (`archived: true`) when `autoArchiveTranslator` is on (default `true`). Reports `archiveStatus: "active" | "unavailable"` in `get_workspace_state` so Settings honestly tells the user whether auto-archiving is active.

### 5.5 MCP Tool Surface

| Tool | Visibility | Purpose |
| --- | --- | --- |
| `open_intent_bridge` | model + app (`aux_pane` + `global` entrypoints) | Opens the side panel (accepts optional `projectRoot`, `initialPrompt`); returns compact snapshot summary (< 64 KB). |
| `save_translation_result` | model only | Background translator writes the structured draft back using `draftId` + `callbackToken`. |
| `save_goldfish_audit` | model only | Second-pass stateless Goldfish reviewer writes isolated audit findings & clarifying questions back using `draftId` + `callbackToken`. |
| `get_workspace_state` | app only | Returns active `projectId` profile, live delta, recent change feed, preferences, `archiveStatus`, recent projects, and latest drafts/history. |
| `select_project` | app only | Validates & binds a project folder, returns its `projectId`, starts/touches its watcher, and triggers initial Elephant scan. |
| `save_product_context` | app only | Saves user-edited product brief in `${PLUGIN_DATA}` (and optionally writes `.intent-bridge/context.md` when `writeToRepo: true`). |
| `refresh_project_scan` | app only | Manually triggers immediate git + file re-index for `projectId`. |
| `prepare_translation` | app only | Creates `draftId` under `projectId`, snapshots delta, returns self-contained Pass-1 translator prompt & metadata. |
| `prepare_goldfish_audit` | app only | Creates Pass-2 isolated Goldfish prompt containing only `seniorPrompt` + verified cited files for a ready draft. |
| `attach_draft_conversation` | app only | Stores `conversationId` (and pass: `"translate"` \| `"goldfish"`) on a pending draft. |
| `get_translation_status` | app only | Lightweight poll endpoint returning draft status + full result once `"ready"`. |
| `cancel_translation` | app only | Marks a pending draft `"cancelled"` so late callbacks are ignored. |
| `update_draft_text` | app only | Persists user edits to `seniorPrompt` eagerly. |
| `list_glossary` / `upsert_glossary_entry` / `delete_glossary_entry` | app only | Manages global and per-project phrase & typo mappings. |
| `save_preferences` | app only | Saves `autoArchiveTranslator`, default `depth`, default `goldfishMode`, timeout seconds. |

### 5.6 Side-Pane UI Design
- **Header bar (compact, single line):** Project pill (click to switch / add folder path) · live pulse (`Watching · N changed` or `No git` badge) · tabs (`Translate` · `Context` · `Glossary` · `History`).
- **Translate tab:**
  - *Empty state:* 2-line product summary + *"Since last prompt: X files modified"* collapsible chip + 3 quick intent starters (`Fix a bug`, `Make it stand out`, `Harden architecture`).
  - *Pending state:* Calm progress card with live elapsed timer, stage label (`"Reading project files & decoding intent…"` or `"Running Deep Goldfish Audit…"`), plus `Cancel` and `Fallback: send raw + context` links.
  - *Ready state (Review Card):*
    - Header badges: `scopeLabel` + `confidence` dot + Goldfish status (`Self-checked` / `Deep Goldfish Verified` / `Off`) + `"Read as…"` expandable line (shows `correctedInput` gently, never red underlines).
    - **What I understood:** 1–2 plain-English lines.
    - **Matched context:** clickable file pills (`toggle-aux-pane` `fileView`) + 1-line `changeSummary`.
    - **Senior-Level Prompt:** editable auto-sized textarea (persists via `update_draft_text` debounced) + subtle checkbox `"Include referenced file list"` (checked by default).
    - **Goldfish Check** (shown when findings or questions exist, plus a **Deep Goldfish Audit** button when not yet run in Pass 2): concise severity pills + clickable clarifying option chips (clicking pre-fills a quick refinement request).
    - **Suggested mappings:** subtle chip row (*"Save `'exceptionally powerful system'` → `'enterprise-grade security architecture'`?"*) with one-click Save.
    - **Action row (handoff contracts — builder's call):**
      - **Send to Chat** (`app.sendMessage`, hidden if host lacks `message`): sends the editable `seniorPrompt` plus a compact `Referenced files:` footer (when toggled on). Never sends raw rant, `correctedInput`, or resolved nits.
      - **Attach Pill** (`app.updateModelContext`, hidden if host lacks `updateModelContext`): attaches labeled pills for the drafted `seniorPrompt`, compact `changeSummary`, and verified `referencedFiles` (replacing Intent Bridge's previous pending context pill; does not send until user submits in chat).
      - **Copy**, **Re-translate**.
  - *Bottom pinned composer:* Generous multi-line input (`"Vent or describe roughly what you want — typos are totally fine…"`), `Enter` to translate / `Shift+Enter` newline, compact dropdowns for `Depth` and `Goldfish` (`Auto` / `Deep` / `Off`).
- **Context tab:** Detected stack, branch/HEAD, recent change feed, archive-hygiene status indicator, editable product brief (*"What is this product about?"*), buttons for **Refresh Scan**, **Save `.intent-bridge/context.md`**, and **EGM Bootstrap (`EGM.md`)** — which displays the ready-to-copy command `/egm:egm-bootstrap path="<projectRoot>" target_filename="EGM.md"` (because `egm-bootstrap` sets `disable-model-invocation: true`, so sending it via `app.sendMessage` may not auto-invoke the skill; copy-to-input is guaranteed to work, and Elephant scans `EGM.md` without overwriting human `README.md` files!).
- **Glossary tab:** Searchable Global + This Project lists for both **Phrase Upgrades** (e.g., `"exceptionally powerful system"` → `"enterprise-grade security architecture"`) and **Typo Fixes** (e.g., `"built insight panel"` → `"built-in side panel"`). Pre-seeded with a tiny starter pack (~6–8 concise examples the user can delete/edit).
- **History tab:** Recent translations for the active project (raw → senior), searchable, with one-click restore or copy.

### 5.7 Pre-Implementation Validation Spike & Fallback Policy (Task 1)
Before building the full UI/watcher, run a tiny throwaway spike to verify two host behaviors on this Antigravity build:
1. Does `app.sendMessage` with `_meta: {"com.google.antigravity/message": {"target": "new"}}` from an `aux_pane` MCP App spawn a conversation that **automatically has access to and calls** `intent-bridge_bridge`'s `save_translation_result` tool without stalling on manual permission prompts?
2. Does the MCP server subprocess receive `ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN` so `ConversationService.UpdateConversation` can auto-tag/archive translator runs?

**Decided fallback policy (optimized, zero hacky workarounds):**
- **If (2) auto-archive is unavailable:** Proceed cleanly with clearly titled `[IB] <summary>` threads tagged via metadata where supported, surface `archiveStatus: "unavailable"` in Settings, and document a one-step cleanup habit. Do **not** hack undocumented files or bypass access controls.
- **If (1) `target: "new"` fails or blocks on manual approval every turn:** Pause immediately and report the exact host behavior to the user with two clean options:
  - **(a)** Activate the zero-key **Active-Chat Draft-First** transport behind `TranslatorTransport` (Approach 3 — sends the rewrite-first wrapper into the current chat, waiting for OK before editing), OR
  - **(b)** Plug an optional direct-API / local-model transport (Approach 2 — e.g., Gemini API or Ollama) into `TranslatorTransport` for silent 1–2s in-panel rewrites.
  *(Do not silently ship a broken/hanging background loop.)*

### 5.8 Verification & Error Handling
- **Automated tests (`node:test`):**
  - Secret/path denylist & token-redaction scrubber (`.env`, `.env.local`, `*.pem`, `AWS`/API key regexes, `~/.gemini/config/config.json`).
  - `projectRoot` validation rejecting `/`, `$HOME`, non-directories.
  - Elephant delta computation (files modified/added/deleted between `snapshotA` and `snapshotB`, non-git directory graceful handling, >16 KB diff truncation).
  - Fuzzy typo & glossary matching (`"built insight"`, `"excepcionally powerfull"`, case-insensitive phrase matching).
  - Draft lifecycle state machine (`pending → ready`, `pending → cancelled` ignores late callback, invalid `callbackToken` rejected, atomic JSON persistence).
  - Output normalization & defensive parsing (graceful fallback if translator omits optional fields or cites non-existent paths — verify `referencedFiles` against repo on save and strip/flag hallucinated paths!).
- **Manual end-to-end verification in Antigravity:**
  - Install plugin into `~/.gemini/config/plugins/intent-bridge/`, open in `aux_pane` and `global` sidebar.
  - Bind a test repo, edit a file, submit a heavily misspelled rage prompt (e.g., `"wtf this authh thing is brokn again make it exceptionally powerfull"`), verify:
    1. Watcher detects the changed file.
    2. Draft returns with typos decoded, rage stripped, real changed file referenced, proportional senior-level prompt, and Goldfish notes.
    3. Clicking a file pill opens it in `fileView`.
    4. **Send to Chat**, **Attach Pill**, and **Save mapping** all work.
    5. Light/dark host theme switching updates panel styling cleanly.
    6. Sidebar stays clean (or documents auto-archive status clearly).

---

## 6. Left to the Builder

- Exact React/CSS styling, spacing, icons (inline SVGs — zero external icon CDN due to default CSP), and minor micro-copy polish inside the side pane.
- Exact `esbuild` / `vite` config, chunking, and `scripts/install-plugin.mjs` implementation.
- Exact trigram/fuzzy scoring weights for matching candidate files and glossary entries.
- Choosing sensible defaults for debounce/polling intervals within the bounds stated above (1.5s debounce, 15s git drift fallback, 1.2s–2.5s poll).
- Designing the compact 128×128+ SVG plugin logo (`assets/logo.svg`).
- Exact wording of the starter glossary pack (~6–8 concise phrase examples).
- Exact error copy when `git` is missing or a folder is not a git repo (must still watch files and build folder map cleanly).
