import { useCallback, useEffect, useState } from "react";
import {
  useApp,
  useHostStyles,
  type App as McpApp,
} from "@modelcontextprotocol/ext-apps/react";

interface CallbackRecord {
  note: string;
  receivedAt: string;
}

interface SpikeStatus {
  hasLsAddress: boolean;
  hasCsrfToken: boolean;
  lastCallback: CallbackRecord | null;
  expectedTokenSet?: boolean;
}

interface SpikePrepareResult {
  token: string;
  promptText: string;
  hasLsAddress: boolean;
  hasCsrfToken: boolean;
}

function asStatus(raw: unknown): SpikeStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.hasLsAddress !== "boolean" ||
    typeof obj.hasCsrfToken !== "boolean"
  ) {
    return null;
  }
  const cb = obj.lastCallback;
  const lastCallback: CallbackRecord | null =
    cb &&
    typeof cb === "object" &&
    typeof (cb as Record<string, unknown>).note === "string" &&
    typeof (cb as Record<string, unknown>).receivedAt === "string"
      ? {
          note: (cb as Record<string, unknown>).note as string,
          receivedAt: (cb as Record<string, unknown>).receivedAt as string,
        }
      : null;
  return {
    hasLsAddress: obj.hasLsAddress,
    hasCsrfToken: obj.hasCsrfToken,
    lastCallback,
    expectedTokenSet:
      typeof obj.expectedTokenSet === "boolean"
        ? obj.expectedTokenSet
        : undefined,
  };
}

function extractConversationId(result: Record<string, unknown>): string | null {
  const meta = result._meta;
  if (!meta || typeof meta !== "object") return null;
  const agyMeta = (meta as Record<string, unknown>)[
    "com.google.antigravity/message"
  ];
  if (!agyMeta || typeof agyMeta !== "object") return null;
  const id = (agyMeta as Record<string, unknown>).conversationId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

function StatusRow({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "ok" | "warn" | "neutral";
}) {
  const color =
    tone === "ok"
      ? "var(--color-text-success, #15803d)"
      : tone === "warn"
        ? "var(--color-text-warning, #b45309)"
        : "var(--color-text-primary, #1f1f1f)";
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        padding: "8px 10px",
        borderRadius: 6,
        background: "var(--color-background-secondary, rgba(128,128,128,0.1))",
        border: "1px solid var(--color-border-primary, rgba(128,128,128,0.2))",
        gap: 12,
      }}
    >
      <span
        style={{
          fontSize: 12,
          color: "var(--color-text-secondary, #666)",
        }}
      >
        {label}
      </span>
      <span
        style={{
          fontSize: 12,
          fontWeight: 600,
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          color,
        }}
      >
        {value}
      </span>
    </div>
  );
}

