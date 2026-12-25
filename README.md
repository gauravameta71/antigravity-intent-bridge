<div align="center">
  <img src="assets/logo-mark.svg" alt="Intent Bridge Logo" width="84" height="84" />
  <h1>Intent Bridge</h1>
  <p>
    <strong>Build like a senior engineer. Think like yourself.</strong><br />
    Turn rough ideas, typos, and voice dictation into repo-grounded, senior-engineer prompts — right inside Google Antigravity's side pane.
  </p>

  <p>
    <code>Antigravity MCP App</code> &nbsp;·&nbsp;
    <code>TypeScript Strict</code> &nbsp;·&nbsp;
    <code>React 19</code> &nbsp;·&nbsp;
    <code>Zero External API Keys</code> &nbsp;·&nbsp;
    <code>65 Tests Passing</code> &nbsp;·&nbsp;
    <code>MIT License</code>
  </p>

  <p>
    <a href="#watch-the-explainer">Explainer Video</a> &nbsp;·&nbsp;
    <a href="#why-intent-bridge">Why Intent Bridge</a> &nbsp;·&nbsp;
    <a href="#key-capabilities">Capabilities</a> &nbsp;·&nbsp;
    <a href="#architecture">Architecture</a> &nbsp;·&nbsp;
    <a href="#quick-start">Quick Start</a> &nbsp;·&nbsp;
    <a href="#modes--controls">Modes</a> &nbsp;·&nbsp;
    <a href="#security-model">Security</a>
  </p>
</div>

<br />

<div align="center" id="watch-the-explainer">
  <a href="assets/intent-bridge-explainer.mp4">
    <img src="assets/video-poster.png" alt="Watch the Intent Bridge 38-second explainer video" width="100%" />
  </a>
  <p>
    <sub>
      <strong>▶ <a href="assets/intent-bridge-explainer.mp4">Watch the Explainer Video (0:38 · 1080p 60fps)</a></strong> — see how Intent Bridge turns rough prompts into repo-verified, audited specs inside Antigravity.
    </sub>
  </p>
</div>

<br />

## Why Intent Bridge

Coding agents are only as good as the prompt they receive — yet when you are moving fast, dictating by voice, or frustrated by a stubborn bug, stopping to look up exact file paths, write acceptance criteria, and list edge cases breaks your flow.

**Intent Bridge** sits quietly in Antigravity's side pane, watches your repository in real time via a local MCP server (**Elephant Engine**), translates your rough input inside an isolated background thread using your existing Antigravity subscription (**zero external API keys**), audits the result for hidden gaps (**Goldfish Check**), and hands you an editable, repo-verified prompt ready to send to your active chat in one click.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/preview-workspace.png" alt="Intent Bridge side pane inside Google Antigravity" width="100%" />
      <p align="center"><sub><strong>1. Calm Side-Pane Launchpad</strong> — Auto-tracks your active repo, git branch, and dirty files right next to your chat.</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="assets/preview-goldfish.png" alt="Grounded senior prompt with verified file chips and Goldfish audit" width="100%" />
      <p align="center"><sub><strong>2. Repo-Verified Prompt + Goldfish Audit</strong> — Surfaces exact file chips, hard constraints, and clickable gap-closing questions before any code is touched.</sub></p>
    </td>
  </tr>
</table>

| Rough Input You Type or Dictate | Grounded Prompt Intent Bridge Produces |
| :--- | :--- |
| *"wtf this authh logn check is brokn again when username has spaces, fix it clean"* | **Scope:** `Quick Fix` · **Confidence:** `high` · **Verified:** `src/auth/login.ts`<br /><br />Validate incoming usernames in `src/auth/login.ts#login` by trimming leading/trailing whitespace and rejecting empty or whitespace-only inputs before session creation. Preserve existing return types for valid credentials and add a unit test covering empty, whitespace-only, and padded usernames. |

---

## Key Capabilities

