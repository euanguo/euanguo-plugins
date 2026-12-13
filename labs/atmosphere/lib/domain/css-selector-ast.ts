import {
  isCommentNode,
  isFunctionNode,
  isSimpleBlockNode,
  isWhitespaceNode,
  parseCommaSeparatedListOfComponentValues,
  stringify,
  type ComponentValue,
  type FunctionNode,
} from "@csstools/css-parser-algorithms";
import { tokenize } from "@csstools/css-tokenizer";

const STACKED_ROOF_TARGET =
  "[data-app-composer]:has(> :not([data-follow-up-composer-anchor]) > :not(:empty), > section:not(:empty))";
const CLEAN_ROOF_TARGET =
  "[data-app-composer]:not(:has(> :not([data-follow-up-composer-anchor]) > :not(:empty), > section:not(:empty))) [data-promptbox]";
const ROOT_ROOF_TARGET = "[data-new-thread-footer] [data-promptbox]";

const T3_COMPOSER_ROOF_TARGET_RE =
  /\[data-chat-composer-form\]|\[data-chat-composer-surface(?:\s*=\s*["']?true["']?)?\]|\[data-slot\s*=\s*["']?composer-(?:host|shell)["']?\]/i;

const T3_TRAILING_PSEUDO_RE = /(::?(?:before|after))(?:\s|$)/i;

export function extractComposerPseudoKey(selectorText: string): string | null {
  const pseudoMatch = selectorText.match(T3_TRAILING_PSEUDO_RE);
  if (!pseudoMatch?.[1]) return null;
  const pseudo = pseudoMatch[1].replace(/^::?/, "::").toLowerCase();
  const targetMatch = selectorText.match(T3_COMPOSER_ROOF_TARGET_RE);
  if (!targetMatch?.[0]) return null;
  const token = targetMatch[0].toLowerCase();
  if (token.includes("composer-form")) return `form${pseudo}`;
  if (token.includes("composer-surface")) return `surface${pseudo}`;
  if (token.includes("composer-host")) return `host${pseudo}`;
  if (token.includes("composer-shell")) return `shell${pseudo}`;
  return null;
}

function replaceComposerPseudoHost(selectorText: string, replacement: string): string {
  return selectorText.replace(T3_COMPOSER_ROOF_TARGET_RE, replacement);
}

const T3_SELECTOR_MAP: readonly (readonly [RegExp, string])[] = [
  [
    /:has\(\.chat-markdown\[data-streaming\]\s*(?:,\s*\.live-tool-shine)?\)/gi,
    ':root[data-atmosphere-agent="streaming"]',
  ],
  [
    /\.chat-markdown\[data-streaming\]/gi,
    ':root[data-atmosphere-agent="streaming"] [data-message-role="assistant"]:last-of-type [data-markdown-preview]',
  ],
  [/\[data-streaming(?:=[^\]]+)?\]/gi, ':root[data-atmosphere-agent="streaming"]'],
  [
    /\[data-workspace-area\s*=\s*["']?conversation["']?\]/gi,
    "div:has(> [data-page-scroll-viewport])",
  ],
  [/\[data-chat-canvas\]/gi, "div:has(> [data-page-scroll-viewport])"],
  [/\[data-chat-column\]/gi, "[data-page-scroll-viewport] > div"],
  [/\.messages-timeline-scroll\b/g, "[data-page-scroll-viewport].thread-scrollbar"],
  [/\[data-slot\s*=\s*["']?sidebar-inner["']?\]/gi, '[data-sidebar="sidebar"]'],
  [/\[data-slot\s*=\s*["']?sidebar-inset["']?\]/gi, '[data-sidebar="inset"]'],
  [/\[data-slot\s*=\s*["']?sidebar-gap["']?\]/gi, '[data-sidebar="gap"]'],
  [/\[data-slot\s*=\s*["']?sidebar["']?\]/gi, '[data-sidebar="sidebar"]'],
  [
    /\[data-slot\s*=\s*["']?composer-context-strip["']?\]/gi,
    "[data-promptbox-shell] > [data-follow-up-composer-anchor] > :not([data-promptbox])",
  ],
  [
    /\[data-slot\s*=\s*["']?composer-host["']?\]\s+\[data-chat-composer-main-surface\]/gi,
    "[data-promptbox]",
  ],
  [
    /\[data-chat-composer-surface(?:\s*=\s*["']?true["']?)?\]/gi,
    "[data-promptbox]",
  ],
  [/\[data-chat-composer-main-surface\]/gi, "[data-promptbox]"],
  [/\[data-slot\s*=\s*["']?composer-shell["']?\]/gi, "[data-promptbox]"],
  [/\[data-slot\s*=\s*["']?composer-host["']?\]/gi, "[data-promptbox]"],
  [/\.composer-tiptap\b/g, "[data-promptbox-editor-content]"],
  [/\[data-slot\s*=\s*["']?textarea["']?\]/gi, "[data-promptbox] textarea"],
  [/\[data-user-message-bubble\]/gi, '[data-message-role="user"]'],
  [/\.chat-markdown-codeblock\b/g, ".bb-code-highlight"],
  [/\.chat-markdown\b/g, "[data-markdown-preview]"],
  [/\[data-chat-header\]/gi, '[data-testid="app-page-header-content-row"]'],
  [/\[data-sidebar-row(?:=[^\]]+)?\]/gi, '[data-bb-plugin="thread-list"] a'],
  [/\[data-thread-item(?:=[^\]]+)?\]/gi, '[data-bb-plugin="thread-list"] a'],
  [/\[data-slot\s*=\s*["']?menu-popup["']?\]/gi, "[data-radix-menu-content]"],
  [
    /\[data-slot\s*=\s*["']?(?:select-popup|popover-popup|combobox-popup|autocomplete-popup)["']?\]/gi,
    '[data-radix-popper-content-wrapper] > :where([role="listbox"], :not([role]))',
  ],
  [
    /\[data-slot\s*=\s*["']?dialog-popup["']?\]/gi,
    '[data-bb-portaled-overlay][role="dialog"]',
  ],
  [
    /\[data-slot\s*=\s*["']?alert-dialog-popup["']?\]/gi,
    '[data-bb-portaled-overlay][role="alertdialog"]',
  ],
  [/\[data-slot\s*=\s*["']?tooltip-popup["']?\]/gi, '[role="tooltip"]'],
  [
    /\[data-slot\s*=\s*["']?command-dialog-popup["']?\]/gi,
    '[data-testid="command-palette"]',
  ],
  [
    /\[data-slot\s*=\s*["']?scroll-area-scrollbar["']?\]/gi,
    ".thread-scrollbar::-webkit-scrollbar",
  ],
  [
    /\[data-slot\s*=\s*["']?scroll-area-thumb["']?\]/gi,
    ".thread-scrollbar::-webkit-scrollbar-thumb",
  ],
];

const RESIDUAL_UNSUPPORTED_T3_RE =
  /\[data-(?:(?:slot|composer-(?:banner|shoulder|effort|permissions|stash)|chat-composer-|chat-provider-|draft-project-|model-picker-|effort-level|timeline-row-|thread-details-|thread-terminal-|settings-page-)[^\]]*|(?:starting-style|ending-style|popup-open|highlighted|pressed|selected|side|align|open|panel-state)(?=[\s=\]]))\]/gi;

const SELECTOR_FN_PARENTS = new Set(["is", "where", "has", "not"]);

function serializeNodes(nodes: ComponentValue[]): string {
  return stringify([nodes]).trim();
}

function collectUnsupportedTokens(text: string, unsupportedSet: Set<string>): boolean {
  const residuals = text.match(RESIDUAL_UNSUPPORTED_T3_RE);
  if (!residuals || residuals.length === 0) return false;
  for (const r of residuals) unsupportedSet.add(r);
  return true;
}

function mapFlatSelectorFragment(raw: string): string {
  let next = raw;
  for (const [pattern, replacement] of T3_SELECTOR_MAP) {
    next = next.replace(pattern, replacement);
  }
  return next.replace(/\[data-promptbox\]\s+\[data-promptbox\]/g, "[data-promptbox]");
}

/**
 * Translates a functional selector argument list (`:is(...)`, `:where(...)`, `:has(...)`, `:not(...)`).
 * For positive unions (`:is`, `:where`, `:has`), keeps valid branches even when sibling T3-only
 * attributes (e.g. `[data-slot="button"]` alongside `[role="option"]`) are unsupported.
 */
function translateFunctionalSelector(
  fnNode: FunctionNode,
  unsupportedSet: Set<string>,
): string | null {
  const fnName = fnNode.getName().toLowerCase();
  const argTokens = fnNode.value.flatMap((child) => child.tokens());
  const rawArg = serializeNodes(fnNode.value);

  // Fast-path well-known compound `:has(.chat-markdown[data-streaming]...)`.
  const colonFn = `:${fnName}(${rawArg})`;
  const preMappedWhole = mapFlatSelectorFragment(colonFn);
  if (preMappedWhole !== colonFn && !RESIDUAL_UNSUPPORTED_T3_RE.test(preMappedWhole)) {
    return preMappedWhole;
  }

  const branchLists = parseCommaSeparatedListOfComponentValues(argTokens);
  const keptBranches: string[] = [];
  let hadUnsupportedBranch = false;

  for (const branch of branchLists) {
    const translated = translateSingleComplexSelector(branch, unsupportedSet, new Set(), false);
    if (translated === null) {
      hadUnsupportedBranch = true;
      continue;
    }
    keptBranches.push(...translated);
  }

  if (fnName === "not" && hadUnsupportedBranch) {
    return null;
  }
  if (keptBranches.length === 0) {
    return null;
  }
  return `:${fnName}(${keptBranches.join(", ")})`;
}

/**
 * Reconstructs one complex selector branch with nested functional pseudo support and
 * expands `[data-chat-composer-form]::before|::after` onto BB's outer stack host
 * (`[data-app-composer]` & `[data-new-thread-footer]`) so snowdrift/particles never split mid-stack.
 */
function translateSingleComplexSelector(
  nodes: ComponentValue[],
  unsupportedSet: Set<string>,
  roofPseudoKeys: ReadonlySet<string>,
  allowComposerSplit: boolean,
): string[] | null {
  const meaningful = nodes.filter((n) => !isCommentNode(n));
  if (meaningful.length === 0) return null;

  let out = "";
  for (let i = 0; i < meaningful.length; i += 1) {
    const node = meaningful[i]!;
    const nextNode = meaningful[i + 1];

    // Pair `TokenNode(":")` + `FunctionNode("is"|"where"|"has"|"not")` atomically so replacements
    // like `:has(.chat-markdown[data-streaming])` -> `:root[...]` never produce `::root`.
    if (
      node.toString() === ":" &&
      nextNode &&
      isFunctionNode(nextNode) &&
      SELECTOR_FN_PARENTS.has(nextNode.getName().toLowerCase())
    ) {
      const translatedFn = translateFunctionalSelector(nextNode, unsupportedSet);
      if (translatedFn === null) return null;
      out += translatedFn;
      i += 1;
      continue;
    }
    if (isWhitespaceNode(node)) {
      out += " ";
      continue;
    }
    if (isSimpleBlockNode(node)) {
      out += serializeNodes([node]);
      continue;
    }
    out += node.toString();
  }

  const normalized = out.replace(/\s+/g, " ").trim();
  if (!normalized) return null;

  const variants: string[] = [];
  const pseudoKey = allowComposerSplit ? extractComposerPseudoKey(normalized) : null;
  if (pseudoKey && roofPseudoKeys.has(pseudoKey)) {
    variants.push(
      replaceComposerPseudoHost(normalized, STACKED_ROOF_TARGET),
      replaceComposerPseudoHost(normalized, CLEAN_ROOF_TARGET),
      replaceComposerPseudoHost(normalized, ROOT_ROOF_TARGET),
    );
  } else {
    variants.push(normalized.replace(/\[data-chat-composer-form\]/gi, "[data-promptbox]"));
  }

  const finalVariants: string[] = [];
  for (const variant of variants) {
    const mapped = mapFlatSelectorFragment(variant);
    if (collectUnsupportedTokens(mapped, unsupportedSet)) {
      continue;
    }
    finalVariants.push(mapped);
  }

  return finalVariants.length > 0 ? finalVariants : null;
}

export function translateT3SelectorPreludeAst(
  preludeTokens: ReturnType<typeof tokenize>,
  unsupportedSet: Set<string>,
  hasOuterNesting = false,
  roofPseudoKeys: ReadonlySet<string> = new Set(),
): string[] {
  const groups = parseCommaSeparatedListOfComponentValues(preludeTokens);
  const translated: string[] = [];
  for (const group of groups) {
    const branches = translateSingleComplexSelector(
      group,
      unsupportedSet,
      roofPseudoKeys,
      true,
    );
    if (!branches) continue;
    for (const branch of branches) {
      if (hasOuterNesting && !branch.includes("&") && !branch.startsWith(":")) {
        translated.push(branch);
      } else {
        translated.push(branch);
      }
    }
  }
  return [...new Set(translated)];
}

const STACKED_ROOF_PREFIX = "[data-app-composer]:has(";

function extractSymmetricEdgePx(decls: readonly string[]): number | null {
  let leftPx: number | null = null;
  let rightPx: number | null = null;
  for (const decl of decls) {
    const lm = decl.match(/^left\s*:\s*(\d+(?:\.\d+)?)px\b/i);
    if (lm?.[1]) leftPx = Number.parseFloat(lm[1]);
    const rm = decl.match(/^right\s*:\s*(\d+(?:\.\d+)?)px\b/i);
    if (rm?.[1]) rightPx = Number.parseFloat(rm[1]);
  }
  if (leftPx === null || rightPx === null) return null;
  if (Math.abs(leftPx - rightPx) > 1 || leftPx < 6 || leftPx > 14) return null;
  return leftPx;
}

function rewriteEdgeInsetDecls(decls: readonly string[], nextPx: number): string[] {
  const val = `${nextPx}px`;
  return decls.map((decl) => {
    if (/^(left|right)\s*:/i.test(decl)) {
      return decl.replace(/^((?:left|right)\s*:\s*)\d+(?:\.\d+)?px\b/i, `$1${val}`);
    }
    return decl;
  });
}

/**
 * Calibrates symmetric small-inset (`6..14px`) top-rim ornaments (like Antigravity Winter snowdrift)
 * separately for BB's `8px`-radius stacked banner host vs `16px`-radius bordered `[data-promptbox]`.
 */
export function splitCalibratedRoofRules(
  selectors: readonly string[],
  declarations: readonly string[],
): Array<{ selectors: string[]; declarations: string[] }> | null {
  const insetPx = extractSymmetricEdgePx(declarations);
  if (insetPx === null) return null;

  const stackedSels = selectors.filter((s) => s.includes(STACKED_ROOF_PREFIX));
  const boxSels = selectors.filter((s) => !s.includes(STACKED_ROOF_PREFIX));
  if (stackedSels.length === 0 || boxSels.length === 0) return null;

  const stackedInset = Math.max(2, Math.round((insetPx - 7) * 10) / 10);
  const boxInset = Math.max(4, Math.round((insetPx - 2) * 10) / 10);
  return [
    { selectors: stackedSels, declarations: rewriteEdgeInsetDecls(declarations, stackedInset) },
    { selectors: boxSels, declarations: rewriteEdgeInsetDecls(declarations, boxInset) },
  ];
}
