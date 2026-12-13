import type {
  MentionCategoryId,
  MentionIconId,
  MentionSurface,
} from "./types.ts";

export interface MentionClassification {
  category: MentionCategoryId;
  icon: MentionIconId;
}

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "avif",
  "ico",
  "bmp",
  "heic",
  "heif",
  "tiff",
  "tif",
]);

const VIDEO_EXTENSIONS = new Set([
  "mp4",
  "mov",
  "webm",
  "mkv",
  "avi",
  "m4v",
  "flv",
  "wmv",
]);

const AUDIO_EXTENSIONS = new Set([
  "mp3",
  "wav",
  "m4a",
  "flac",
  "ogg",
  "aac",
  "opus",
  "aiff",
]);

const ARCHIVE_EXTENSIONS = new Set([
  "zip",
  "tar",
  "gz",
  "tgz",
  "bz2",
  "xz",
  "zst",
  "7z",
  "rar",
  "dmg",
  "pkg",
  "deb",
  "rpm",
  "whl",
  "jar",
  "war",
]);

const FONT_EXTENSIONS = new Set(["ttf", "otf", "woff", "woff2", "eot"]);

const TS_EXTENSIONS = new Set(["ts", "tsx", "mts", "cts"]);
const JS_EXTENSIONS = new Set(["js", "jsx", "mjs", "cjs"]);
const PYTHON_EXTENSIONS = new Set(["py", "pyi", "pyw", "ipynb"]);
const JAVA_EXTENSIONS = new Set(["java", "kt", "kts", "scala", "groovy", "gradle"]);
const C_CPP_EXTENSIONS = new Set([
  "c",
  "cc",
  "cpp",
  "cxx",
  "h",
  "hh",
  "hpp",
  "hxx",
  "cs",
  "m",
  "mm",
]);
const HTML_EXTENSIONS = new Set([
  "html",
  "htm",
  "xhtml",
  "vue",
  "svelte",
  "astro",
  "ejs",
  "hbs",
]);
const CSS_EXTENSIONS = new Set(["css", "scss", "sass", "less", "styl", "pcss"]);
const OTHER_CODE_EXTENSIONS = new Set([
  "rb",
  "erb",
  "php",
  "lua",
  "zig",
  "ex",
  "exs",
  "erl",
  "hs",
  "ml",
  "mli",
  "clj",
  "cljs",
  "dart",
  "r",
  "jl",
  "nim",
  "v",
  "sol",
  "proto",
]);

const JSON_EXTENSIONS = new Set(["json", "jsonc", "json5", "jsonl", "ndjson"]);
const YAML_EXTENSIONS = new Set([
  "yaml",
  "yml",
  "toml",
  "ini",
  "conf",
  "cfg",
  "properties",
  "env",
  "xml",
  "plist",
  "tf",
  "tfvars",
]);
const SQL_EXTENSIONS = new Set([
  "sql",
  "sqlite",
  "sqlite3",
  "db",
  "prisma",
  "graphql",
  "gql",
]);
const SHELL_EXTENSIONS = new Set(["sh", "bash", "zsh", "fish", "ps1", "bat", "cmd"]);

const WORD_EXTENSIONS = new Set(["doc", "docx", "rtf", "odt", "pages"]);
const SHEET_EXTENSIONS = new Set(["xls", "xlsx", "csv", "tsv", "ods", "numbers"]);
const SLIDE_EXTENSIONS = new Set(["ppt", "pptx", "odp", "key"]);
const MARKDOWN_EXTENSIONS = new Set(["md", "mdx", "markdown"]);
const TEXT_EXTENSIONS = new Set(["txt", "log", "rst", "org", "tex", "bib", "adoc"]);
const LOCK_SECURITY_EXTENSIONS = new Set(["lock", "pem", "key", "crt", "cer", "p12"]);

function extractFileNameAndExt(rawPath: string): {
  baseName: string;
  ext: string;
} {
  const cleaned = rawPath.trim().replace(/:\d+(?::\d+)?$/u, "");
  const normalized = cleaned.replace(/\\/gu, "/");
  const lastSegment = normalized.split("/").pop() ?? normalized;
  const baseName = lastSegment.toLowerCase();
  const dot = baseName.lastIndexOf(".");
  const ext = dot > 0 && dot < baseName.length - 1 ? baseName.slice(dot + 1) : "";
  return { baseName, ext };
}