| Capability | What It Does |
| :--- | :--- |
| **Elephant Engine** | Locally indexes up to 5,000 source files, git branch/HEAD/dirty diffs, `README.md`, `EGM.md`, and `.intent-bridge/context.md`. Tracks file deltas between prompts and matches rough keywords — including typos and Unicode/mixed-language terms — to real paths. |
| **Zero-Friction Workspace Detection** | Automatically detects and follows your active Antigravity workspace via MCP `roots/list` and live `onhostcontextchanged` events, paired with async local repository discovery and a native macOS Finder folder picker. |
| **Isolated Background Translation** | Dispatches translation into a separate Antigravity background conversation (`com.google.antigravity/message: { target: "new" }`) so your active coding thread stays clean and focused. |
| **Goldfish Self-Audit (`Auto` / `Deep` / `Off`)** | Reviews your drafted prompt across three engineering lenses (`clarity`, `design`, `readiness`), flagging blockers and offering clickable clarifying-question chips before the coding agent touches a single line of code. |
| **Zero-Quota Context Pack** | One-click **Context Pack** button builds and copies a redacted Markdown bundle (your request + matched files + recent git changes + glossary) locally with **zero model calls** — useful even when your model quota is temporarily exhausted. |
| **Personal Glossary** | Learns your recurring shorthand, domain jargon, and voice-dictation typos globally or per project, and suggests new mappings automatically after translations. |
| **Repo-Verified File Chips** | Every file path returned by the translator is checked against the canonical project root on disk (blocking hallucinated paths, traversal, symlinks, and secret files). Clicking any verified chip opens the file directly in Antigravity's side pane. |

---

## Architecture

```mermaid
flowchart LR
    UI["Side-Pane MCP App\n(React 19 Single-File UI)"]
    MCP["Local MCP Server\n(intent-bridge_bridge)"]
    ELE["Elephant Engine\n(Git + File Watcher + Glossary)"]
    BG1["Background Translator\n(target: 'new')"]
    BG2["Deep Goldfish Auditor\n(Stateless Pass 2)"]
    CHAT["Active Antigravity Chat\n(Send Prompt or Attach Pill)"]

    UI -->|"App-only MCP Tools"| MCP
    MCP <--> ELE
    UI -->|"Dispatch Redacted Prompt"| BG1
    BG1 -->|"save_translation_result\n(Single-Use TTL Token)"| MCP
    UI -.->|"Optional Deep Audit"| BG2
    BG2 -->|"save_goldfish_audit\n(Isolated Pass 2 Token)"| MCP
    MCP -->|"Verified Draft + File Chips"| UI
    UI -->|"1-Click User Action"| CHAT
```

- **Local-first & single-file UI**: The MCP server bundles to a standalone Node.js ESM binary (`dist/server/index.js`), and the React 19 UI compiles into a self-contained single-file HTML bundle (`dist/ui/index.html`) served over `ui://intent-bridge/app.html`.
- **Zero external runtime dependencies**: No cloud relay, no telemetry, no third-party LLM API keys. State is stored locally under your plugin data directory with `mtimeMs`-aware multi-window sync.

---

## Quick Start

### Prerequisites

- **Node.js 20+**
- **Google Antigravity** (macOS supported with native Finder folder picker; Linux and Windows supported via auto-detection and manual path entry)

### Install in 3 Steps

```bash
git clone https://github.com/gauravameta71/antigravity-intent-bridge.git
cd antigravity-intent-bridge
npm install && npm run install-plugin
```

`npm run install-plugin` builds both the MCP server and the single-file UI, validates `plugin/plugin.json`, and installs the plugin to `~/.gemini/config/plugins/intent-bridge`.

### Open in Antigravity

1. Click **`+`** in Antigravity's side pane and select **Intent Bridge** (or ask Antigravity: *"Open Intent Bridge for this project"*).
2. Your active workspace binds automatically — or click the project pill in the header to switch repos or pick a folder in Finder.
3. Type or dictate a rough request, press **`Enter`** (or **`Cmd+Enter`**), review the grounded prompt, and click **Send to Chat**, **Attach Pill**, or **Copy**.

> [!TIP]
> Hit a model quota limit? Click **Context Pack** in the composer bar to copy a redacted, repo-grounded Markdown prompt locally with zero model calls.

---

## Modes & Controls

### Translation Depth

| Mode | When to Use | What It Optimises For |
| :--- | :--- | :--- |
| **Match Scope** *(default)* | Everyday work | Automatically scales detail to the true size of your request — never turns a 2-line fix into an RFC. |
| **Quick Fix** | Small bugs, copy tweaks, styling | Trims heavy repo docs for faster, lower-token prompts focused on minimal diff and verification. |
| **Senior Spec** | New features, refactors | Produces clear goals, constraints, edge cases, file touchpoints, and acceptance criteria. |
| **Architecture** | System design, migrations | Surfaces trade-offs, invariants, boundaries, failure modes, and rollout steps. |

### Goldfish Audit

| Mode | Passes | Behaviour |
| :--- | :---: | :--- |
| **Auto** *(default)* | 1 | Inline self-audit inside the translation pass; fast and low-cost. |
| **Deep** | 2 | Spawns a fresh, stateless second conversation that sees only the drafted `seniorPrompt` and verified file list to catch blind spots. |
| **Off** | 1 | Skips audit findings and clarifying questions for maximum speed. |

---

## Security Model

Intent Bridge is built for production repositories with defence-in-depth secret hygiene and honest architectural boundaries:

