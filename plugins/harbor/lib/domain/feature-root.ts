/**
 * Where feature folders live, and which projects hold them.
 *
 * Feature folders are bb's working state, and they sit in bb's data directory
 * so they follow bb rather than being guessed from the user's repositories.
 * They must not, however, sit in one of the places bb reserves for itself:
 *
 * - `<dataDir>/worktrees` and `<dataDir>/personal-workspaces` are the legacy
 *   managed-workspace roots;
 * - `<dataDir>/plugins/<id>/host-data` and `<dataDir>/plugins/<id>/bridge-data`
 *   hold a plugin's own private data.
 *
 * A thread started at a path in either place is refused with "inside bb-managed
 * storage but is not a workspace of this project", because bb only honours a
 * workspace it created there. Feature folders are places a person starts
 * conversations in, so they belong beside those reserved roots, not inside
 * them: `<dataDir>/harbor-features/<slug>`.
 *
 * The name carries the plugin on purpose. The data directory is shared by every
 * plugin and by bb itself, so a generic `features` folder would be a promise
 * this plugin cannot keep.
 */

/** The folder under bb's data directory that holds this plugin's features. */
const FEATURES_FOLDER = "harbor-features";

/** The sibling folder under bb's data directory that holds unmaterialized draft features. */
const DRAFTS_FOLDER = "harbor-drafts";

/** Fallback home-folder name when bb's data directory is unavailable. */
export const HOME_FEATURES_FOLDER = "HarborFeatures";

/** Fallback home-folder name for unmaterialized draft features. */
export const HOME_DRAFTS_FOLDER = "HarborDrafts";

/** The data-directory children bb reserves for its own workspaces. */
const RESERVED_WORKSPACE_ROOTS = ["worktrees", "personal-workspaces"] as const;

/** The data-directory children that hold a plugin's private data. */
const PLUGIN_DATA_KINDS = ["host-data", "bridge-data"] as const;

/** The folder a feature's own directory lives in. */
export function featureRootParent(featureRootPath: string): string {
  return parentOf(normalizePath(featureRootPath));
}

export function normalizePath(value: string): string {
  return value.replaceAll("\\", "/").replace(/\/+$/u, "");
}

function normalizePathSegments(value: string): string {
  const normalized = normalizePath(value);
  if (normalized.length === 0) return "";
  const isAbsolute = normalized.startsWith("/");
  const segments: string[] = [];
  for (const part of normalized.split("/")) {
    if (part.length === 0 || part === ".") continue;
    if (part === "..") {
      if (segments.length > 0 && segments[segments.length - 1] !== "..") {
        segments.pop();
      } else if (!isAbsolute) {
        segments.push("..");
      }
      continue;
    }
    segments.push(part);
  }
  const joined = segments.join("/");
  return isAbsolute ? `/${joined}` : joined;
}

/** Whether `path` is `root` itself or sits below it (normalizing `.` and `..`). */
export function isWithinPath(root: string, path: string): boolean {
  const outer = normalizePathSegments(root);
  const inner = normalizePathSegments(path);
  if (outer.length === 0) return false;
  if (outer === "/") return inner.startsWith("/");
  return inner === outer || inner.startsWith(`${outer}/`);
}

/**
 * The folder this plugin's features live in, given bb's data directory.
 *
 * Derived rather than configured: the data directory is whatever bb reports at
 * runtime, and the only thing added is this plugin's own name.
 */
export function featuresFolderIn(dataDir: string): string {
  return `${normalizePath(dataDir)}/${FEATURES_FOLDER}`;
}

export function draftsFolderIn(dataDir: string): string {
  return `${normalizePath(dataDir)}/${DRAFTS_FOLDER}`;
}

/**
 * Derive the drafts container directory corresponding to a resolved features folder.
 */
export function draftsFolderForFeaturesFolder(featuresFolder: string): string {
  const normalized = normalizePath(featuresFolder);
  const slash = normalized.lastIndexOf("/");
  const parent = slash <= 0 ? (slash === 0 ? "/" : "") : normalized.slice(0, slash);
  const base = slash === -1 ? normalized : normalized.slice(slash + 1);
  const child = base === HOME_FEATURES_FOLDER ? HOME_DRAFTS_FOLDER : DRAFTS_FOLDER;
  if (parent === "/") return `/${child}`;
  if (parent.length === 0) return child;
  return `${parent}/${child}`;
}

/**
 * The daemon's data directory, when bb reports a plugin's private data root.
 *
 * A fresh host reports its plugin data dir as
 * `<daemonDataDir>/plugins/<pluginId>/host-data`. Feature folders must live in
 * the daemon's data directory, not inside that private root. A path that does
 * not have that shape is returned unchanged: the answer may already be a daemon
 * root, and tests use plain scratch directories.
 */
export function daemonDataRoot(pluginDataDir: string): string | null {
  const path = normalizePath(pluginDataDir);
  const parts = path.split("/");
  if (parts.length < 3) return null;
  const [, pluginId, kind] = parts.slice(-3);
  if (parts.at(-3) !== "plugins") return path;
  if (pluginId === undefined || pluginId.length === 0) return null;
  if (kind !== "host-data" && kind !== "bridge-data") return null;
  const pluginsIndex = path.lastIndexOf("/plugins/");
  if (pluginsIndex < 0) return null;
  return path.slice(0, pluginsIndex) || "/";
}

/**
 * Why bb would refuse to start a thread at `path`, or null when it would not.
 *
 * Mirrors bb's own rule so a folder this plugin chooses is never one bb
 * reserves. It is a guard, not a second implementation of the rule: the answer
 * is only used to reject a candidate root before anything is created.
 */
export function reservedWorkspaceReason(input: {
  readonly dataDir: string;
  readonly path: string;
}): string | null {
  const dataDir = normalizePath(input.dataDir);
  const path = normalizePath(input.path);
  if (dataDir.length === 0) return null;
  for (const name of RESERVED_WORKSPACE_ROOTS) {
    if (isWithinPath(`${dataDir}/${name}`, path)) {
      return `it is inside ${name}/, where bb keeps its own managed workspaces`;
    }
  }
  const pluginsRoot = `${dataDir}/plugins`;
  if (!isWithinPath(pluginsRoot, path)) return null;
  const relative = path.slice(pluginsRoot.length + 1).split("/");
  const [, kind] = relative;
  if (kind !== undefined && PLUGIN_DATA_KINDS.some((candidate) => candidate === kind)) {
    return `it is inside a plugin's private ${kind}/ directory`;
  }
  return null;
}

/**
 * The bb projects that hold feature folders.
 *
 * Every project whose source is one of the container paths: the current root,
 * and any root a feature folder was created under before the root moved. The
 * project view hides all of them — their rows are folders named after the work,
 * which the feature view already draws by the feature's name.
 */
export function featureContainerProjectIds(input: {
  readonly projects: readonly {
    readonly id: string;
    readonly sources: readonly { readonly path?: string | null }[];
  }[];
  readonly containerPaths: Iterable<string>;
}): string[] {
  const wanted = new Set(
    [...input.containerPaths].map(normalizePath).filter((path) => path.length > 0),
  );
  return input.projects
    .filter((project) =>
      project.sources.some(
        (source) =>
          typeof source.path === "string" && wanted.has(normalizePath(source.path)),
      ),
    )
    .map((project) => project.id);
}

function parentOf(path: string): string {
  const parts = normalizePath(path).split("/");
  parts.pop();
  return parts.join("/") || "/";
}
