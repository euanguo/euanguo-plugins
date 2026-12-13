export type MarkdownBlock =
  | { readonly type: "heading"; readonly level: 1 | 2 | 3; readonly text: string }
  | { readonly type: "paragraph"; readonly text: string }
  | { readonly type: "list"; readonly ordered: boolean; readonly items: readonly string[] }
  | { readonly type: "code"; readonly language: string; readonly code: string };

export type InlineToken =
  | { readonly type: "text"; readonly value: string }
  | { readonly type: "strong"; readonly value: string }
  | { readonly type: "em"; readonly value: string }
  | { readonly type: "code"; readonly value: string }
  | { readonly type: "link"; readonly label: string; readonly href: string };

/**
 * Parse lightweight Markdown blocks cleanly in pure TS without HTML injection.
 */
export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const normalized = raw.replace(/\r\n/gu, "\n").trim();
  if (!normalized) return [];

  const lines = normalized.split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length && (lines[i] ?? "").trim().startsWith("```")) {
        i += 1;
      }
      blocks.push({
        type: "code",
        language: lang,
        code: codeLines.join("\n"),
      });
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/u);
    if (headingMatch?.[1] && headingMatch[2]) {
      const level = Math.min(3, headingMatch[1].length) as 1 | 2 | 3;
      blocks.push({
        type: "heading",
        level,
        text: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    const isUnordered = /^[-*•]\s+/u.test(trimmed);
    const isOrdered = /^\d+\.\s+/u.test(trimmed);
    if (isUnordered || isOrdered) {
      const ordered = isOrdered;
      const items: string[] = [];
      while (i < lines.length) {
        const curr = (lines[i] ?? "").trim();
        const match = ordered
          ? curr.match(/^\d+\.\s+(.+)$/u)
          : curr.match(/^[-*•]\s+(.+)$/u);
        if (!match?.[1]) break;
        items.push(match[1].trim());
        i += 1;
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const curr = lines[i] ?? "";
      const currTrim = curr.trim();
      if (
        !currTrim ||
        currTrim.startsWith("```") ||
        /^#{1,3}\s+/u.test(currTrim) ||
        /^[-*•]\s+/u.test(currTrim) ||
        /^\d+\.\s+/u.test(currTrim)
      ) {
        break;
      }
      paraLines.push(curr);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({
        type: "paragraph",
        text: paraLines.join("\n"),
      });
    }
  }

  return blocks;
}

const INLINE_PATTERN =
  /(`[^`]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>()]+[^\s<>().,;!?])/gu;

export function parseInlineTokens(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(INLINE_PATTERN)) {
    const idx = match.index ?? 0;
    const raw = match[0];
    if (idx > lastIndex) {
      tokens.push({ type: "text", value: text.slice(lastIndex, idx) });
    }

    if (raw.startsWith("`") && raw.endsWith("`") && raw.length >= 2) {
      tokens.push({ type: "code", value: raw.slice(1, -1) });
    } else if (raw.startsWith("**") && raw.endsWith("**") && raw.length >= 4) {
      tokens.push({ type: "strong", value: raw.slice(2, -2) });
    } else if (raw.startsWith("*") && raw.endsWith("*") && raw.length >= 2) {
      tokens.push({ type: "em", value: raw.slice(1, -1) });
    } else if (raw.startsWith("[")) {
      const linkMatch = raw.match(/^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)$/u);
      if (linkMatch?.[1] && linkMatch[2]) {
        tokens.push({
          type: "link",
          label: linkMatch[1],
          href: linkMatch[2],
        });
      } else {
        tokens.push({ type: "text", value: raw });
      }
    } else if (raw.startsWith("http://") || raw.startsWith("https://")) {
      tokens.push({ type: "link", label: raw, href: raw });
    } else {
      tokens.push({ type: "text", value: raw });
    }

    lastIndex = idx + raw.length;
  }

  if (lastIndex < text.length) {
    tokens.push({ type: "text", value: text.slice(lastIndex) });
  }
  return tokens;
}

/**
 * Strip Markdown punctuation for clean single-line sidebar previews.
 */
export function stripMarkdownForPreview(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/\*([^*]+)\*/gu, "$1")
    .replace(/^#{1,6}\s+/gmu, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
}