| Control | How It Is Enforced |
| :--- | :--- |
| **Secret File Exclusion** | Hard-blocked in code (`src/server/redaction.ts`): `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `*.jks`, `id_rsa*`, `id_ed25519*`, `*secret*`, `*credential*`, `token.json`, `service-account*.json`, and `~/.gemini/config/config.json`. |
| **Multi-Layer Secret Redaction** | Strips PEM private keys, AWS/OpenAI/GitHub/Google/Slack/Stripe/npm tokens, JWTs, database URLs with embedded passwords, Bearer headers, and `*_SECRET` / `*_PASSWORD` / `*_API_KEY` assignments across git diffs, repo excerpts, `rawText`, product notes, and `.intent-bridge/context.md`. |
| **Path Traversal & Symlink Guards** | `validateProjectRoot` blocks `/`, `$HOME`, and `~/.gemini/config` (including case-insensitive variants on macOS/Windows). `verifyChildPath` resolves realpaths and rejects symlink escapes before any read or `.intent-bridge/context.md` write (`O_NOFOLLOW`). |
| **Single-Use Expiring Callback Tokens** | Every translation and Deep Goldfish pass generates a cryptographically random 128-bit token verified with `crypto.timingSafeEqual`, bound to one `draftId`, invalidated on use/cancel, and expired automatically after `max(timeoutSeconds × 3, 600s)`. |
| **Tool Visibility Isolation** | 17 internal UI tools are strictly `visibility: ["app"]`; 2 callback tools are `visibility: ["model"]`; only `open_intent_bridge` is shared. Nothing is ever sent to your active chat without an explicit button click. |
| **Strict Mode (No Repo Reads)** | Available in **Context → Preferences**. Instructs the translator and auditor never to open repo files directly and work purely from the pre-redacted Elephant Engine brief. |

> [!NOTE]
> Antigravity background conversations enforce read-only behaviour via prompt instructions rather than host-level tool sandboxing. For sensitive or untrusted repositories, enable **Strict mode (no repo reads)** in **Context → Preferences**.

---

## MCP Tool Surface & Project Structure

<details>
<summary><strong>20 Registered MCP Tools (Click to expand)</strong></summary>

| Visibility | Tools |
| :--- | :--- |
| **Model + App (1)** | `open_intent_bridge` |
| **Model-Only Callbacks (2)** | `save_translation_result`, `save_goldfish_audit` |
| **App-Only UI Tools (17)** | `get_workspace_state`, `select_project`, `discover_projects`, `pick_project_folder`, `save_product_context`, `refresh_project_scan`, `prepare_translation`, `prepare_goldfish_audit`, `attach_draft_conversation`, `get_translation_status`, `cancel_translation`, `update_draft_text`, `list_glossary`, `upsert_glossary_entry`, `delete_glossary_entry`, `save_preferences`, `export_context_pack` |

</details>

<details>
<summary><strong>Repository Layout (Click to expand)</strong></summary>

```text
intent-bridge/
├── assets/
│   ├── logo.svg                     # Plugin icon & brand mark
│   ├── intent-bridge-explainer.mp4  # 1080p 60fps launch explainer video
│   ├── video-poster.png             # Clickable README video thumbnail
│   ├── preview-workspace.png        # Side-pane workspace showcase
│   ├── preview-goldfish.png         # Grounded prompt & Goldfish audit preview
│   └── banner-footer.png            # Closing brand banner
├── plugin/
│   ├── plugin.json                  # Antigravity plugin manifest
│   ├── mcp_config.json              # Local stdio MCP server config
│   └── skills/                      # Companion manual-only skills (egm-bootstrap)
├── scripts/
│   ├── build-server.mjs             # esbuild server bundler
│   └── install-plugin.mjs           # Safe installer to ~/.gemini/config/plugins/intent-bridge
├── src/
│   ├── shared/types.ts              # Shared TypeScript contracts & defaults
│   ├── server/                      # MCP server, Elephant Engine, redaction, matching, storage, drafts
│   └── ui/                          # React 19 side-pane app (Translate, Context, Glossary, History)
└── test/                            # 65 automated unit & MCP integration tests (node:test)
```

</details>

---

## Development

```bash
# Type-check both UI and MCP server
npm run typecheck

# Run the full unit + MCP integration test suite (65 tests)
npm test

# Build production server + single-file UI bundle
npm run build

# Build and install directly into Antigravity
npm run install-plugin
```

---

## License

Released under the [MIT License](LICENSE).

<br />

<div align="center">
  <img src="assets/banner-footer.png" alt="Intent Bridge — Build like a senior engineer. Think like yourself." width="100%" />
</div>
