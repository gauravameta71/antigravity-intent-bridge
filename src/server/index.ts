import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

const APP_URI = "ui://intent-bridge/app.html";

interface CallbackRecord {
  note: string;
  receivedAt: string;
}

let expectedToken: string | null = null;
let lastCallback: CallbackRecord | null = null;

function parseDataDirArg(argv: string[]): string | null {
  for (const arg of argv) {
    if (arg.startsWith("--data-dir=")) {
      return arg.slice("--data-dir=".length);
    }
  }
  return null;
}

function getEnvPresence(): { hasLsAddress: boolean; hasCsrfToken: boolean } {
  return {
    hasLsAddress: Boolean(process.env.ANTIGRAVITY_LS_ADDRESS?.trim()),
    hasCsrfToken: Boolean(process.env.ANTIGRAVITY_CSRF_TOKEN?.trim()),
  };
}

function tokensMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function loadAppHtml(): string {
  const overridePath = process.env.INTENT_BRIDGE_APP_HTML?.trim();
  const serverDir = path.dirname(fileURLToPath(import.meta.url));
  const htmlPath = overridePath
    ? path.resolve(overridePath)
    : path.resolve(serverDir, "../ui/index.html");
  return readFileSync(htmlPath, "utf8");
}

function buildStatusPayload() {
  return {
    ...getEnvPresence(),
    lastCallback,
    expectedTokenSet: expectedToken !== null,
  };
}

async function main(): Promise<void> {
  // Accepted now so plugin/mcp_config.json matches the production CLI contract.
  void parseDataDirArg(process.argv.slice(2));

  const server = new McpServer(
    { name: "intent-bridge-bridge", version: "0.1.0" },
    { capabilities: { tools: {}, resources: {} } },
  );

  registerAppTool(
    server,
    "open_intent_bridge",
    {
      title: "Intent Bridge",
      description:
        "Open the Intent Bridge host validation spike in the Antigravity side pane.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
      _meta: {
        ui: { resourceUri: APP_URI },
        "com.google.antigravity/ui": {
          entrypoints: [
            {
              type: "aux_pane",
              title: "Intent Bridge",
              hideFloatingComposer: true,
            },
            { type: "global", title: "Intent Bridge" },
          ],
        },
      },
    },
    async () => {
      const payload = {
        ...getEnvPresence(),
        lastCallback,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(payload) }],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "spike_prepare",
    {
      title: "Prepare Spike",
      description:
        "Generate a one-time spike token and prompt for target:'new' validation.",
      inputSchema: z.object({}),
      _meta: {
        ui: { visibility: ["app"] },
      },
    },
    async () => {
      expectedToken = randomBytes(12).toString("hex");
      const promptText = `Do not edit any files. Call intent-bridge_bridge tool spike_record with {token: "${expectedToken}", note: "ok"} and stop.`;
      const payload = {
        token: expectedToken,
        promptText,
        ...getEnvPresence(),
      };
      return {
        content: [{ type: "text", text: "Prepared spike token." }],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "spike_status",
    {
      title: "Spike Status",
      description:
        "Read environment presence booleans and the latest spike callback.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
      _meta: {
        ui: { visibility: ["app"] },
      },
    },
    async () => {
      const payload = buildStatusPayload();
      return {
        content: [{ type: "text", text: JSON.stringify(payload) }],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "spike_record",
    {
      title: "Record Spike",
      description:
        "Validate the one-time spike token and record the callback note from a target:'new' conversation.",
      inputSchema: z.object({
        token: z.string(),
        note: z.string(),
      }),
      _meta: {
        ui: { visibility: ["model"] },
      },
    },
    async ({ token, note }) => {
      if (!expectedToken || !tokensMatch(token, expectedToken)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Spike token mismatch or no active spike token prepared.",
            },
          ],
        };
      }

      expectedToken = null;
      lastCallback = {
        note,
        receivedAt: new Date().toISOString(),
      };
      return {
        content: [
          {
            type: "text",
            text: `Recorded spike callback: ${note} at ${lastCallback.receivedAt}`,
          },
        ],
        structuredContent: { ok: true, lastCallback },
      };
    },
  );

  registerAppResource(
    server,
    "Intent Bridge",
    APP_URI,
    {
      description: "Intent Bridge host validation spike UI",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: { ui: { prefersBorder: false } },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadAppHtml(),
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    }),
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err: unknown) => {
  console.error("intent-bridge server fatal error:", err);
  process.exit(1);
});