export function App() {
  const [status, setStatus] = useState<SpikeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<string>("Idle. Waiting for spike run.");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [appError, setAppError] = useState<string | null>(null);

  const { app, isConnected, error } = useApp({
    appInfo: { name: "Intent Bridge Spike", version: "0.1.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolresult = (result) => {
        const parsed = asStatus(result.structuredContent);
        if (parsed) setStatus(parsed);
      };
      createdApp.onerror = (err) => {
        setAppError(err.message);
      };
    },
  });

  useHostStyles(app, app?.getHostContext());

  const refreshStatus = useCallback(async (client: McpApp) => {
    try {
      const res = await client.callServerTool({
        name: "spike_status",
        arguments: {},
      });
      const parsed = asStatus(res.structuredContent);
      if (parsed) setStatus(parsed);
    } catch (err) {
      setAppError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (!app || !isConnected) return;
    void refreshStatus(app);
    const id = window.setInterval(() => {
      void refreshStatus(app);
    }, 1500);
    return () => window.clearInterval(id);
  }, [app, isConnected, refreshStatus]);

  const runSpike = useCallback(async () => {
    if (!app) return;
    setBusy(true);
    setAppError(null);
    setConversationId(null);
    setLog("Preparing one-time spike token...");
    try {
      const prep = await app.callServerTool({
        name: "spike_prepare",
        arguments: {},
      });
      if (prep.isError) {
        setLog("spike_prepare returned an error.");
        return;
      }
      const data = prep.structuredContent as unknown as SpikePrepareResult;
      if (!data?.promptText) {
        setLog("spike_prepare did not return promptText.");
        return;
      }
      setStatus((prev) => ({
        hasLsAddress: data.hasLsAddress,
        hasCsrfToken: data.hasCsrfToken,
        lastCallback: prev?.lastCallback ?? null,
        expectedTokenSet: true,
      }));
      setLog("Sending target:'new' message to host...");

      const messageParams = {
        role: "user" as const,
        content: [{ type: "text" as const, text: data.promptText }],
        _meta: {
          "com.google.antigravity/message": { target: "new" },
        },
      } as unknown as Parameters<McpApp["sendMessage"]>[0];

      const sendResult = await app.sendMessage(messageParams);
      if (sendResult.isError) {
        setLog("Host rejected sendMessage (isError: true).");
        return;
      }
      const convId = extractConversationId(sendResult);
      setConversationId(convId);
      setLog(
        convId
          ? `Sent target:'new' conversation (${convId}). Waiting for spike_record callback...`
          : "Sent target:'new' message. Waiting for spike_record callback...",
      );
      await refreshStatus(app);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAppError(msg);
      setLog(`Spike failed: ${msg}`);
    } finally {
      setBusy(false);
    }
  }, [app, refreshStatus]);

  const hostCaps = isConnected ? app?.getHostCapabilities() : undefined;
  const hostContext = isConnected ? app?.getHostContext() : undefined;
  const canSendMessage = Boolean(hostCaps?.message);
  const canCallTools = Boolean(hostCaps?.serverTools);

  return (
    <div
      style={{
        minHeight: "100vh",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 16,
        gap: 16,
        background: "var(--color-background-primary, #111318)",
        color: "var(--color-text-primary, #f1f5f9)",
        fontFamily: "var(--font-sans, system-ui, -apple-system, sans-serif)",
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <header style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: -0.2 }}>
            Intent Bridge — Host Spike
          </div>
          <div
            style={{
              fontSize: 12,
              color: "var(--color-text-secondary, #94a3b8)",
            }}
          >
            Validates `target: &quot;new&quot;` callback delivery, env boolean
            presence, and `hideFloatingComposer`.
          </div>
        </header>

        {error && (
          <div
            style={{
              padding: 10,
              borderRadius: 6,
              background: "var(--color-background-danger, rgba(220,38,38,0.15))",
              color: "var(--color-text-danger, #fca5a5)",
              fontSize: 12,
            }}
          >
            Connection error: {error.message}
          </div>
        )}

        {appError && (
          <div
            style={{
              padding: 10,
              borderRadius: 6,
              background: "var(--color-background-danger, rgba(220,38,38,0.15))",
              color: "var(--color-text-danger, #fca5a5)",
              fontSize: 12,
            }}
          >
            Error: {appError}
          </div>
        )}

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            disabled={!isConnected || busy || !canSendMessage || !canCallTools}
            onClick={() => void runSpike()}
            style={{
              padding: "9px 14px",
              borderRadius: 6,
              border: "none",
              cursor:
                !isConnected || busy || !canSendMessage || !canCallTools
                  ? "not-allowed"
                  : "pointer",
              background:
                !isConnected || busy || !canSendMessage || !canCallTools
                  ? "var(--color-background-disabled, #475569)"
                  : "#2563EB",
              color: "#ffffff",
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            {busy ? "Running Spike..." : "Run Spike: send target: 'new'"}
          </button>

          <button
            type="button"
            disabled={!isConnected || !canCallTools}
            onClick={() => {
              if (app) void refreshStatus(app);
            }}
            style={{
              padding: "9px 12px",
              borderRadius: 6,
              border: "1px solid var(--color-border-primary, rgba(148,163,184,0.35))",
              background: "transparent",
              color: "var(--color-text-primary, #f1f5f9)",
              fontSize: 12,
              cursor: !isConnected || !canCallTools ? "not-allowed" : "pointer",
            }}
          >
            Refresh Status
          </button>
        </div>

        {isConnected && !canSendMessage && (
          <div
            style={{
              fontSize: 12,
              padding: 8,
              borderRadius: 6,
              background:
                "var(--color-background-warning, rgba(217,119,6,0.15))",
              color: "var(--color-text-warning, #fcd34d)",
            }}
          >
            This view does not expose the `message` capability (open from the
            side pane `+` menu inside a project conversation to run the spike).
          </div>
        )}

        <section style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              textTransform: "uppercase",
              letterSpacing: 0.6,
              color: "var(--color-text-secondary, #94a3b8)",
            }}
          >
            Server Process Environment (booleans only)
          </div>
          <StatusRow
            label="hasLsAddress (ANTIGRAVITY_LS_ADDRESS)"
            value={status ? String(status.hasLsAddress) : "loading..."}
            tone={status?.hasLsAddress ? "ok" : "warn"}
          />
          <StatusRow
            label="hasCsrfToken (ANTIGRAVITY_CSRF_TOKEN)"
            value={status ? String(status.hasCsrfToken) : "loading..."}
            tone={status?.hasCsrfToken ? "ok" : "warn"}
          />
          <StatusRow
            label="expectedTokenSet"
            value={
              status?.expectedTokenSet === undefined
                ? "unknown"
                : String(status.expectedTokenSet)
            }
            tone="neutral"
          />
        </section>

        <section style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              textTransform: "uppercase",
              letterSpacing: 0.6,
              color: "var(--color-text-secondary, #94a3b8)",
            }}
          >
            Callback Result
          </div>
          <StatusRow
            label="Last Callback Note"
            value={status?.lastCallback?.note ?? "none yet"}
            tone={status?.lastCallback ? "ok" : "neutral"}
          />
          <StatusRow
            label="Received At"
            value={status?.lastCallback?.receivedAt ?? "waiting..."}
            tone={status?.lastCallback ? "ok" : "neutral"}
          />
          {conversationId && (
            <StatusRow
              label="Spawned Conversation ID"
              value={conversationId}
              tone="neutral"
            />
          )}
        </section>

        <section
          style={{
            padding: 10,
            borderRadius: 6,
            background:
              "var(--color-background-secondary, rgba(128,128,128,0.1))",
            fontSize: 12,
            color: "var(--color-text-secondary, #cbd5e1)",
            wordBreak: "break-word",
          }}
        >
          {log}
        </section>
      </div>

      <footer
        style={{
          paddingTop: 10,
          borderTop: "1px solid var(--color-border-primary, rgba(148,163,184,0.2))",
          display: "flex",
          justifyContent: "space-between",
          fontSize: 11,
          color: "var(--color-text-secondary, #94a3b8)",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <span>
          Connected: {String(isConnected)} · theme:{" "}
          {hostContext?.theme ?? "unknown"} · message:{" "}
          {String(canSendMessage)} · tools: {String(canCallTools)}
        </span>
        <span>Bottom edge sentinel (hideFloatingComposer check)</span>
      </footer>
    </div>
  );
}
