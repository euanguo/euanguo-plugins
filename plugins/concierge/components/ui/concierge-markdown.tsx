import { Fragment } from "react";
import {
  type InlineToken,
  parseInlineTokens,
  parseMarkdownBlocks,
} from "../../lib/domain/markdown-inline.ts";

function InlineRun({
  text,
  keyPrefix,
  depth = 0,
}: {
  text: string;
  keyPrefix: string;
  depth?: number;
}) {
  const tokens: InlineToken[] = parseInlineTokens(text);
  const seen = new Map<string, number>();
  return (
    <>
      {tokens.map((tok) => {
        const sig = `${tok.type}:${tok.type === "link" ? tok.href : tok.value.slice(0, 16)}`;
        const count = seen.get(sig) ?? 0;
        seen.set(sig, count + 1);
        const key = `${keyPrefix}-${sig}-${count}`;
        switch (tok.type) {
          case "strong":
            return (
              <strong key={key} className="font-semibold text-foreground">
                {depth < 2 ? (
                  <InlineRun
                    text={tok.value}
                    keyPrefix={`${key}-s`}
                    depth={depth + 1}
                  />
                ) : (
                  tok.value
                )}
              </strong>
            );
          case "em":
            return (
              <em key={key} className="italic">
                {tok.value}
              </em>
            );
          case "code":
            return (
              <code
                key={key}
                className="rounded bg-muted px-1 py-0.5 font-mono text-[12px] text-foreground"
              >
                {tok.value}
              </code>
            );
          case "link":
            return (
              <a
                key={key}
                href={tok.href}
                target="_blank"
                rel="noopener noreferrer"
                className="underline decoration-muted-foreground/60 underline-offset-2 hover:text-primary"
              >
                {tok.label}
              </a>
            );
          default:
            return <Fragment key={key}>{tok.value}</Fragment>;
        }
      })}
    </>
  );
}

export function ConciergeMarkdown({
  text,
  className = "space-y-1.5 text-sm leading-relaxed",
}: {
  text: string;
  className?: string;
}) {
  const blocks = parseMarkdownBlocks(text);
  if (blocks.length === 0) {
    return null;
  }

  const seenBlocks = new Map<string, number>();

  return (
    <div className={className}>
      {blocks.map((block) => {
        const sig =
          block.type === "list"
            ? `list:${block.ordered ? "o" : "u"}:${block.items[0]?.slice(0, 16) ?? ""}`
            : block.type === "code"
              ? `code:${block.language}:${block.code.slice(0, 16)}`
              : `${block.type}:${block.text.slice(0, 16)}`;
        const blockOccurrence = seenBlocks.get(sig) ?? 0;
        seenBlocks.set(sig, blockOccurrence + 1);
        const key = `b-${sig}-${blockOccurrence}`;
        if (block.type === "code") {
          return (
            <pre
              key={key}
              className="overflow-x-auto rounded-lg border border-border/70 bg-muted/50 px-3 py-2 font-mono text-[12px] leading-snug text-foreground"
            >
              <code>{block.code}</code>
            </pre>
          );
        }
        if (block.type === "heading") {
          return (
            <p
              key={key}
              className={
                block.level === 1
                  ? "font-semibold text-foreground"
                  : "font-medium text-foreground"
              }
            >
              <InlineRun text={block.text} keyPrefix={key} />
            </p>
          );
        }
        if (block.type === "list") {
          const ListTag = block.ordered ? "ol" : "ul";
          const seenItems = new Map<string, number>();
          return (
            <ListTag
              key={key}
              className={
                block.ordered
                  ? "list-decimal space-y-1 pl-5"
                  : "list-disc space-y-1 pl-5"
              }
            >
              {block.items.map((item) => {
                const itemCount = seenItems.get(item) ?? 0;
                seenItems.set(item, itemCount + 1);
                const itemKey = `${key}-i-${item.slice(0, 20)}-${itemCount}`;
                return (
                  <li key={itemKey} className="break-words">
                    <InlineRun text={item} keyPrefix={itemKey} />
                  </li>
                );
              })}
            </ListTag>
          );
        }
        return (
          <p key={key} className="whitespace-pre-wrap break-words">
            <InlineRun text={block.text} keyPrefix={key} />
          </p>
        );
      })}
    </div>
  );
}