export function classifyFileDetails(
  pathOrLabel: string,
  fallback: "file" | "attachment",
): MentionClassification {
  const { baseName, ext } = extractFileNameAndExt(pathOrLabel);
  if (!baseName) return { category: fallback, icon: fallback === "file" ? "text" : "attachment" };

  // Special full filenames
  if (
    baseName === "dockerfile" ||
    baseName.startsWith("dockerfile.") ||
    baseName === ".dockerignore" ||
    /^docker-compose(?:\.[^.]+)?\.ya?ml$/u.test(baseName) ||
    baseName === "compose.yml" ||
    baseName === "compose.yaml"
  ) {
    return { category: "config", icon: "docker" };
  }
  if (
    baseName === ".gitignore" ||
    baseName === ".gitattributes" ||
    baseName === ".gitmodules" ||
    baseName === ".gitkeep"
  ) {
    return { category: "config", icon: "git" };
  }
  if (
    baseName === "package-lock.json" ||
    baseName === "pnpm-lock.yaml" ||
    baseName === "yarn.lock" ||
    baseName === "bun.lock" ||
    baseName === "bun.lockb" ||
    baseName === "cargo.lock" ||
    baseName === "uv.lock" ||
    baseName === "poetry.lock" ||
    LOCK_SECURITY_EXTENSIONS.has(ext)
  ) {
    return { category: "archive", icon: "lock" };
  }
  if (
    baseName === "makefile" ||
    baseName === "justfile" ||
    baseName === "rakefile" ||
    baseName === "procfile" ||
    SHELL_EXTENSIONS.has(ext)
  ) {
    return { category: "config", icon: "shell" };
  }
  if (
    baseName === ".env" ||
    baseName.startsWith(".env.") ||
    baseName === ".editorconfig" ||
    baseName === ".npmrc" ||
    baseName === ".nvmrc" ||
    baseName.startsWith(".prettier") ||
    baseName.startsWith(".eslint")
  ) {
    return { category: "config", icon: "yaml" };
  }
  if (baseName.endsWith(".d.ts")) {
    return { category: "code", icon: "ts" };
  }

  // Office & Documents
  if (ext === "pdf") return { category: "pdf", icon: "pdf" };
  if (WORD_EXTENSIONS.has(ext)) return { category: "file", icon: "word" };
  if (SHEET_EXTENSIONS.has(ext)) return { category: "file", icon: "sheet" };
  if (SLIDE_EXTENSIONS.has(ext)) return { category: "file", icon: "slide" };
  if (MARKDOWN_EXTENSIONS.has(ext)) return { category: "file", icon: "markdown" };
  if (TEXT_EXTENSIONS.has(ext)) return { category: "file", icon: "text" };

  // Languages
  if (TS_EXTENSIONS.has(ext)) return { category: "code", icon: "ts" };
  if (JS_EXTENSIONS.has(ext)) return { category: "code", icon: "js" };
  if (PYTHON_EXTENSIONS.has(ext)) return { category: "code", icon: "python" };
  if (ext === "rs") return { category: "code", icon: "rust" };
  if (ext === "go") return { category: "code", icon: "go" };
  if (JAVA_EXTENSIONS.has(ext)) return { category: "code", icon: "java" };
  if (ext === "swift") return { category: "code", icon: "swift" };
  if (C_CPP_EXTENSIONS.has(ext)) return { category: "code", icon: "c-cpp" };
  if (HTML_EXTENSIONS.has(ext)) return { category: "code", icon: "html" };
  if (CSS_EXTENSIONS.has(ext)) return { category: "code", icon: "css" };
  if (OTHER_CODE_EXTENSIONS.has(ext)) return { category: "code", icon: "code" };

  // Config & Data
  if (JSON_EXTENSIONS.has(ext)) return { category: "config", icon: "json" };
  if (YAML_EXTENSIONS.has(ext)) return { category: "config", icon: "yaml" };
  if (SQL_EXTENSIONS.has(ext)) return { category: "config", icon: "sql" };

  // Media & Fonts & Archives
  if (ext === "svg") return { category: "image", icon: "svg" };
  if (IMAGE_EXTENSIONS.has(ext)) return { category: "image", icon: "image" };
  if (VIDEO_EXTENSIONS.has(ext)) return { category: "image", icon: "video" };
  if (AUDIO_EXTENSIONS.has(ext)) return { category: "image", icon: "audio" };
  if (FONT_EXTENSIONS.has(ext)) return { category: "image", icon: "font" };
  if (ARCHIVE_EXTENSIONS.has(ext)) return { category: "archive", icon: "archive" };

  return fallback === "file"
    ? { category: "file", icon: "text" }
    : { category: "attachment", icon: "attachment" };
}

export function classifyFileCategory(
  pathOrLabel: string,
  fallback: "file" | "attachment",
): MentionCategoryId {
  return classifyFileDetails(pathOrLabel, fallback).category;
}

export interface ParsedMentionResourceLike {
  kind?: unknown;
  source?: unknown;
  entryKind?: unknown;
  path?: unknown;
  label?: unknown;
  name?: unknown;
  pluginId?: unknown;
}

