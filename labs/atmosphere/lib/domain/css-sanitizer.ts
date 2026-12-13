import {
  isCommentNode,
  isFunctionNode,
  isSimpleBlockNode,
  isTokenNode,
  isWhitespaceNode,
  parseListOfComponentValues,
  stringify,
  type ComponentValue,
} from "@csstools/css-parser-algorithms";
import {
  isTokenAtKeyword,
  isTokenString,
  isTokenURL,
  tokenize,
  TokenType,
  type CSSToken,
} from "@csstools/css-tokenizer";
import { MAX_TRANSLATED_CSS_BYTES } from "../constants.ts";
import {
  extractComposerPseudoKey,
  splitCalibratedRoofRules,
  translateT3SelectorPreludeAst,
} from "./css-selector-ast.ts";

export interface CssSanitizeResult {
  readonly ok: boolean;
  readonly sanitizedCss: string;
  readonly cssRulesTranslated: number;
  readonly externalUrlsBlocked: number;
  readonly blockedUrls: string[];
  readonly unsupportedSelectorsSkipped: string[];
  readonly nativeFxSuggested: string[];
}

const FX_SIGNATURES: readonly (readonly [RegExp, string])[] = [
  [/--sx-rim|stroke-dashoffset|data-streaming/i, "frame:agentRim"],
  [/backdrop-filter\s*:\s*blur/i, "frost:glass"],
  [/repeating-linear-gradient|scanline|dither/i, "backdrop:texture/scanlines"],
  [/data:image\/svg\+xml/i, "backdrop:svg/custom"],
  [/--theme-background-image|data:image\/(?:avif|webp|png|jpeg)/i, "backdrop:image"],
  [/winter-frost-fall|snowdrift|snowflake/i, "composerFx:particles/snow"],
  [/sakura|blossom|petal|hanami/i, "composerFx:particles/sakura"],
  [/raindrop|rainfall|neon-rain/i, "composerFx:particles/rain"],
];

const CONDITIONAL_AT_RULES = new Set([
  "media",
  "supports",
  "layer",
  "container",
  "starting-style",
  "scope",
]);
const VERBATIM_SAFE_AT_RULES = new Set(["keyframes", "-webkit-keyframes", "-moz-keyframes", "property"]);

/**
 * Strict data-URI validator shared by `pack-schema.ts` and `veil-css.ts`.
 * Rejects newlines, backslashes, control chars, unescaped quotes, and active scripts
 * so values can never break out of CSS `url("...")`.
 */
