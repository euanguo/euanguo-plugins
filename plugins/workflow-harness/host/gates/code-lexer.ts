/**
 * Zero-dependency, dual-stream multi-language lexer for Anti-Goodhart audits.
 *
 * `codeLines` keeps only real code tokens (comments, string/template/regex
 * literals are blanked with spaces). `commentLines` keeps only comment text
 * (strings and code are blanked). Both streams preserve every newline so line
 * N in either stream always matches line N of the source file.
 */
export interface LexedSource {
  readonly codeLines: readonly string[];
  readonly commentLines: readonly string[];
}
interface AuditSink {
  code(ch: string): void;
  comment(ch: string): void;
  strip(ch: string): void;
}
function createSink(): { readonly sink: AuditSink; finish(): LexedSource } {
  const codeChars: string[] = [];
  const commentChars: string[] = [];
  const emit = (codeCh: string, commentCh: string): void => {
    codeChars.push(codeCh);
    commentChars.push(commentCh);
  };
  const sink: AuditSink = {
    code: (ch) => emit(ch, ch === "\n" ? ch : " "),
    comment: (ch) => emit(ch === "\n" ? ch : " ", ch),
    strip: (ch) => emit(ch === "\n" ? ch : " ", ch === "\n" ? ch : " "),
  };
  return {
    sink,
    finish: () => ({
      codeLines: codeChars.join("").split("\n"),
      commentLines: commentChars.join("").split("\n"),
    }),
  };
}

