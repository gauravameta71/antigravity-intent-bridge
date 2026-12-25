import type { ReactNode } from "react";

/**
 * Lightweight, XSS-safe Markdown-to-React renderer for the Ready Prompt preview.
 * Renders headings, bullet/numbered lists, code blocks, paragraphs, bold, italic,
 * and inline code cleanly with zero raw `#`, `###`, `**`, or backtick clutter.
 */

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Matches: `code`, **bold**, __bold__, or *italic*
  const tokenRe = /(`[^`]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code key={key} className="ib-md-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (
      (token.startsWith("**") && token.endsWith("**")) ||
      (token.startsWith("__") && token.endsWith("__"))
    ) {
      nodes.push(
        <strong key={key} className="ib-md-strong">
          {renderInline(token.slice(2, -2), `${key}-b`)}
        </strong>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(
        <em key={key} className="ib-md-em">
          {token.slice(1, -1)}
        </em>,
      );
    } else {
      nodes.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export interface PromptPreviewProps {
  markdown: string;
}

export function PromptPreview({ markdown }: PromptPreviewProps) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockIdx = 0;

  while (i < lines.length) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1; // skip closing fence
      blocks.push(
        <pre key={`code-${blockIdx++}`} className="ib-md-pre">
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    // Horizontal rule
    if (/^[-*_]{3,}$/.test(trimmed)) {
      blocks.push(<div key={`hr-${blockIdx++}`} className="ib-md-hr" />);
      i += 1;
      continue;
    }

    // Headings (#, ##, ###, ####)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const content = headingMatch[2]!.replace(/\s+#+$/, "").trim();
      const key = `h-${blockIdx++}`;
      const cls =
        level === 1
          ? "ib-md-h1"
          : level === 2
            ? "ib-md-h2"
            : "ib-md-h3";
      blocks.push(
        <div key={key} className={cls}>
          {renderInline(content, key)}
        </div>,
      );
      i += 1;
      continue;
    }

    // Unordered list (- or *)
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: ReactNode[] = [];
      const listKey = `ul-${blockIdx++}`;
      while (i < lines.length) {
        const line = lines[i] ?? "";
        const m = line.match(/^(\s*)[-*•]\s+(.+)$/);
        if (!m) break;
        const indent = m[1]!.length >= 2;
        const itemKey = `${listKey}-${items.length}`;
        items.push(
          <li
            key={itemKey}
            className={indent ? "ib-md-li ib-md-li--nested" : "ib-md-li"}
          >
            {renderInline(m[2]!.trim(), itemKey)}
          </li>,
        );
        i += 1;
      }
      blocks.push(
        <ul key={listKey} className="ib-md-ul">
          {items}
        </ul>,
      );
      continue;
    }

    // Ordered list (1. 2. 3.)
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: ReactNode[] = [];
      const listKey = `ol-${blockIdx++}`;
      while (i < lines.length) {
        const line = lines[i] ?? "";
        const m = line.match(/^(\s*)\d+[.)]\s+(.+)$/);
        if (!m) break;
        const itemKey = `${listKey}-${items.length}`;
        items.push(
          <li key={itemKey} className="ib-md-li">
            {renderInline(m[2]!.trim(), itemKey)}
          </li>,
        );
        i += 1;
      }
      blocks.push(
        <ol key={listKey} className="ib-md-ol">
          {items}
        </ol>,
      );
      continue;
    }

    // Paragraph (coalesce consecutive plain lines)
    const paraLines: string[] = [trimmed];
    i += 1;
    while (i < lines.length) {
      const next = (lines[i] ?? "").trim();
      if (
        !next ||
        next.startsWith("```") ||
        /^#{1,4}\s+/.test(next) ||
        /^[-*•]\s+/.test(next) ||
        /^\d+[.)]\s+/.test(next) ||
        /^[-*_]{3,}$/.test(next)
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    const pKey = `p-${blockIdx++}`;
    blocks.push(
      <p key={pKey} className="ib-md-p">
        {renderInline(paraLines.join(" "), pKey)}
      </p>,
    );
  }

  return <div className="ib-prompt-preview">{blocks}</div>;
}