export function isSafeBackdropDataUri(raw: string, requireSvg = false): boolean {
  if (!raw || raw.length > MAX_TRANSLATED_CSS_BYTES) return false;
  if (/[\u0000-\u001f\u007f\\"'`]/.test(raw)) return false;
  const trimmed = raw.trim();
  if (/<script\b|javascript:/i.test(trimmed)) return false;
  if (requireSvg) {
    return /^data:image\/svg\+xml[;,]/i.test(trimmed);
  }
  return (
    /^data:image\/(?:svg\+xml|png|webp|jpeg|jpg|gif|avif)[;,]/i.test(trimmed) ||
    /^data:;base64,(?:UklGR|iVBOR|\/9j\/|R0lGOD|AAAA[A-Za-z0-9+/=]*ZnR5cGF2aWY)/i.test(trimmed)
  );
}

function isAllowedCssUrlAddress(decodedAddress: string): boolean {
  const trimmed = decodedAddress.trim();
  if (!trimmed) return false;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  if (trimmed.startsWith("#")) return trimmed.length > 1;
  if (/^data:image\/(?:svg\+xml|png|webp|jpeg|jpg|gif|avif)[;,]/i.test(trimmed)) {
    return !/<script\b|javascript:/i.test(trimmed);
  }
  if (/^data:;base64,(?:UklGR|iVBOR|\/9j\/|R0lGOD|AAAA[A-Za-z0-9+/=]*ZnR5cGF2aWY)/i.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * W3C CSS Syntax Level 3 tokenizer guard: automatically resolves hex/character escapes
 * (e.g. `\75rl(...)` -> `url(...)`, `\40import` -> `@import`), ignores comments inside functions,
 * and rejects `BadUrl`, remote `url(...)`, `image-set(...)`, and `src(...)` fail-closed.
 */
function scanBlockedFetchesAst(tokens: CSSToken[]): string[] {
  const blocked: string[] = [];
  const ast = parseListOfComponentValues(tokens);

  const inspectNodes = (nodes: ComponentValue[]) => {
    for (const node of nodes) {
      if (isTokenNode(node)) {
        const tok = node.value;
        if (tok[0] === TokenType.BadURL) {
          blocked.push("malformed-url()");
        } else if (isTokenAtKeyword(tok) && tok[4].value.toLowerCase() === "import") {
          blocked.push("@import");
        } else if (isTokenURL(tok)) {
          if (!isAllowedCssUrlAddress(tok[4].value)) {
            blocked.push(tok[4].value.slice(0, 140) || "invalid-url");
          }
        }
        continue;
      }

      if (isFunctionNode(node)) {
        const fnName = node.getName().toLowerCase();
        if (fnName === "image-set" || fnName === "-webkit-image-set" || fnName === "src") {
          blocked.push(`${fnName}()`);
        } else if (fnName === "url") {
          const nonTrivia = node.value.filter(
            (child) => !isWhitespaceNode(child) && !isCommentNode(child),
          );
          if (nonTrivia.length !== 1 || !isTokenNode(nonTrivia[0])) {
            blocked.push("malformed-url()");
          } else {
            const argTok = nonTrivia[0].value;
            if (!isTokenString(argTok) || !isAllowedCssUrlAddress(argTok[4].value)) {
              const rawVal = isTokenString(argTok) ? argTok[4].value : argTok[1];
              blocked.push(rawVal.slice(0, 140) || "invalid-url");
            }
          }
        } else {
          inspectNodes(node.value);
        }
        continue;
      }

      if (isSimpleBlockNode(node)) {
        inspectNodes(node.value);
      }
    }
  };

  inspectNodes(ast);
  return blocked;
}

function serializeNodes(nodes: ComponentValue[]): string {
  return stringify([nodes]).trim();
}

function splitTokensIntoRulesAndDecls(nodes: ComponentValue[]): {
  declarations: string[];
  rules: Array<{ preludeTokens: CSSToken[]; block: Extract<ComponentValue, { startToken: CSSToken }> }>;
} {
  const declarations: string[] = [];
  const rules: Array<{
    preludeTokens: CSSToken[];
    block: Extract<ComponentValue, { startToken: CSSToken }>;
  }> = [];

  let buffer: ComponentValue[] = [];
  for (const node of nodes) {
    if (isCommentNode(node)) continue;
    if (isSimpleBlockNode(node) && node.startToken[0] === TokenType.OpenCurly) {
      const preludeTokens = buffer.flatMap((n) => n.tokens());
      rules.push({ preludeTokens, block: node });
      buffer = [];
      continue;
    }
    if (isTokenNode(node) && node.value[0] === TokenType.Semicolon) {
      const decl = serializeNodes(buffer);
      if (decl) declarations.push(`${decl};`);
      buffer = [];
      continue;
    }
    buffer.push(node);
  }
  const trailing = serializeNodes(buffer);
  if (trailing && trailing.includes(":")) {
    declarations.push(trailing.endsWith(";") ? trailing : `${trailing};`);
  }
  return { declarations, rules };
}

function extractLeadingAtRuleName(preludeTokens: CSSToken[]): string | null {
  for (const tok of preludeTokens) {
    if (tok[0] === TokenType.Whitespace || tok[0] === TokenType.Comment) continue;
    if (tok[0] === TokenType.AtKeyword) return tok[4].value.toLowerCase();
    return null;
  }
  return null;
}

function collectRoofComposerPseudoKeys(rootNodes: ComponentValue[]): Set<string> {
  const roofCandidates = new Set<string>();
  const frameKeys = new Set<string>();

  const visit = (nodes: ComponentValue[]) => {
    const { rules } = splitTokensIntoRulesAndDecls(nodes);
    for (const rule of rules) {
      const atName = extractLeadingAtRuleName(rule.preludeTokens);
      if (atName !== null) {
        if (CONDITIONAL_AT_RULES.has(atName)) visit(rule.block.value);
        continue;
      }
      const preludeStr = serializeNodes(parseListOfComponentValues(rule.preludeTokens));
      const inner = splitTokensIntoRulesAndDecls(rule.block.value);
      const declText = inner.declarations.join(" ");
      for (const rawBranch of preludeStr.split(",")) {
        const key = extractComposerPseudoKey(rawBranch.trim());
        if (!key) continue;
        if (/(?:^|;)\s*(?:inset|bottom)\s*:/i.test(declText)) {
          frameKeys.add(key);
        } else if (/(?:^|;)\s*top\s*:\s*-\d+(?:\.\d+)?(?:px|rem|em)/i.test(declText)) {
          roofCandidates.add(key);
        }
      }
    }
  };

  visit(rootNodes);
  for (const frameKey of frameKeys) roofCandidates.delete(frameKey);
  return roofCandidates;
}

function translateAstContainer(
  nodes: ComponentValue[],
  unsupportedSet: Set<string>,
  roofPseudoKeys: ReadonlySet<string>,
  hasOuterNesting = false,
): { output: string; rulesTranslated: number } {
  const { declarations, rules } = splitTokensIntoRulesAndDecls(nodes);
  const kept: string[] = [];
  let rulesTranslated = 0;

  if (hasOuterNesting && declarations.length > 0) {
    kept.push(declarations.join("\n  "));
  }

  for (const rule of rules) {
    const preludeStr = serializeNodes(parseListOfComponentValues(rule.preludeTokens));
    if (!preludeStr) continue;

    const atName = extractLeadingAtRuleName(rule.preludeTokens);
    if (atName !== null) {
      if (VERBATIM_SAFE_AT_RULES.has(atName)) {
        const bodyStr = serializeNodes(rule.block.value);
        kept.push(`${preludeStr} {\n  ${bodyStr}\n}`);
        rulesTranslated += 1;
        continue;
      }
      if (atName === "font-face") {
        // Only local()-only font-face declarations reach here (external url() already rejected).
        const bodyStr = serializeNodes(rule.block.value);
        if (/\blocal\s*\(/i.test(bodyStr)) {
          kept.push(`${preludeStr} {\n  ${bodyStr}\n}`);
          rulesTranslated += 1;
        }
        continue;
      }
      if (CONDITIONAL_AT_RULES.has(atName)) {
        const nested = translateAstContainer(
          rule.block.value,
          unsupportedSet,
          roofPseudoKeys,
          hasOuterNesting,
        );
        if (nested.output.trim().length > 0) {
          kept.push(`${preludeStr} {\n${nested.output}\n}`);
          rulesTranslated += nested.rulesTranslated;
        }
        continue;
      }
      continue;
    }

    const translatedSelectors = translateT3SelectorPreludeAst(
      rule.preludeTokens,
      unsupportedSet,
      hasOuterNesting,
      roofPseudoKeys,
    );
    if (translatedSelectors.length === 0) continue;

    // Recurse into rule block so CSS Nesting (`&::after`, nested `@media`) is sanitized & rewritten cleanly.
    const inner = splitTokensIntoRulesAndDecls(rule.block.value);
    const scrollViewportGuarded = translatedSelectors.some(
      (sel) =>
        (sel.includes("[data-page-scroll-viewport]") ||
          sel.includes("div:has(> [data-page-scroll-viewport])")) &&
        !sel.includes("::"),
    );

    const safeDecls = inner.declarations
      .map((decl) =>
        scrollViewportGuarded
          ? decl.replace(/\boverflow(?:-[xy])?\s*:\s*clip\s*(?:!important)?\s*;?/gi, "").trim()
          : decl,
      )
      .filter((d) => d.length > 0 && d !== ";");

    let nestedOutput = "";
    let nestedRulesCount = 0;
    if (inner.rules.length > 0) {
      const nestedNodes = inner.rules.flatMap((r) => [
        ...parseListOfComponentValues(r.preludeTokens),
        r.block,
      ]);
      const nestedRes = translateAstContainer(
        nestedNodes,
        unsupportedSet,
        roofPseudoKeys,
        true,
      );
      nestedOutput = nestedRes.output;
      nestedRulesCount = nestedRes.rulesTranslated;
    }

    const calibrated =
      nestedOutput.trim().length === 0
        ? splitCalibratedRoofRules(translatedSelectors, safeDecls)
        : null;
    if (calibrated) {
      for (const part of calibrated) {
        kept.push(`${part.selectors.join(", ")} {\n  ${part.declarations.join("\n  ")}\n}`);
        rulesTranslated += 1;
      }
      continue;
    }

    const bodyParts = [safeDecls.join("\n  "), nestedOutput].filter((p) => p.trim().length > 0);
    if (bodyParts.length > 0) {
      kept.push(`${translatedSelectors.join(", ")} {\n  ${bodyParts.join("\n  ")}\n}`);
      rulesTranslated += 1 + nestedRulesCount;
    }
  }

  return { output: kept.join("\n"), rulesTranslated };
}

export function scanAndSanitizeT3Css(rawCss: string): CssSanitizeResult {
  const nativeFxSuggested = new Set<string>();
  const unsupportedSet = new Set<string>();

  for (const [pattern, fxTag] of FX_SIGNATURES) {
    if (pattern.test(rawCss)) nativeFxSuggested.add(fxTag);
  }

  const tokens = tokenize({ css: rawCss });
  const blockedUrls = scanBlockedFetchesAst(tokens);
  if (blockedUrls.length > 0) {
    return {
      ok: false,
      sanitizedCss: "",
      cssRulesTranslated: 0,
      externalUrlsBlocked: blockedUrls.length,
      blockedUrls,
      unsupportedSelectorsSkipped: [],
      nativeFxSuggested: [...nativeFxSuggested],
    };
  }

  if (rawCss.length > MAX_TRANSLATED_CSS_BYTES) {
    return {
      ok: true,
      sanitizedCss: "",
      cssRulesTranslated: 0,
      externalUrlsBlocked: 0,
      blockedUrls: [],
      unsupportedSelectorsSkipped: ["css-exceeds-budget"],
      nativeFxSuggested: [...nativeFxSuggested],
    };
  }

  const rootNodes = parseListOfComponentValues(tokens);
  const roofPseudoKeys = collectRoofComposerPseudoKeys(rootNodes);
  const { output, rulesTranslated } = translateAstContainer(
    rootNodes,
    unsupportedSet,
    roofPseudoKeys,
  );
  const sanitizedCss = output.length <= MAX_TRANSLATED_CSS_BYTES ? output : "";
  if (output.length > MAX_TRANSLATED_CSS_BYTES) {
    unsupportedSet.add("translated-css-exceeds-budget");
  }

  return {
    ok: true,
    sanitizedCss,
    cssRulesTranslated: sanitizedCss ? rulesTranslated : 0,
    externalUrlsBlocked: 0,
    blockedUrls: [],
    unsupportedSelectorsSkipped: [...unsupportedSet],
    nativeFxSuggested: [...nativeFxSuggested],
  };
}