export function classifyParsedResourceDetails(
  resource: ParsedMentionResourceLike | null | undefined,
): MentionClassification | null {
  if (!resource || typeof resource !== "object") return null;
  switch (resource.kind) {
    case "thread":
      return { category: "thread", icon: "thread" };
    case "project":
      return { category: "project", icon: "project" };
    case "section":
      return { category: "project", icon: "section" };
    case "command": {
      if (resource.source === "skill") {
        return { category: "skill", icon: "skill" };
      }
      if (resource.name === "plan") {
        return { category: "command", icon: "command-plan" };
      }
      if (resource.name === "goal") {
        return { category: "command", icon: "command-goal" };
      }
      return { category: "command", icon: "command" };
    }
    case "plugin":
      return { category: "plugin", icon: "plugin" };
    case "path": {
      if (resource.entryKind === "directory") {
        return { category: "folder", icon: "folder" };
      }
      const target =
        typeof resource.path === "string" && resource.path.length > 0
          ? resource.path
          : typeof resource.label === "string"
            ? resource.label
            : "";
      return classifyFileDetails(target, "file");
    }
    case "attachment": {
      const target =
        typeof resource.path === "string" && resource.path.length > 0
          ? resource.path
          : typeof resource.label === "string"
            ? resource.label
            : "";
      return classifyFileDetails(target, "attachment");
    }
    default:
      return null;
  }
}

export function classifyParsedResource(
  resource: ParsedMentionResourceLike | null | undefined,
): MentionCategoryId | null {
  return classifyParsedResourceDetails(resource)?.category ?? null;
}

export function classifyMentionPillDetails(input: {
  resourceJson?: string | null;
  serializedText?: string | null;
  iconName?: string | null;
  title?: string | null;
  textContent?: string | null;
}): MentionClassification {
  if (input.resourceJson) {
    try {
      const parsed = JSON.parse(input.resourceJson) as ParsedMentionResourceLike;
      const fromResource = classifyParsedResourceDetails(parsed);
      if (fromResource) return fromResource;
    } catch {
      // Fall through to attribute/text heuristics.
    }
  }

  const title = input.title?.trim() ?? "";
  if (title.startsWith("Thread:")) return { category: "thread", icon: "thread" };
  if (title.startsWith("Project:")) return { category: "project", icon: "project" };
  if (title.startsWith("Section:")) return { category: "project", icon: "section" };
  if (title.startsWith("Skill:")) return { category: "skill", icon: "skill" };
  if (title.startsWith("Command:")) return { category: "command", icon: "command" };
  if (title.startsWith("Plugin:")) return { category: "plugin", icon: "plugin" };

  const serialized = input.serializedText?.trim() ?? "";
  if (serialized.startsWith("@thread:")) return { category: "thread", icon: "thread" };
  if (serialized.startsWith("@project:")) return { category: "project", icon: "project" };
  if (serialized.startsWith("@section:")) return { category: "project", icon: "section" };

  const iconName = input.iconName ?? "";
  if (iconName === "UserRound" || iconName === "MessageSquare") {
    return { category: "thread", icon: "thread" };
  }
  if (iconName === "Folder") return { category: "folder", icon: "folder" };
  if (iconName === "SectionAdd") return { category: "project", icon: "section" };
  if (iconName === "ListTodo") return { category: "command", icon: "command-plan" };
  if (iconName === "Target") return { category: "command", icon: "command-goal" };
  if (iconName === "Terminal") return { category: "command", icon: "command" };

  const fileCandidate = title || serialized.replace(/^@/u, "") || input.textContent || "";
  if (iconName === "Paperclip") {
    return classifyFileDetails(fileCandidate, "attachment");
  }
  if (iconName === "File") {
    return classifyFileDetails(fileCandidate, "file");
  }
  if (iconName === "Zap") {
    return serialized.startsWith("/")
      ? { category: "skill", icon: "skill" }
      : { category: "plugin", icon: "plugin" };
  }

  return { category: "file", icon: "text" };
}

export function classifyMentionPillHints(input: {
  resourceJson?: string | null;
  serializedText?: string | null;
  iconName?: string | null;
  title?: string | null;
  textContent?: string | null;
}): MentionCategoryId {
  return classifyMentionPillDetails(input).category;
}

export function detectMentionSurface(element: Element): MentionSurface {
  const previewSurface = element
    .closest("[data-im-preview-surface]")
    ?.getAttribute("data-im-preview-surface");
  if (
    previewSurface === "timeline" ||
    previewSurface === "composer" ||
    previewSurface === "title" ||
    previewSurface === "compact"
  ) {
    return previewSurface;
  }

  if (element.closest(".bb-thread-title")) {
    return "title";
  }

  if (
    element.closest("[data-promptbox-compact-content]") ||
    element.closest("[data-follow-up-composer]")
  ) {
    return "compact";
  }

  if (
    element.closest("[data-promptbox]") ||
    element.closest("[data-node-view-wrapper]") ||
    element.closest(".ProseMirror")
  ) {
    return "composer";
  }

  if (element.closest("[data-message-column]")) {
    return "timeline";
  }

  const parentClass = element.parentElement?.getAttribute("class") ?? "";
  if (parentClass.includes("prompt-mention-pill]:text-2xs")) {
    return "compact";
  }

  return "timeline";
}
