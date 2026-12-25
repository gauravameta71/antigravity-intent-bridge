import os from "node:os";
import path from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

import { createIntentBridgeServer } from "./server.js";

const DEFAULT_DATA_DIR = path.join(
  os.homedir(),
  ".gemini",
  "config",
  "plugins",
  "intent-bridge-data",
);

function expandHome(rawPath: string): string {
  if (rawPath === "~") {
    return os.homedir();
  }
  if (rawPath.startsWith("~/")) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

function parseDataDirArg(argv: string[]): string {
  for (const arg of argv) {
    if (arg.startsWith("--data-dir=")) {
      const value = arg.slice("--data-dir=".length).trim();
      if (value.length > 0) {
        return path.resolve(expandHome(value));
      }
    }
  }
  return DEFAULT_DATA_DIR;
}

async function main(): Promise<void> {
  const dataDir = parseDataDirArg(process.argv.slice(2));
  const { server, dispose } = createIntentBridgeServer({ dataDir });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(`intent-bridge received ${signal}, shutting down.`);
    dispose();
    void server.close().finally(() => {
      process.exit(0);
    });
  };

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("exit", () => {
    dispose();
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err: unknown) => {
  console.error("intent-bridge server fatal error:", err);
  process.exit(1);
});
