---
name: intent-bridge
description: Open the Intent Bridge side pane or set up a project folder for it. Use whenever the user asks to open Intent Bridge, translate a rough prompt in the side pane, or configure Intent Bridge context for a repository.
---

# Intent Bridge

When the user asks to open Intent Bridge, translate a rough or frustrated prompt, or set up a project folder for Intent Bridge, call the `intent-bridge_bridge` MCP tool `open_intent_bridge`.

- Pass `projectRoot` set to the active workspace root path when known.
- Pass `initialPrompt` only when the user provided rough text they want pre-filled in the side pane composer.
- If the active workspace root is not known, call `open_intent_bridge` with `{}` so the side pane opens to the most recent project or project switcher.
- Do not edit repository files or run mutating commands when opening Intent Bridge; let the user review and approve any translated prompt inside the side pane.