const isLetter = (ch: string): boolean =>
  (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z");
const isDigit = (ch: string): boolean => ch >= "0" && ch <= "9";
const isIdentStart = (ch: string): boolean => isLetter(ch) || ch === "_" || ch === "$";
const isIdentPart = (ch: string): boolean => isIdentStart(ch) || isDigit(ch);
class Lexer {
  i = 0;
  readonly src: string;
  readonly sink: AuditSink;
  constructor(src: string, sink: AuditSink) {
    this.src = src;
    this.sink = sink;
  }
  get eof(): boolean {
    return this.i >= this.src.length;
  }
  peek(offset = 0): string | undefined {
    return this.src[this.i + offset];
  }
  code(ch: string): void {
    this.sink.code(ch);
    this.i += 1;
  }
  take(ch: string): void {
    this.sink.strip(ch);
    this.i += 1;
  }
  comment(ch: string): void {
    this.sink.comment(ch);
    this.i += 1;
  }
  lineComment(): void {
    while (!this.eof && this.peek() !== "\n") this.comment(this.peek()!);
  }
  blockComment(nested: boolean): void {
    this.comment("/");
    this.comment("*");
    let depth = 1;
    while (!this.eof && depth > 0) {
      if (this.peek() === "/" && this.peek(1) === "*") {
        this.comment("/");
        this.comment("*");
        if (nested) depth += 1;
        continue;
      }
      if (this.peek() === "*" && this.peek(1) === "/") {
        this.comment("*");
        this.comment("/");
        depth -= 1;
        continue;
      }
      this.comment(this.peek()!);
    }
  }
  quoted(quote: string, allowNewline: boolean): void {
    this.take(quote);
    while (!this.eof) {
      const ch = this.peek()!;
      if (ch === "\\") {
        this.take(ch);
        if (!this.eof) this.take(this.peek()!);
        continue;
      }
      if (ch === quote) {
        this.take(ch);
        break;
      }
      if (ch === "\n" && !allowNewline) break;
      this.take(ch);
    }
  }
  escapePair(): void {
    this.take("\\");
    if (!this.eof) this.take(this.peek()!);
  }
}

const JS_REGEX_PREFIX_KEYWORDS: ReadonlySet<string> = new Set([
  "return", "throw", "case", "typeof", "void", "delete", "in", "of",
  "yield", "await", "else", "do",
]);
const JS_REGEX_PREFIX_CHARS = "([,{;=!:?&|+-*%^~<>";
function jsRegex(lex: Lexer): void {
  lex.take("/");
  let inClass = false;
  while (!lex.eof) {
    const ch = lex.peek()!;
    if (ch === "\\") {
      lex.escapePair();
      continue;
    }
    if (ch === "\n") break;
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) {
      lex.take(ch);
      break;
    }
    lex.take(ch);
  }
  while (!lex.eof && isLetter(lex.peek()!)) lex.take(lex.peek()!);
}
function lexJsLike(lex: Lexer): void {
  let mode: "code" | "template" = "code";
  const interpStack: number[] = [];
  let regexAllowed = true;
  while (!lex.eof) {
    const ch = lex.peek()!;
    if (mode === "template") {
      if (ch === "\\") {
        lex.escapePair();
        continue;
      }
      if (ch === "`") {
        lex.take(ch);
        mode = "code";
        regexAllowed = false;
        continue;
      }
      if (ch === "$" && lex.peek(1) === "{") {
        lex.take("$");
        lex.take("{");
        interpStack.push(0);
        mode = "code";
        regexAllowed = true;
        continue;
      }
      lex.take(ch);
      continue;
    }
    if (ch === "/" && lex.peek(1) === "/") {
      lex.lineComment();
      continue;
    }
    if (ch === "/" && lex.peek(1) === "*") {
      lex.blockComment(false);
      continue;
    }
    if (ch === "'" || ch === '"') {
      lex.quoted(ch, false);
      regexAllowed = false;
      continue;
    }
    if (ch === "`") {
      lex.take(ch);
      mode = "template";
      continue;
    }
    if (ch === "/") {
      if (regexAllowed) {
        jsRegex(lex);
        regexAllowed = false;
      } else {
        lex.code(ch);
        if (lex.peek() === "=") lex.code("=");
        regexAllowed = true;
      }
      continue;
    }
    if (ch === "{" || ch === "}") {
      if (ch === "{") {
        if (interpStack.length > 0) interpStack[interpStack.length - 1] = (interpStack[interpStack.length - 1] ?? 0) + 1;
        lex.code(ch);
        regexAllowed = true;
        continue;
      }
      if (interpStack.length > 0 && interpStack[interpStack.length - 1] === 0) {
        interpStack.pop();
        lex.take(ch);
        mode = "template";
        continue;
      }
      if (interpStack.length > 0) interpStack[interpStack.length - 1] = (interpStack[interpStack.length - 1] ?? 1) - 1;
      lex.code(ch);
      regexAllowed = true;
      continue;
    }
    if (isIdentStart(ch)) {
      let word = "";
      while (!lex.eof && isIdentPart(lex.peek()!)) {
        word += lex.peek()!;
        lex.code(lex.peek()!);
      }
      regexAllowed = JS_REGEX_PREFIX_KEYWORDS.has(word);
      continue;
    }
    if (isDigit(ch)) {
      while (!lex.eof && (isIdentPart(lex.peek()!) || lex.peek() === ".")) lex.code(lex.peek()!);
      regexAllowed = false;
      continue;
    }
    if ((ch === "+" && lex.peek(1) === "+") || (ch === "-" && lex.peek(1) === "-")) {
      lex.code(ch);
      lex.code(lex.peek()!);
      regexAllowed = false;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === ".") {
      lex.code(ch);
      regexAllowed = false;
      continue;
    }
    lex.code(ch);
    if (JS_REGEX_PREFIX_CHARS.includes(ch)) regexAllowed = true;
  }
}
function rustRawString(lex: Lexer): boolean {
  if (lex.i > 0 && isIdentPart(lex.src[lex.i - 1]!)) return false;
  let cursor = lex.i;
  if (lex.src[cursor] === "b" && lex.src[cursor + 1] === "r") cursor += 2;
  else if (lex.src[cursor] === "r") cursor += 1;
  else return false;
  let hashes = 0;
  while (lex.src[cursor + hashes] === "#") hashes += 1;
  if (lex.src[cursor + hashes] !== '"') return false;
  const openLen = cursor - lex.i + hashes + 1;
  for (let k = 0; k < openLen; k += 1) lex.take(lex.src[lex.i]!);
  while (!lex.eof) {
    if (lex.peek() === '"') {
      let closing = true;
      for (let h = 0; h < hashes; h += 1) {
        if (lex.peek(1 + h) !== "#") {
          closing = false;
          break;
        }
      }
      if (closing) {
        for (let k = 0; k <= hashes; k += 1) lex.take(lex.peek()!);
        return true;
      }
    }
    lex.take(lex.peek()!);
  }
  return true;
}
function rustCharLiteralEnd(source: string, start: number): number | null {
  let j = start + 1;
  if (j >= source.length || source[j] === "\n") return null;
  if (source[j] === "\\") {
    j += 1;
    if (j >= source.length || source[j] === "\n") return null;
    if (source[j] === "u" && source[j + 1] === "{") {
      j += 2;
      let digits = 0;
      while (j < source.length && source[j] !== "}" && source[j] !== "\n" && digits < 8) {
        j += 1;
        digits += 1;
      }
      if (source[j] !== "}") return null;
      j += 1;
    } else if (source[j] === "x") {
      j += 1;
      for (let h = 0; h < 2; h += 1) {
        const digit = source[j];
        if (digit === undefined || !/[0-9a-fA-F]/u.test(digit)) return null;
        j += 1;
      }
    } else {
      j += 1;
    }
  } else {
    if (source[j] === "'") return null;
    j += 1;
  }
  return source[j] === "'" ? j + 1 : null;
}
function lexRust(lex: Lexer): void {
  while (!lex.eof) {
    const ch = lex.peek()!;
    if (ch === "/" && lex.peek(1) === "/") {
      lex.lineComment();
      continue;
    }
    if (ch === "/" && lex.peek(1) === "*") {
      lex.blockComment(true);
      continue;
    }
    if (rustRawString(lex)) continue;
    if (ch === "'") {
      const end = rustCharLiteralEnd(lex.src, lex.i);
      if (end !== null) {
        while (lex.i < end) lex.take(lex.peek()!);
      } else {
        lex.code(ch);
      }
      continue;
    }
    if (ch === '"') {
      lex.quoted(ch, true);
      continue;
    }
    lex.code(ch);
  }
}
function lexGo(lex: Lexer): void {
  while (!lex.eof) {
    const ch = lex.peek()!;
    if (ch === "/" && lex.peek(1) === "/") {
      lex.lineComment();
      continue;
    }
    if (ch === "/" && lex.peek(1) === "*") {
      lex.blockComment(false);
      continue;
    }
    if (ch === "`") {
      lex.take(ch);
      while (!lex.eof) {
        const current = lex.peek()!;
        lex.take(current);
        if (current === "`") break;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      lex.quoted(ch, false);
      continue;
    }
    lex.code(ch);
  }
}
function lexJavaFamily(lex: Lexer): void {
  while (!lex.eof) {
    const ch = lex.peek()!;
    if (ch === "/" && lex.peek(1) === "/") {
      lex.lineComment();
      continue;
    }
    if (ch === "/" && lex.peek(1) === "*") {
      lex.blockComment(false);
      continue;
    }
    if (ch === '"' && lex.peek(1) === '"' && lex.peek(2) === '"') {
      lex.take('"');
      lex.take('"');
      lex.take('"');
      while (!lex.eof) {
        if (lex.peek() === "\\") {
          lex.escapePair();
          continue;
        }
        if (lex.peek() === '"' && lex.peek(1) === '"' && lex.peek(2) === '"') {
          lex.take('"');
          lex.take('"');
          lex.take('"');
          break;
        }
        lex.take(lex.peek()!);
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      lex.quoted(ch, false);
      continue;
    }
    lex.code(ch);
  }
}

const PYTHON_PREFIX_CHARS: ReadonlySet<string> = new Set(["r", "b", "f", "u"]);

function pythonPrefixLen(lex: Lexer): number | null {
  if (lex.i > 0 && isIdentPart(lex.src[lex.i - 1]!)) return null;
  let cursor = lex.i;
  let prefixes = 0;
  while (prefixes < 2 && PYTHON_PREFIX_CHARS.has((lex.src[cursor] ?? "").toLowerCase())) {
    cursor += 1;
    prefixes += 1;
  }
  const quote = lex.src[cursor];
  if (quote !== '"' && quote !== "'") return null;
  return cursor - lex.i;
}
function lexPython(lex: Lexer): void {
  while (!lex.eof) {
    const ch = lex.peek()!;
    if (ch === "#") {
      lex.lineComment();
      continue;
    }
    const prefixLen = ch === '"' || ch === "'" ? 0 : pythonPrefixLen(lex);
    if (prefixLen !== null) {
      for (let k = 0; k < prefixLen; k += 1) lex.take(lex.peek()!);
      const quote = lex.peek()!;
      const triple = lex.peek(1) === quote && lex.peek(2) === quote;
      const delimLen = triple ? 3 : 1;
      for (let k = 0; k < delimLen; k += 1) lex.take(quote);
      while (!lex.eof) {
        if (lex.peek() === "\\") {
          lex.escapePair();
          continue;
        }
        if (triple) {
          if (lex.peek() === quote && lex.peek(1) === quote && lex.peek(2) === quote) {
            lex.take(quote);
            lex.take(quote);
            lex.take(quote);
            break;
          }
        } else if (lex.peek() === quote) {
          lex.take(quote);
          break;
        } else if (lex.peek() === "\n") {
          break;
        }
        lex.take(lex.peek()!);
      }
      continue;
    }
    if (isLetter(ch) || ch === "_") {
      while (!lex.eof && isIdentPart(lex.peek()!)) lex.code(lex.peek()!);
      continue;
    }
    lex.code(ch);
  }
}
function lexFallback(lex: Lexer): void {
  while (!lex.eof) {
    const ch = lex.peek()!;
    if ((ch === "/" && lex.peek(1) === "/") || ch === "#") {
      lex.lineComment();
      continue;
    }
    if (ch === '"' || ch === "'") {
      lex.quoted(ch, false);
      continue;
    }
    lex.code(ch);
  }
}
export function lexSourceForAudit(source: string, filePath: string): LexedSource {
  const { sink, finish } = createSink();
  const lex = new Lexer(source, sink);
  const lower = filePath.toLowerCase();
  const ext = lower.slice(lower.lastIndexOf("."));
  if ([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts"].includes(ext)) {
    lexJsLike(lex);
  } else if (ext === ".rs") {
    lexRust(lex);
  } else if (ext === ".go") {
    lexGo(lex);
  } else if ([".java", ".kt", ".kts", ".cs"].includes(ext)) {
    lexJavaFamily(lex);
  } else if (ext === ".py" || ext === ".pyi") {
    lexPython(lex);
  } else {
    lexFallback(lex);
  }
  return finish();
}
