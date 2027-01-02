import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

const pluginRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const compileWorkDir = realpathSync(mkdtempSync(path.join(tmpdir(), "harbor-dom-ssr-")));
const compiledOutDir = path.join(compileWorkDir, "out");
const STUB_PREFIX = "harbor-test-stub:";

const STUBBED_PACKAGES = new Set([
  "@get-bb/plugin-sdk/app",
  "@bb-ui/alert",
  "@bb-ui/badge",
  "@bb-ui/button",
  "@bb-ui/checkbox",
  "@bb-ui/tabs",
  "@bb-ui/pill",
  "@bb-ui/icon",
  "@bb-ui/tooltip",
  "@bb-ui/popover",
  "@bb-ui/dropdown-menu",
  "@bb-ui/context-menu",
  "@bb-ui/dialog",
  "@bb-ui/hover-card",
  "@bb-ui/input",
  "@bb-ui/label",
  "@bb-ui/hooks/use-compact-viewport",
  "@bb-ui/hooks/use-media-query",
  "@bb-ui/hooks/use-pointer-coarse",
  "@formkit/auto-animate",
  "sonner",
]);

function compileHarnessModules(): void {
  mkdirSync(compiledOutDir, { recursive: true });
  const tempTsConfigPath = path.join(compileWorkDir, "tsconfig.json");
  writeFileSync(
    tempTsConfigPath,
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        jsx: "react-jsx",
        lib: ["ES2022", "DOM"],
        types: ["node"],
        typeRoots: [path.join(pluginRoot, "node_modules/@types")],
        rootDir: pluginRoot,
        paths: {
          "@bb-ui/*": [path.join(pluginRoot, "bb-ui/components/ui/*")],
          "@/*": [path.join(pluginRoot, "*")],
        },
        noEmit: false,
        rewriteRelativeImportExtensions: true,
        skipLibCheck: true,
        verbatimModuleSyntax: false,
        outDir: compiledOutDir,
      },
      include: [
        path.join(pluginRoot, "styles.d.ts"),
        path.join(pluginRoot, "components/settings/settings-tabs.tsx"),
        path.join(pluginRoot, "components/settings/workspace-row-preview.tsx"),
        path.join(pluginRoot, "components/inbox/features-switch.tsx"),
        path.join(pluginRoot, "components/inbox/thread-row-lines.tsx"),
        path.join(pluginRoot, "components/inbox/thread-row-link.tsx"),
        path.join(pluginRoot, "components/inbox/thread-menu-items.tsx"),
        path.join(pluginRoot, "components/inbox/row-metadata.tsx"),
        path.join(pluginRoot, "components/inbox/row-controls.tsx"),
        path.join(pluginRoot, "components/inbox/rollup-badge.tsx"),
        path.join(pluginRoot, "components/inbox/hover-preview-builders.ts"),
        path.join(pluginRoot, "components/inbox/workspace-row.tsx"),
        path.join(pluginRoot, "components/inbox/tree-row-handlers-context.tsx"),
        path.join(pluginRoot, "components/inbox/view-state-context.tsx"),
        path.join(pluginRoot, "lib/domain/preferences.ts"),
        path.join(pluginRoot, "lib/domain/rollup.ts"),
        path.join(pluginRoot, "components/header/use-workspace-header-layout.ts"),
        path.join(pluginRoot, "components/header/all-conversations-actions.tsx"),
        path.join(pluginRoot, "components/header/all-conversations-row.tsx"),
        path.join(pluginRoot, "components/header/workspace-tab-item.tsx"),
        path.join(pluginRoot, "components/header/workspace-family-menu.tsx"),
        path.join(pluginRoot, "components/header/workspace-family-subbar.tsx"),
        path.join(pluginRoot, "components/header/workspace-compact-tab-chip.tsx"),
        path.join(pluginRoot, "components/header/AllConversationsMenu.tsx"),
        path.join(pluginRoot, "components/header/WorkspaceTabStrip.tsx"),
        path.join(pluginRoot, "components/header/WorkspaceMenu.tsx"),
        path.join(pluginRoot, "components/thread-context/family-segment.tsx"),
        path.join(pluginRoot, "components/ui/scroll-strip.tsx"),
        path.join(pluginRoot, "components/ui/menu.tsx"),
        path.join(pluginRoot, "components/ui/popover.tsx"),
        path.join(pluginRoot, "components/ui/tooltip.tsx"),
        path.join(pluginRoot, "components/ui/modal.tsx"),
      ],
    }),
  );
  execFileSync(path.join(pluginRoot, "node_modules/.bin/tsc"), ["-p", tempTsConfigPath], {
    cwd: pluginRoot,
    encoding: "utf8",
  });
  writeFileSync(path.join(compiledOutDir, "package.json"), '{"type":"module"}\n');
  symlinkSync(
    path.join(pluginRoot, "node_modules"),
    path.join(compiledOutDir, "node_modules"),
    "dir",
  );
}

function resolveCompiledFile(basePath: string): string | null {
  const normalizedBase = basePath.replace(/\.(?:tsx|ts|js)$/, "");
  const candidates = [
    `${normalizedBase}.js`,
    path.join(normalizedBase, "index.js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return pathToFileURL(candidate).href;
    }
  }
  return null;
}

compileHarnessModules();

after(() => {
  rmSync(compileWorkDir, { recursive: true, force: true });
});

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) {
      return { url: `${STUB_PREFIX}css`, shortCircuit: true };
    }
    if (STUBBED_PACKAGES.has(specifier)) {
      return { url: `${STUB_PREFIX}${specifier}`, shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      const resolved = resolveCompiledFile(path.join(compiledOutDir, specifier.slice(2)));
      if (resolved !== null) return nextResolve(resolved, context);
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file://")
    ) {
      const parentFs = fileURLToPath(context.parentURL);
      if (parentFs.startsWith(compiledOutDir)) {
        const resolved = resolveCompiledFile(path.resolve(path.dirname(parentFs), specifier));
        if (resolved !== null) return nextResolve(resolved, context);
      }
    }
    if (context.parentURL?.startsWith(STUB_PREFIX)) {
      return nextResolve(specifier, {
        ...context,
        parentURL: pathToFileURL(path.join(pluginRoot, "package.json")).href,
      });
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith(STUB_PREFIX)) {
      const id = url.slice(STUB_PREFIX.length);
      return {
        format: "module",
        shortCircuit: true,
        source: stubModuleFor(id),
      };
    }
    return nextLoad(url, context);
  },
});

function stubModuleFor(id: string): string {
  if (id === "@get-bb/plugin-sdk/app") {
    return `
import { createElement } from "react";
export function useSdk() {
  return {
    threads: {
      pin: async () => {},
      unpin: async () => {},
      markRead: async () => {},
      markUnread: async () => {},
      update: async () => {},
      archive: async () => {},
    },
  };
}
export function useBbNavigate() {
  return { toThread: () => {}, toCompose: () => {}, toPluginPanel: () => {} };
}
export function experimental_useSidebarThreadSplit(threadId) {
  return {
    isAvailable: true,
    layout: null,
    splitProps: { "data-split-source": threadId, draggable: true },
  };
}
export function ThreadTitle({ threadId }) {
  return createElement("span", { "data-thread-title": threadId }, threadId);
}
export function UrlLink({ href, children, ...rest }) {
  return createElement("a", { href, ...rest }, children);
}
export function experimental_ProviderIcon({ provider, providerKind: _pk, threadId: _tid, className, ...rest }) {
  return createElement("span", { "data-provider-icon": provider?.id ?? "unknown", className, ...rest });
}
export function experimental_Icon({ name, fallback: _fallback, className, ...rest }) {
  return createElement("svg", { "data-bb-icon": name, className, ...rest });
}
export function experimental_ThreadStatusGlyph({ indicator, size, className }) {
  return createElement("span", { "data-thread-status-glyph": indicator, "data-size": size, className });
}
export const experimental_THREAD_ACTION_GROUPS = {
  open: "1_open",
  state: "1_state",
  organize: "2_organize",
  settings: "3_settings",
  lifecycle: "4_lifecycle",
};
export function experimental_ThreadActionsContextMenu({ thread, inline, experimental_bulkThreads, children }) {
  return createElement(
    "div",
    {
      "data-host-thread-context-menu": thread.id,
      "data-inline-keys": (inline ?? []).map((item) => item.key).join(","),
      "data-bulk-count": experimental_bulkThreads?.length ?? 0,
    },
    children,
  );
}
export function experimental_ThreadActionsMenu({ thread, inline, trigger }) {
  return trigger({
    "data-host-thread-menu": thread.id,
    "data-inline-keys": (inline ?? []).map((item) => item.key).join(","),
  });
}
export function experimental_useThreadActions(thread, options) {
  if (typeof globalThis.__harborStubThreadActions === "function") {
    return globalThis.__harborStubThreadActions(thread, options);
  }
  return [
    {
      key: "bb--core/copy-link",
      pluginId: "bb--core",
      group: experimental_THREAD_ACTION_GROUPS.open,
      action: {
        label: "Copy link",
        icon: "Link",
        run: async () => {
          globalThis.__harborStubActionRuns?.push("copy-link:" + thread.id);
        },
      },
    },
    {
      key: "harbor/harbor-copy-id",
      pluginId: "harbor",
      group: experimental_THREAD_ACTION_GROUPS.open,
      action: {
        label: "Copy thread ID",
        icon: "Copy",
        run: async () => {
          globalThis.__harborStubActionRuns?.push("copy-id:" + thread.id);
        },
      },
    },
    {
      key: "bb--core/rename",
      pluginId: "bb--core",
      group: experimental_THREAD_ACTION_GROUPS.organize,
      action: {
        label: "Rename",
        icon: "Edit",
        run: async () => {
          options?.requestRename?.(thread.id);
        },
      },
    },
    {
      key: "harbor/harbor-feature-link",
      pluginId: "harbor",
      group: experimental_THREAD_ACTION_GROUPS.organize,
      action: {
        label: "Link to Feature",
        icon: "Layers",
        choices: {
          heading: "Link to Feature",
          hint: "Links without moving workspaces",
          items: [
            { id: "feat_alpha", label: "Alpha Rollout", icon: "Layers" },
            { id: "feat_beta", label: "Beta Checkout", icon: "Layers", selected: true },
          ],
        },
        run: async (value) => {
          globalThis.__harborStubActionRuns?.push("link:" + thread.id + ":" + (value ?? ""));
        },
      },
    },
    {
      key: "harbor/harbor-snooze-tomorrow",
      pluginId: "harbor",
      group: experimental_THREAD_ACTION_GROUPS.lifecycle,
      action: {
        label: "Snooze until tomorrow",
        icon: "Clock",
        disabled: true,
        detail: "Thread is working or waiting",
        run: async () => {},
      },
    },
    {
      key: "harbor/harbor-settle",
      pluginId: "harbor",
      group: experimental_THREAD_ACTION_GROUPS.lifecycle,
      action: {
        label: "Settle thread",
        icon: "Archive",
        disabled: true,
        detail: "Active subthread in another workspace is working or waiting",
        run: async () => {},
      },
    },
    {
      key: "bb--core/delete",
      pluginId: "bb--core",
      group: experimental_THREAD_ACTION_GROUPS.lifecycle,
      action: {
        label: "Delete thread",
        icon: "Trash2",
        variant: "destructive",
        run: async () => {
          globalThis.__harborStubActionRuns?.push("delete:" + thread.id);
        },
      },
    },
  ];
}
export function useBbContext() {
  return { threadId: null };
}
export function experimental_useArchiveEnvironmentThreads() {
  return async () => {};
}
export function experimental_useProviders() {
  return { providers: [] };
}
export function experimental_useSidebarThreads() {
  return { threads: [], projects: [] };
}
export function useRealtime() {}
export function useRealtimeConnectionState() {
  return "connected";
}
export function useRpc() {
  return { call: async () => ({}) };
}
export function experimental_useRpcKeyedQuery() {
  return { data: undefined, error: null, isLoading: false, refetch: async () => {} };
}
export async function experimental_copyToClipboard() {
  return true;
}
`;
  }
  if (id === "@bb-ui/button") {
    return `
import { createElement, forwardRef } from "react";
export const Button = forwardRef(function Button({ variant, size, asChild: _asChild, children, className, ...rest }, ref) {
  return createElement("button", { ref, "data-bb-button": variant ?? "default", "data-size": size ?? "default", className, ...rest }, children);
});
`;
  }
  if (id === "@bb-ui/tabs") {
    return `
import { createElement } from "react";
export function Tabs({ value, children, className }) {
  return createElement("div", { "data-bb-tabs": "", "data-value": value, className }, children);
}
export function TabsList({ children, className, ...rest }) {
  return createElement("div", { role: "tablist", className, ...rest }, children);
}
export function TabsTrigger({ value, children, className, ...rest }) {
  return createElement("button", { type: "button", role: "tab", "data-value": value, className, ...rest }, children);
}
export function TabsContent({ value, forceMount, children, className, ...rest }) {
  return createElement("div", {
    role: "tabpanel",
    "data-value": value,
    "data-force-mount": forceMount ? "true" : undefined,
    className,
    ...rest,
  }, children);
}
`;
  }
  if (id === "@bb-ui/pill") {
    return `
import { createElement } from "react";
export function Pill({ children, className, variant, size }) {
  return createElement("span", { "data-bb-pill": variant ?? "default", "data-size": size, className }, children);
}
`;
  }
  if (id === "@bb-ui/input") {
    return `
import { createElement, forwardRef } from "react";
import { twMerge } from "tailwind-merge";
export const Input = forwardRef(function Input({ className, ...props }, ref) {
  return createElement("input", {
    ref,
    ...props,
    className: twMerge(
      "h-9 max-md:pointer-coarse:h-10 text-sm max-md:pointer-coarse:text-base",
      className,
    ),
  });
});
`;
  }
  if (id === "@bb-ui/label") {
    return `
import { createElement } from "react";
export function Label({ children, ...rest }) {
  return createElement("span", { "data-bb-label": "", ...rest }, children);
}
`;
  }
  if (id === "@bb-ui/icon") {
    return `
import { createElement } from "react";
export function Icon({ name, className, ...rest }) {
  return createElement("svg", { "data-bb-icon": name, className, ...rest });
}
`;
  }
  if (id === "@bb-ui/alert") {
    return `
import { createElement } from "react";
export function Alert({ children, ...rest }) { return createElement("div", { role: "alert", ...rest }, children); }
export function AlertDescription({ children, ...rest }) { return createElement("p", rest, children); }
`;
  }
  if (id === "@bb-ui/checkbox") {
    return `
import { createElement } from "react";
export function Checkbox({ checked, onCheckedChange: _onChange, ...rest }) {
  return createElement("input", { type: "checkbox", checked: Boolean(checked), readOnly: true, ...rest });
}
`;
  }
  if (id === "@bb-ui/badge") {
    return `
import { createElement } from "react";
export function Badge({ children, className, variant, ...rest }) {
  return createElement("span", { "data-bb-badge": variant ?? "default", className, ...rest }, children);
}
`;
  }
  if (id === "@bb-ui/hooks/use-compact-viewport") {
    return `export function useIsCompactViewport() { return Boolean(globalThis.__harborStubCompactViewport); }`;
  }
  if (id === "@bb-ui/hooks/use-media-query") {
    return `export function useMediaQuery() { return false; }`;
  }
  if (id === "@bb-ui/hooks/use-pointer-coarse") {
    return `export function usePointerCoarse() { return Boolean(globalThis.__harborStubPointerCoarse); }`;
  }
  if (id === "@formkit/auto-animate") {
    return `export function autoAnimate() { return { destroy() {} }; }`;
  }
  if (id === "sonner") {
    return `export const toast = { success() {}, error() {}, info() {} };`;
  }
  if (id === "@bb-ui/tooltip") {
    return `
import { createElement, Fragment } from "react";
export function TooltipProvider({ children }) { return createElement(Fragment, null, children); }
export function Tooltip({ children }) { return createElement(Fragment, null, children); }
export function TooltipTrigger({ asChild, children, ...rest }) {
  return asChild ? children : createElement("span", rest, children);
}
export function TooltipContent({ children, ...rest }) {
  return createElement("div", { "data-stub-portal": "tooltip", ...rest }, children);
}
`;
  }
  if (id === "@bb-ui/popover") {
    return `
import { createElement, Fragment } from "react";
export function Popover({ children }) { return createElement(Fragment, null, children); }
export function PopoverTrigger({ asChild, children, ...rest }) {
  return asChild ? children : createElement("button", { type: "button", ...rest }, children);
}
export function PopoverContent({
  children,
  align: _a,
  sideOffset: _s,
  onPointerDownOutside: _p,
  onInteractOutside: _i,
  onFocusOutside: _f,
  ...rest
}) {
  return createElement("div", { "data-stub-portal": "popover", ...rest }, children);
}
`;
  }
  if (id === "@bb-ui/dropdown-menu") {
    return `
import { createElement, Fragment } from "react";
const box = (role) => ({ children, onSelect, mobileTitle, collisionPadding, sideOffset, variant, ...rest }) =>
  createElement("div", { "data-stub-dropdown": role, ...rest }, children);
export function DropdownMenu({ children }) { return createElement(Fragment, null, children); }
export function DropdownMenuTrigger({ asChild, children }) { return asChild ? children : createElement("span", null, children); }
export function DropdownMenuPortal({ children }) { return createElement(Fragment, null, children); }
export const DropdownMenuContent = box("content");
export const DropdownMenuItem = ({ children, onSelect, mobileTitle, collisionPadding, sideOffset, variant, ...rest }) => {
  const label = children?.props?.label;
  if (typeof label === "string" && typeof onSelect === "function" && globalThis.__harborStubMenuHandlers) {
    globalThis.__harborStubMenuHandlers.set(label, onSelect);
  }
  return createElement("div", { "data-stub-dropdown": "item", ...rest }, children);
};
export const DropdownMenuCheckboxItem = box("checkbox");
export const DropdownMenuLabel = box("label");
export const DropdownMenuRadioGroup = box("radiogroup");
export const DropdownMenuRadioItem = box("radio");
export const DropdownMenuSeparator = box("separator");
export function DropdownMenuSub({ children }) { return createElement(Fragment, null, children); }
export const DropdownMenuSubTrigger = box("subtrigger");
export const DropdownMenuSubContent = box("subcontent");
`;
  }
  if (id === "@bb-ui/context-menu") {
    return `
import { createElement, Fragment } from "react";
const box = (role) => ({ children, ...rest }) => createElement("div", { "data-stub-context": role, ...rest }, children);
export function ContextMenu({ children }) { return createElement(Fragment, null, children); }
export function ContextMenuTrigger({ asChild, children }) { return asChild ? children : createElement("span", null, children); }
export function ContextMenuPortal({ children }) { return createElement(Fragment, null, children); }
export const ContextMenuContent = box("content");
export const ContextMenuItem = box("item");
export const ContextMenuCheckboxItem = box("checkbox");
export const ContextMenuRadioGroup = box("radiogroup");
export const ContextMenuRadioItem = box("radio");
export const ContextMenuSeparator = box("separator");
export function ContextMenuSub({ children }) { return createElement(Fragment, null, children); }
export const ContextMenuSubTrigger = box("subtrigger");
export const ContextMenuSubContent = box("subcontent");
`;
  }
  if (id === "@bb-ui/dialog") {
    return `
import { createElement, Fragment } from "react";
export function Dialog({ open, children }) { return open ? createElement(Fragment, null, children) : null; }
export function DialogContent({
  children,
  hideCloseButton,
  compactContentClassName,
  onEscapeKeyDown: _onEscapeKeyDown,
  onPointerDownOutside: _onPointerDownOutside,
  onInteractOutside: _onInteractOutside,
  ...rest
}) {
  return createElement("div", { role: "dialog", "data-stub-portal": "dialog", ...rest }, children);
}
export function DialogTitle({ children, ...rest }) { return createElement("h2", rest, children); }
export function DialogDescription({ children, ...rest }) { return createElement("p", rest, children); }
export function DialogClose({ children, ...rest }) { return createElement("button", rest, children); }
`;
  }
  if (id === "@bb-ui/hover-card") {
    return `
import { createElement, Fragment } from "react";
export function HoverCard({ children }) { return createElement(Fragment, null, children); }
export function HoverCardTrigger({ asChild, children }) { return asChild ? children : createElement("span", null, children); }
export function HoverCardContent({ children, side: _s, align: _a, sideOffset: _so, collisionPadding: _cp, ...rest }) {
  return createElement("div", { "data-stub-portal": "hover-card", ...rest }, children);
}
`;
  }
  return "export {};";
}

const compiledImport = (rel: string) =>
  import(pathToFileURL(path.join(compiledOutDir, rel)).href);

const [
  { ThreadRowLines },
  { FeaturesSwitch },
  { ThreadRowLink },
  { buildHarborInlineThreadActions, buildTreeRowLocalInlineActions, ThreadRowMenu },
  { SettingsTabs },
  { ChangeCounts, HostDeviceBadge, WorkspaceConflictBadge },
  { ThreadLocation },
  { RollupJump },
  { buildWorkspaceHoverPreview },
  { WorkspaceRow },
  { TreeActionsProvider, TreeLiveStateProvider },
  { HarborViewStateProvider },
  { resolveHarborPreferences },
  { rollupThreads },
  {
    WorkspaceTabItem,
    TAB_FLOOR_SIZER_CLASS,
    workspaceTabSizingClass,
  },
  { WorkspaceFamilySubbar },
  { FamilyDrilldownBody, WorkspaceFamilyMenu },
  { AllConversationsMenu },
  { ThreadActionDrilldownBody, buildWorkspaceTabLocalInlineActions },
  { WorkspaceTabStrip },
  { WorkspaceMenu },
  { useWorkspaceHeaderLayout },
  { resolveFamilySegmentVisibility },
  { ScrollStrip },
  { WorkspaceCompactTabBar, WorkspaceTabSwitcher },
  { OVERLAY_Z_VALUES, Z_DIALOG, Z_DIALOG_POPOVER, Z_HOVER, Z_MENU, Z_SUBMENU, Z_TOOLTIP },
  { Menu, MENU_CONTENT_CLASS, MENU_SUBMENU_CLASS },
  { Popover, PopoverContent, PopoverTrigger },
  { HarborTooltip },
  { Modal },
  { overlayCoordinator },
  { resolveSidebarRowLayout },
  { familyStatusPresentation },
  { WorkspaceRowsPreview },
] = await Promise.all([
  compiledImport("components/inbox/thread-row-lines.js"),
  compiledImport("components/inbox/features-switch.js"),
  compiledImport("components/inbox/thread-row-link.js"),
  compiledImport("components/inbox/thread-menu-items.js"),
  compiledImport("components/settings/settings-tabs.js"),
  compiledImport("components/inbox/row-metadata.js"),
  compiledImport("components/inbox/row-controls.js"),
  compiledImport("components/inbox/rollup-badge.js"),
  compiledImport("components/inbox/hover-preview-builders.js"),
  compiledImport("components/inbox/workspace-row.js"),
  compiledImport("components/inbox/tree-row-handlers-context.js"),
  compiledImport("components/inbox/view-state-context.js"),
  compiledImport("lib/domain/preferences.js"),
  compiledImport("lib/domain/rollup.js"),
  compiledImport("components/header/workspace-tab-item.js"),
  compiledImport("components/header/workspace-family-subbar.js"),
  compiledImport("components/header/workspace-family-menu.js"),
  compiledImport("components/header/AllConversationsMenu.js"),
  compiledImport("components/header/all-conversations-actions.js"),
  compiledImport("components/header/WorkspaceTabStrip.js"),
  compiledImport("components/header/WorkspaceMenu.js"),
  compiledImport("components/header/use-workspace-header-layout.js"),
  compiledImport("components/thread-context/family-segment.js"),
  compiledImport("components/ui/scroll-strip.js"),
  compiledImport("components/header/workspace-compact-tab-chip.js"),
  compiledImport("components/ui/overlay-layers.js"),
  compiledImport("components/ui/menu.js"),
  compiledImport("components/ui/popover.js"),
  compiledImport("components/ui/tooltip.js"),
  compiledImport("components/ui/modal.js"),
  compiledImport("lib/ui/overlay-coordinator.js"),
  compiledImport("lib/domain/thread-row-layout.js"),
  compiledImport("lib/domain/family-status.js"),
  compiledImport("components/settings/workspace-row-preview.js"),
]);

const makeThread = (overrides: Record<string, unknown> = {}) =>
  ({
    id: "thr_example_1",
    projectId: "proj_example_1",
    environment: { id: "env_example_1", branchName: "feat/demo", isWorktree: false },
    providerId: "claude-code",
    title: "Example Thread Title",
    displayTitle: "Example Thread Title",
    href: "/projects/proj_example_1/threads/thr_example_1",
    indicator: "idle",
    hasPendingInteraction: false,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_100_000,
    lastReadAt: 1_700_000_050_000,
    host: null,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
    },
    ...overrides,
  }) as never;

interface MiniNode {
  nodeType: number;
  tagName?: string;
  attributes: Record<string, string>;
  children: MiniNode[];
  parentNode: MiniNode | null;
  textContent: string;
}

function createMiniDocument() {
  let ownerDoc!: Document;
  const makeNode = (tagName: string): HTMLElement & MiniNode => {
    const attributes: Record<string, string> = {};
    const children: MiniNode[] = [];
    const node: MiniNode & Record<string, unknown> = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      attributes,
      children,
      parentNode: null,
      ownerDocument: ownerDoc,
      style: {
        setProperty() {},
        removeProperty() {},
      },
      textContent: "",
      namespaceURI: "http://www.w3.org/1999/xhtml",
      appendChild(child: MiniNode) {
        child.parentNode = node;
        children.push(child);
        return child;
      },
      insertBefore(child: MiniNode, before: MiniNode | null) {
        child.parentNode = node;
        const idx = before === null ? -1 : children.indexOf(before);
        if (idx === -1) children.push(child);
        else children.splice(idx, 0, child);
        return child;
      },
      removeChild(child: MiniNode) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      setAttribute(name: string, value: string) {
        attributes[name] = String(value);
      },
      removeAttribute(name: string) {
        delete attributes[name];
      },
      getAttribute(name: string) {
        return attributes[name] ?? null;
      },
      addEventListener() {},
      removeEventListener() {},
      focus() {},
      blur() {},
      closest() {
        return null;
      },
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
      getBoundingClientRect() {
        return { width: 0, height: 0, left: 0, right: 0, top: 0, bottom: 0 };
      },
      contains(target: MiniNode) {
        if (target === node) return true;
        return children.some((c) => c === target);
      },
    };
    return node as unknown as HTMLElement & MiniNode;
  };
  const doc = {
    createElement: makeNode,
    createElementNS: (_ns: string, tag: string) => makeNode(tag),
    createTextNode(text: string) {
      return {
        nodeType: 3,
        attributes: {},
        children: [],
        parentNode: null,
        textContent: text,
      };
    },
    body: null as unknown as HTMLElement & MiniNode,
    activeElement: null,
    HTMLIFrameElement: class {},
    defaultView: { HTMLIFrameElement: class {} },
    addEventListener() {},
    removeEventListener() {},
  };
  ownerDoc = doc as unknown as Document;
  doc.body = makeNode("body");
  return ownerDoc;
}

function collectElements(node: MiniNode, predicate: (el: MiniNode) => boolean, out: MiniNode[] = []) {
  if (node.nodeType === 1 && predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

describe("DOM and CSS invariants (historical UI & overlay fixes)", () => {
  it("1c6c671: keeps ThreadRowLines content pointer-events-none above a full-row z-[1] anchor", () => {
    const defaultLayout = resolveSidebarRowLayout(undefined);
    const defaultHtml = renderToStaticMarkup(
      createElement(ThreadRowLines, {
        layout: defaultLayout,
        slots: {
          title: createElement("span", null, "Build fix"),
          branch: createElement("span", null, "main"),
        },
        actionsOverlay: createElement("button", { type: "button" }, "Pin"),
        hoverActionsRevealed: true,
      }),
    );
    assert.match(defaultHtml, /class="pointer-events-none relative flex min-w-0 flex-col"/);
    assert.match(defaultHtml, /data-harbor-row-line="top"/);

    // When `time` is not on the top lane, ThreadRowLines floats hover actions as `pointer-events-auto`.
    const floatingLayout = resolveSidebarRowLayout({
      top: ["status", "title"],
      middle: ["time", "branch"],
      bottom: [],
      hidden: [],
      keep: [],
    });
    const floatingHtml = renderToStaticMarkup(
      createElement(ThreadRowLines, {
        layout: floatingLayout,
        slots: {
          title: createElement("span", null, "Build fix"),
          branch: createElement("span", null, "main"),
        },
        actionsOverlay: createElement("button", { type: "button" }, "Pin"),
        hoverActionsRevealed: true,
      }),
    );
    assert.match(floatingHtml, /data-harbor-floating-actions=""/);
    assert.match(floatingHtml, /pointer-events-auto/);

    const anchorHtml = renderToStaticMarkup(
      createElement(ThreadRowLink, {
        thread: makeThread({ id: "thr_anchor_1" }),
        active: true,
        ariaLabel: "Example Thread Title",
        onNavigate: () => {},
      }),
    );
    assert.match(anchorHtml, /<a\s/);
    assert.match(anchorHtml, /data-sidebar-thread-shortcut-target=""/);
    assert.match(anchorHtml, /data-sidebar-thread-id="thr_anchor_1"/);
    assert.match(anchorHtml, /aria-current="page"/);
    assert.match(anchorHtml, /absolute inset-0 z-\[1\]/);

    const childSource = readFileSync(
      path.join(pluginRoot, "components/inbox/thread-child-row.tsx"),
      "utf8",
    );
    const wsSource = readFileSync(
      path.join(pluginRoot, "components/inbox/workspace-row.tsx"),
      "utf8",
    );
    assert.match(childSource, /<ThreadRowLink[\s\S]*?\/>/);
    assert.match(childSource, /pointer-events-none relative min-w-0 flex-1/);
    assert.match(wsSource, /"absolute inset-0 z-\[1\] rounded-md/);
    assert.match(wsSource, /pointer-events-none relative flex size-4 shrink-0/);
  });

  it("0bdcf5e / 1aab8db / fd904a4 / c7f3852: enforces strict overlay z-index hierarchy and scoped popper CSS", async () => {
    assert.ok(OVERLAY_Z_VALUES.hover < OVERLAY_Z_VALUES.dialog);
    assert.ok(OVERLAY_Z_VALUES.dialog < OVERLAY_Z_VALUES.menu);
    assert.ok(OVERLAY_Z_VALUES.menu < OVERLAY_Z_VALUES.submenu);
    assert.ok(OVERLAY_Z_VALUES.submenu < OVERLAY_Z_VALUES.dialogPopover);
    assert.ok(OVERLAY_Z_VALUES.dialogPopover < OVERLAY_Z_VALUES.tooltip);

    assert.equal(Z_HOVER, "z-[45]");
    assert.equal(Z_DIALOG, "z-50");
    assert.equal(Z_MENU, "z-[80]");
    assert.equal(Z_SUBMENU, "z-[85]");
    assert.equal(Z_DIALOG_POPOVER, "z-[100]");
    assert.equal(Z_TOOLTIP, "z-[110]");
    assert.ok(MENU_CONTENT_CLASS.includes(Z_MENU));
    assert.ok(MENU_SUBMENU_CLASS.includes(Z_SUBMENU));

    const css = readFileSync(
      path.join(pluginRoot, "components/inbox/sidebar-geometry.css"),
      "utf8",
    );
    assert.match(
      css,
      new RegExp(
        `\\[data-radix-popper-content-wrapper\\]:has\\(\\[data-bb-plugin="harbor"\\]\\)\\s*\\{[\\s\\S]*?z-index:\\s*${OVERLAY_Z_VALUES.menu}\\s*!important`,
      ),
    );
    const tierPairs: readonly [string, number][] = [
      ["hover", OVERLAY_Z_VALUES.hover],
      ["menu", OVERLAY_Z_VALUES.menu],
      ["submenu", OVERLAY_Z_VALUES.submenu],
      ["dialog-popover", OVERLAY_Z_VALUES.dialogPopover],
      ["tooltip", OVERLAY_Z_VALUES.tooltip],
    ];
    for (const [tier, expectedZ] of tierPairs) {
      assert.match(
        css,
        new RegExp(
          `\\[data-radix-popper-content-wrapper\\]:has\\(\\[data-harbor-overlay="${tier}"\\]\\)\\s*\\{[\\s\\S]*?z-index:\\s*${expectedZ}\\s*!important`,
        ),
        `sidebar-geometry.css must bind overlay tier "${tier}" to ${expectedZ}`,
      );
    }

    const unscopedMatches = css.match(/\[data-radix-popper-content-wrapper\]\s*\{/g);
    assert.equal(unscopedMatches, null);

    overlayCoordinator.reset();
    const globals = globalThis as {
      IS_REACT_ACT_ENVIRONMENT?: boolean;
      document?: Document;
      window?: unknown;
    };
    const prevAct = globals.IS_REACT_ACT_ENVIRONMENT;
    const prevDoc = globals.document;
    const prevWindow = globals.window;
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    let clientRoot: ReturnType<typeof createRoot> | null = null;
    try {
      const tooltipHtml = renderToStaticMarkup(
        createElement(
          HarborTooltip,
          { content: "Helpful tip" },
          createElement("button", { type: "button" }, "Target"),
        ),
      );
      assert.match(tooltipHtml, /data-harbor-overlay="tooltip"/);
      assert.match(tooltipHtml, /z-\[110\]/);

      const menuHtml = renderToStaticMarkup(
        createElement(
          Menu,
          {
            label: "Row actions",
            trigger: createElement("button", { type: "button" }, "Menu"),
          },
          createElement("span", null, "Item"),
        ),
      );
      assert.match(menuHtml, /data-harbor-overlay="menu"/);
      assert.match(menuHtml, /z-\[80\]/);

      const popoverOutsideHtml = renderToStaticMarkup(
        createElement(
          Popover,
          null,
          createElement(PopoverTrigger, null, "Open"),
          createElement(PopoverContent, null, "Body"),
        ),
      );
      assert.match(popoverOutsideHtml, /data-harbor-overlay="menu"/);
      assert.match(popoverOutsideHtml, /z-\[80\]/);

      // Mount a live Modal + Popover via client React so DialogOverlayLifecycle runs and
      // promotes PopoverContent to the `dialog-popover` z-[100] tier above the z-50 Modal.
      const doc = createMiniDocument();
      globals.document = doc;
      globals.window = { HTMLIFrameElement: class {} };
      const container = doc.createElement("div");
      doc.body.appendChild(container);
      clientRoot = createRoot(container);
      await act(async () => {
        clientRoot?.render(
          createElement(
            Modal,
            { open: true, title: "Confirm action", onClose: () => {} },
            createElement(
              Popover,
              null,
              createElement(PopoverTrigger, null, "Open"),
              createElement(PopoverContent, null, "Inside modal"),
            ),
          ),
        );
      });
      const rootNode = container as unknown as MiniNode;
      const dialogs = collectElements(rootNode, (el) => el.attributes.role === "dialog");
      assert.equal(dialogs.length, 1);
      assert.match(dialogs[0]?.attributes.class ?? "", /\bz-50\b/);

      const popovers = collectElements(
        rootNode,
        (el) => el.attributes["data-stub-portal"] === "popover",
      );
      assert.equal(popovers.length, 1);
      assert.equal(popovers[0]?.attributes["data-harbor-overlay"], "dialog-popover");
      assert.match(popovers[0]?.attributes.class ?? "", /z-\[100\]/);
    } finally {
      if (clientRoot !== null) {
        act(() => {
          clientRoot?.unmount();
        });
      }
      globals.IS_REACT_ACT_ENVIRONMENT = prevAct;
      globals.document = prevDoc;
      globals.window = prevWindow;
      overlayCoordinator.reset();
    }
  });

  it("22d9cad: renders wrappable mobile-safe settings tabs with preserved inactive panels", () => {
    const html = renderToStaticMarkup(
      createElement(SettingsTabs, {
        activeTab: "sidebar",
        onTabChange: () => {},
        sections: [
          {
            id: "sidebar",
            label: "Sidebar & Layout",
            content: createElement("div", null, "Sidebar panel"),
          },
          {
            id: "agent-features",
            label: "Agent & Features",
            badgeCount: 2,
            content: createElement("div", null, "Agent panel"),
          },
          {
            id: "diagnostics",
            label: "Diagnostics",
            content: createElement("div", null, "Diag panel"),
          },
        ],
      }),
    );
    const tablistMatch = html.match(/<div[^>]*role="tablist"[^>]*class="([^"]*)"/);
    assert.ok(tablistMatch?.[1]);
    assert.ok(tablistMatch[1].includes("flex-wrap"));
    assert.ok(tablistMatch[1].includes("h-auto w-full"));
    assert.match(html, /role="tab"[^>]*class="[^"]*shrink-0[^"]*whitespace-nowrap/);
    assert.match(html, /data-force-mount="true"/);
    assert.match(html, /data-\[state=inactive\]:hidden/);
  });

  it("9a479d7 / 2becce5 / 8fcbe07: keeps workspace tab floor sizing and short-tab shrink accurate", () => {
    assert.equal(workspaceTabSizingClass({ isPinned: true, singleScrollingTab: false }), "");
    assert.equal(workspaceTabSizingClass({ isPinned: false, singleScrollingTab: true }), "shrink");
    assert.equal(
      workspaceTabSizingClass({ isPinned: false, singleScrollingTab: false }),
      "shrink min-w-auto",
    );

    const status = familyStatusPresentation("inactive");
    const longUnpinnedHtml = renderToStaticMarkup(
      createElement(WorkspaceTabItem, {
        tab: {
          thread: makeThread({
            id: "thr_long",
            displayTitle: "Very long investigation tab",
            isPinned: false,
          }),
          status,
          childCount: 2,
        },
        tabs: [],
        active: true,
        closable: true,
        singleScrollingTab: false,
        providerInfoById: new Map(),
      }),
    );
    assert.match(longUnpinnedHtml, /role="tab"/);
    assert.match(longUnpinnedHtml, /aria-selected="true"/);
    assert.match(longUnpinnedHtml, /absolute inset-0 z-\[1\]/);
    assert.match(longUnpinnedHtml, /shrink min-w-auto/);
    assert.match(longUnpinnedHtml, /max-h-5 truncate/);
    assert.ok(longUnpinnedHtml.includes("whitespace-nowrap"));
    assert.ok(longUnpinnedHtml.includes(TAB_FLOOR_SIZER_CLASS));

    const pinnedHtml = renderToStaticMarkup(
      createElement(WorkspaceTabItem, {
        tab: {
          thread: makeThread({ id: "thr_pinned", displayTitle: "Pinned", isPinned: true }),
          status,
          childCount: 0,
        },
        tabs: [],
        active: false,
        closable: false,
        singleScrollingTab: false,
        providerInfoById: new Map(),
      }),
    );
    assert.ok(!pinnedHtml.includes("max-w-26"));
    assert.ok(!pinnedHtml.includes("shrink min-w-auto"));
    assert.match(pinnedHtml, /max-h-5 truncate/);
  });

  it("5a1c812 / 9fbdcfc / DESIGN.md: never relies on color alone for diffs, host identity, or conflicts", () => {
    const emptyDiffHtml = renderToStaticMarkup(
      createElement(ChangeCounts, { changes: { insertions: 0, deletions: 0 } }),
    );
    assert.equal(emptyDiffHtml, "");

    const diffHtml = renderToStaticMarkup(
      createElement(ChangeCounts, { changes: { insertions: 42, deletions: 7 } }),
    );
    assert.match(diffHtml, /data-harbor-diff-counts=""/);
    assert.match(diffHtml, /text-success-foreground">\+42</);
    assert.match(diffHtml, /text-destructive">-7</);

    const hostHtml = renderToStaticMarkup(
      createElement(HostDeviceBadge, {
        hostName: "example-build-box.example.invalid",
        remote: true,
      }),
    );
    assert.match(hostHtml, /data-harbor-host-badge="remote"/);
    assert.match(hostHtml, /<svg\b/);
    assert.match(hostHtml, /Remote host:/);

    const hostSdkIconHtml = renderToStaticMarkup(
      createElement(HostDeviceBadge, {
        hostName: "studio",
        hostIcon: "MonitorApple",
        remote: false,
      }),
    );
    assert.match(hostSdkIconHtml, /data-bb-icon="MonitorApple"/);

    const hostMetaIconHtml = renderToStaticMarkup(
      createElement(HostDeviceBadge, {
        hostName: "cloud-vm",
        hostMeta: { id: "host_cloud", name: "cloud-vm", icon: "CloudUbuntu" },
        remote: true,
      }),
    );
    assert.match(hostMetaIconHtml, /data-bb-icon="CloudUbuntu"/);

    const conflictHtml = renderToStaticMarkup(createElement(WorkspaceConflictBadge));
    assert.match(conflictHtml, /data-harbor-workspace-conflict=""/);
    assert.match(conflictHtml, /role="img"/);
    assert.match(conflictHtml, /aria-label="Multiple active threads sharing this workspace"/);
  });

  it("renders status dots on both Features and Projects switcher options when active/attention threads exist", () => {
    const withStatusesHtml = renderToStaticMarkup(
      createElement(FeaturesSwitch, {
        surface: "features",
        count: 19,
        featuresStatusKind: "needs-you",
        projectsStatusKind: "working",
        panelId: "panel_1",
        onChange: () => {},
      }),
    );
    assert.match(withStatusesHtml, />19<\/span>/);
    assert.match(withStatusesHtml, /role="img"[^>]*aria-label="Needs you:/);
    assert.match(withStatusesHtml, /role="img"[^>]*aria-label="Working:/);
    assert.match(withStatusesHtml, /title="Features \(Needs you:/);
    assert.match(withStatusesHtml, /title="Projects \(Working:/);

    const quietHtml = renderToStaticMarkup(
      createElement(FeaturesSwitch, {
        surface: "projects",
        count: 3,
        featuresStatusKind: null,
        projectsStatusKind: null,
        panelId: "panel_1",
        onChange: () => {},
      }),
    );
    assert.match(quietHtml, />3<\/span>/);
    assert.doesNotMatch(quietHtml, /role="img"/);
  });

  it("renders desktop Scheme A + external children, coarse-tablet tab spacing, H3 compact bar, and single-sheet Level 1/2/3 actions cleanly", async () => {
    const idleStatus = familyStatusPresentation("inactive");
    const waitingStatus = familyStatusPresentation("needs-you");
    const workingStatus = familyStatusPresentation("working");
    const rootThread = makeThread({
      id: "thr_root",
      displayTitle: "Main feature thread",
      parentThreadId: null,
    });
    const secondRootThread = makeThread({
      id: "thr_root_2",
      displayTitle: "Secondary thread",
      parentThreadId: null,
    });
    const childOne = makeThread({
      id: "thr_child_1",
      displayTitle: "Worker one",
      parentThreadId: "thr_root",
    });
    const childTwo = makeThread({
      id: "thr_child_2",
      displayTitle: "Worker two",
      parentThreadId: "thr_root",
    });
    const externalChildThread = makeThread({
      id: "thr_ext_1",
      projectId: "proj_sample0002",
      displayTitle: "Worktree helper",
      parentThreadId: "thr_root",
    });
    const externalChild = {
      thread: externalChildThread,
      status: waitingStatus,
      depth: 1,
      immediateParentId: "thr_root",
      immediateParentTitle: "Main feature thread",
      scopeKind: "cross-workspace" as const,
      scopeLabel: "feat/api",
      workspaceKey: "ws_other",
    };
    const rootTab = {
      thread: rootThread,
      status: waitingStatus,
      selfStatus: idleStatus,
      childrenStatus: waitingStatus,
      allChildrenStatus: waitingStatus,
      children: [
        {
          thread: childOne,
          status: workingStatus,
          depth: 1,
          immediateParentId: "thr_root",
          immediateParentTitle: "Main feature thread",
        },
        {
          thread: childTwo,
          status: waitingStatus,
          depth: 1,
          immediateParentId: "thr_root",
          immediateParentTitle: "Main feature thread",
        },
      ],
      childCount: 2,
      externalChildren: [],
      externalChildCount: 0,
      totalChildCount: 2,
      isOrphanFallback: false,
    };
    const secondTab = {
      thread: secondRootThread,
      status: idleStatus,
      selfStatus: idleStatus,
      childrenStatus: null,
      allChildrenStatus: null,
      children: [],
      childCount: 0,
      externalChildren: [],
      externalChildCount: 0,
      totalChildCount: 0,
      isOrphanFallback: false,
    };
    const activeChildFamily = {
      kind: "attached" as const,
      rootTab,
      activeThread: childOne,
      isChild: true,
      parentThread: rootThread,
      members: [rootThread, childOne, childTwo],
    };

    // Desktop tab item: HarborThreadContextMenu with close-others/left/right inline items + Workflow pill tinted by allChildrenStatus.
    const tabHtml = renderToStaticMarkup(
      createElement(WorkspaceTabItem, {
        tab: rootTab,
        tabs: [rootTab, secondTab],
        active: true,
        activeThreadId: "thr_child_1",
        closable: true,
        singleScrollingTab: false,
        onCloseTab: () => {},
        onCloseTabs: () => {},
        providerInfoById: new Map(),
      }),
    );
    assert.match(tabHtml, /data-host-thread-context-menu="thr_root"/);
    assert.match(tabHtml, /data-inline-keys="close-others,close-left,close-right"/);
    assert.match(tabHtml, /aria-label="Show workflow with 2 child threads for Main feature thread"/);
    assert.match(tabHtml, /data-bb-icon="Workflow"/);
    assert.match(tabHtml, /--harbor-status-waiting/);
    assert.match(tabHtml, /h-\[18px\][^"]*cursor-pointer/);
    assert.match(tabHtml, /data-\[state=open\]:bg-current\/20/);
    assert.match(tabHtml, /\bh-7\b[^"]*gap-1\.5/);
    assert.doesNotMatch(tabHtml, /\[@media\(pointer:coarse\)\]:h-9|\[@media\(pointer:coarse\)\]:gap-2/);

    // External-only children (0 local + 1 external) still show Workflow badge tinted by allChildrenStatus.
    const externalOnlyTab = {
      ...secondTab,
      thread: rootThread,
      externalChildren: [externalChild],
      externalChildCount: 1,
      totalChildCount: 1,
      externalChildrenStatus: waitingStatus,
      allChildrenStatus: waitingStatus,
    };
    const externalOnlyTabHtml = renderToStaticMarkup(
      createElement(WorkspaceTabItem, {
        tab: externalOnlyTab,
        tabs: [externalOnlyTab],
        active: true,
        closable: false,
        singleScrollingTab: false,
        providerInfoById: new Map(),
      }),
    );
    assert.match(
      externalOnlyTabHtml,
      /aria-label="Show workflow with 1 child thread for Main feature thread"/,
    );
    assert.match(externalOnlyTabHtml, /--harbor-status-waiting/);

    // Coarse tablet (768x1024 pointer: coarse): status slot never overlaps inline X close; inactive tabs omit inline X.
    const coarseActiveTabHtml = renderToStaticMarkup(
      createElement(WorkspaceTabItem, {
        tab: rootTab,
        tabs: [rootTab, secondTab],
        active: true,
        isCoarsePointer: true,
        closable: true,
        singleScrollingTab: false,
        onCloseTab: () => {},
        providerInfoById: new Map(),
      }),
    );
    assert.match(coarseActiveTabHtml, /data-tab-status-slot=""/);
    assert.match(coarseActiveTabHtml, /data-tab-pill-close=""/);
    assert.match(coarseActiveTabHtml, /data-tab-pill-close=""[^>]*class="[^"]*\bsize-5\b/);
    assert.match(coarseActiveTabHtml, /data-tab-pill-close=""[\s\S]*data-bb-icon="X"[^>]*class="[^"]*\bsize-3\b/);
    assert.ok(
      coarseActiveTabHtml.indexOf('data-tab-status-slot=""') <
        coarseActiveTabHtml.indexOf('data-tab-pill-close=""'),
      "Coarse tab close button must sit after the separate status slot",
    );
    const statusSlotChunk = coarseActiveTabHtml.slice(
      coarseActiveTabHtml.indexOf('data-tab-status-slot=""'),
      coarseActiveTabHtml.indexOf('data-tab-pill-close=""'),
    );
    assert.doesNotMatch(statusSlotChunk, /group-hover\/tab:opacity-0/);

    const coarseInactiveTabHtml = renderToStaticMarkup(
      createElement(WorkspaceTabItem, {
        tab: rootTab,
        tabs: [rootTab, secondTab],
        active: false,
        isCoarsePointer: true,
        closable: true,
        singleScrollingTab: false,
        onCloseTab: () => {},
        providerInfoById: new Map(),
      }),
    );
    assert.match(coarseInactiveTabHtml, /data-tab-status-slot=""/);
    assert.doesNotMatch(coarseInactiveTabHtml, /data-tab-pill-close=""/);

    // Desktop subbar wraps Main, local child pills, and external child pills in HarborThreadContextMenu.
    const mixedRootTab = {
      ...rootTab,
      children: [
        {
          thread: childOne,
          status: workingStatus,
          depth: 1,
          immediateParentId: "thr_root",
          immediateParentTitle: "Main feature thread",
        },
        {
          thread: makeThread({
            id: "thr_grandchild_sub",
            displayTitle: "Grandchild worker",
            parentThreadId: "thr_child_1",
          }),
          status: waitingStatus,
          depth: 2,
          immediateParentId: "thr_child_1",
          immediateParentTitle: "Worker one",
        },
      ],
      externalChildren: [externalChild],
      externalChildCount: 1,
      totalChildCount: 3,
      externalChildrenStatus: waitingStatus,
      allChildrenStatus: waitingStatus,
    };
    const desktopSubbarHtml = renderToStaticMarkup(
      createElement(WorkspaceFamilySubbar, {
        compact: false,
        activeFamily: {
          kind: "attached" as const,
          rootTab: mixedRootTab,
          activeThread: childOne,
          isChild: true,
          parentThread: rootThread,
          members: [rootThread, childOne, mixedRootTab.children[1].thread],
        },
        tabs: [mixedRootTab, secondTab],
        onCloseTabs: () => {},
        providerInfoById: new Map(),
        onOpenThread: () => {},
      }),
    );
    assert.match(desktopSubbarHtml, /data-harbor-family-subbar=""/);
    assert.match(desktopSubbarHtml, /data-host-thread-context-menu="thr_root"/);
    assert.match(desktopSubbarHtml, /data-host-thread-context-menu="thr_child_1"/);
    assert.match(desktopSubbarHtml, /data-host-thread-context-menu="thr_ext_1"/);
    assert.match(desktopSubbarHtml, /title="Grandchild worker \(via Worker one\)"/);
    assert.match(desktopSubbarHtml, /data-bb-icon="ChevronRight"/);
    assert.match(desktopSubbarHtml, /data-harbor-external-pill="cross-workspace"/);
    assert.match(desktopSubbarHtml, /border-dashed border-border\/80 bg-primary\/\[0\.06\]/);
    assert.match(desktopSubbarHtml, /data-bb-icon="ArrowUpRight"/);
    assert.match(desktopSubbarHtml, /data-harbor-external-scope=""[^>]*>feat\/api</);
    assert.doesNotMatch(desktopSubbarHtml, /All 3/);

    // Compact subbar stays empty.
    const compactSubbarHtml = renderToStaticMarkup(
      createElement(WorkspaceFamilySubbar, {
        compact: true,
        activeFamily: activeChildFamily,
        providerInfoById: new Map(),
        onOpenThread: () => {},
      }),
    );
    assert.equal(compactSubbarHtml, "");

    // Subbar renders `All 4` overflow trigger starting at totalCount >= 4.
    const fourChildren = Array.from({ length: 4 }, (_, index) => ({
      thread: makeThread({
        id: `thr_four_${index}`,
        displayTitle: `Child ${index}`,
        parentThreadId: "thr_root",
      }),
      status: idleStatus,
      depth: 1,
    }));
    const fourRootTab = {
      ...rootTab,
      children: fourChildren,
      childCount: 4,
      totalChildCount: 4,
    };
    const fourSubbarHtml = renderToStaticMarkup(
      createElement(WorkspaceFamilySubbar, {
        compact: false,
        activeFamily: {
          kind: "attached" as const,
          rootTab: fourRootTab,
          activeThread: fourChildren[0].thread,
          isChild: true,
          parentThread: rootThread,
          members: [rootThread, ...fourChildren.map((child) => child.thread)],
        },
        providerInfoById: new Map(),
        onOpenThread: () => {},
      }),
    );
    assert.match(fourSubbarHtml, /aria-label="Show all 4 children of Main feature thread"/);
    assert.match(fourSubbarHtml, /All 4/);
    assert.match(fourSubbarHtml, /--harbor-status-waiting/);

    // Family menu Level 2: Main + Children (with depth >= 2 immediateParentTitle) + In other workspaces (K) + trailing `⋯` buttons.
    const grandchild = makeThread({
      id: "thr_grandchild_1",
      displayTitle: "Nested helper",
      parentThreadId: "thr_child_1",
    });
    const nestedTab = {
      ...rootTab,
      children: [
        {
          thread: childOne,
          status: workingStatus,
          depth: 1,
          immediateParentId: "thr_root",
          immediateParentTitle: "Main feature thread",
        },
        {
          thread: grandchild,
          status: waitingStatus,
          depth: 2,
          immediateParentId: "thr_child_1",
          immediateParentTitle: "Worker one",
        },
      ],
      externalChildren: [externalChild],
      externalChildCount: 1,
      totalChildCount: 3,
    };
    const familyMenuHtml = renderToStaticMarkup(
      createElement(WorkspaceFamilyMenu, {
        tab: nestedTab,
        activeThreadId: "thr_child_1",
        providerInfoById: new Map(),
        onOpenThread: () => {},
        trigger: createElement("button", { type: "button" }, "Workflow 3"),
      }),
    );
    assert.match(familyMenuHtml, /data-harbor-family-view=""/);
    assert.match(familyMenuHtml, /data-harbor-family-parent-card=""/);
    assert.match(familyMenuHtml, /Children \(2\)/);
    assert.match(familyMenuHtml, /In other workspaces \(1\)/);
    assert.match(familyMenuHtml, /data-harbor-external-children=""/);
    assert.match(familyMenuHtml, /↳ Worker one/);
    assert.match(familyMenuHtml, /data-bb-icon="ArrowUpRight"/);
    assert.match(familyMenuHtml, /feat\/api/);
    assert.match(familyMenuHtml, /data-harbor-row-actions-trigger=""/);
    assert.match(familyMenuHtml, /\bpl-2\b/);
    assert.match(familyMenuHtml, /\bpl-5\b/);
    assert.doesNotMatch(familyMenuHtml, /padding-left:/);

    // Level 1 touch sheet: compact `+ New chat` button, `min-h-8` primary row, `h-6` drill chip, `size-6` trailing `⋯` trigger with `gap-1`, zero MobileRowActionBar.
    const manyChildren = Array.from({ length: 20 }, (_, index) => ({
      thread: makeThread({
        id: `thr_many_${index}`,
        displayTitle: `Many child ${index}`,
        parentThreadId: "thr_root",
      }),
      status: idleStatus,
      depth: 1,
    }));
    const manyRootTab = {
      ...rootTab,
      children: manyChildren,
      childCount: 20,
      totalChildCount: 20,
    };
    const manyFamily = {
      kind: "attached" as const,
      rootTab: manyRootTab,
      activeThread: manyChildren[0].thread,
      isChild: true,
      parentThread: rootThread,
      members: [rootThread, ...manyChildren.map((child) => child.thread)],
    };
    const mobileLevel1Html = renderToStaticMarkup(
      createElement(AllConversationsMenu, {
        tabs: [manyRootTab, secondTab],
        currentThreadId: "thr_many_0",
        onOpen: () => {},
        onNewChat: () => {},
        activeFamily: manyFamily,
        activeRootId: "thr_root",
        providerInfoById: new Map(),
        open: true,
        touchSized: true,
      }),
    );
    assert.match(mobileLevel1Html, /data-harbor-sheet-new-chat=""/);
    assert.match(mobileLevel1Html, /h-6 shrink-0[^"]*rounded-md[^"]*px-2/);
    assert.match(mobileLevel1Html, /New chat/);
    assert.match(mobileLevel1Html, /gap-1 rounded-md/);
    assert.match(mobileLevel1Html, /data-harbor-family-drill=""/);
    assert.match(mobileLevel1Html, /h-6 gap-0\.5 rounded-md px-1\.5 text-\[11px\]/);
    assert.match(mobileLevel1Html, /data-harbor-row-actions-trigger=""/);
    assert.match(mobileLevel1Html, /mr-0\.5 size-6 rounded-md/);
    assert.match(mobileLevel1Html, /min-h-8 rounded-md/);
    assert.match(mobileLevel1Html, /max-md:pointer-coarse:py-1/);
    assert.match(mobileLevel1Html, /pr-7 pl-8/);
    assert.match(mobileLevel1Html, /<input[^>]*class="[^"]*\bh-8\b[^"]*\bmax-md:pointer-coarse:h-8\b[^"]*\btext-xs\b[^"]*\bmax-md:pointer-coarse:text-xs\b/);
    assert.doesNotMatch(mobileLevel1Html, /max-md:pointer-coarse:h-10|max-md:pointer-coarse:text-base/);
    assert.doesNotMatch(mobileLevel1Html, /data-harbor-row-actions-toggle=""/);
    assert.doesNotMatch(mobileLevel1Html, /data-harbor-row-actions=""/);

    // Touch-sized FamilyDrilldownBody (>8 children) overrides @bb-ui/input coarse height & font-size tokens.
    const touchFamilySearchHtml = renderToStaticMarkup(
      createElement(FamilyDrilldownBody, {
        tab: manyRootTab,
        activeThreadId: "thr_many_0",
        providerInfoById: new Map(),
        onOpenThread: () => {},
        open: true,
        onClose: () => {},
        onBack: () => {},
        touchSized: true,
      }),
    );
    assert.match(
      touchFamilySearchHtml,
      /<input[^>]*class="[^"]*\bh-8\b[^"]*\bmax-md:pointer-coarse:h-8\b[^"]*\btext-xs\b[^"]*\bmax-md:pointer-coarse:text-xs\b/,
    );
    assert.doesNotMatch(
      touchFamilySearchHtml,
      /max-md:pointer-coarse:h-10|max-md:pointer-coarse:text-base/,
    );

    // Desktop-sized drawer search inputs also strip @bb-ui/input coarse height & font-size defaults.
    const desktopFamilySearchHtml = renderToStaticMarkup(
      createElement(FamilyDrilldownBody, {
        tab: manyRootTab,
        activeThreadId: "thr_many_0",
        providerInfoById: new Map(),
        onOpenThread: () => {},
        open: true,
        onClose: () => {},
        onBack: () => {},
        touchSized: false,
      }),
    );
    assert.match(
      desktopFamilySearchHtml,
      /<input[^>]*class="[^"]*\bh-6\b[^"]*\bmax-md:pointer-coarse:h-6\b[^"]*\btext-xs\b[^"]*\bmax-md:pointer-coarse:text-xs\b/,
    );
    assert.doesNotMatch(
      desktopFamilySearchHtml,
      /max-md:pointer-coarse:h-10|max-md:pointer-coarse:text-base/,
    );

    // Fine-pointer FamilyRowMoreButton carries compact coarse-pointer visibility fallback even when touchSized is false.
    assert.match(
      familyMenuHtml,
      /mr-0\.5 size-6 rounded-md[\s\S]*\[@media\(pointer:coarse\)\]:opacity-100/,
    );

    // Coarse-pointer tablet (768x1024): WorkspaceTabItem and WorkspaceFamilySubbar forward touchSized into WorkspaceFamilyMenu with compact density.
    const coarseSubbarHtml = renderToStaticMarkup(
      createElement(WorkspaceFamilySubbar, {
        compact: false,
        touchSized: true,
        activeFamily: {
          kind: "attached" as const,
          rootTab: fourRootTab,
          activeThread: fourChildren[0].thread,
          isChild: true,
          parentThread: rootThread,
          members: [rootThread, ...fourChildren.map((child) => child.thread)],
        },
        providerInfoById: new Map(),
        onOpenThread: () => {},
      }),
    );
    assert.doesNotMatch(coarseSubbarHtml, /\[@media\(pointer:coarse\)\]:(min-h-10|min-h-9|gap-2)/);
    assert.match(coarseSubbarHtml, /min-h-8 w-full min-w-0 shrink-0 items-center gap-1\.5/);
    assert.match(coarseSubbarHtml, /data-harbor-row-actions-trigger=""[^>]*class="[^"]*\bsize-6\b/);
    assert.doesNotMatch(
      coarseSubbarHtml,
      /data-harbor-row-actions-trigger=""[^>]*opacity-0/,
    );
    assert.match(coarseActiveTabHtml, /data-harbor-row-actions-trigger=""[^>]*class="[^"]*\bsize-6\b/);
    assert.doesNotMatch(
      coarseActiveTabHtml,
      /data-harbor-row-actions-trigger=""[^>]*opacity-0/,
    );

    // Touch Clean up N idle button uses compact min-h-8 target.
    const idleCleanupHtml = renderToStaticMarkup(
      createElement(AllConversationsMenu, {
        tabs: [
          { ...secondTab, thread: makeThread({ id: "thr_idle_1", displayTitle: "Idle one" }) },
          { ...secondTab, thread: makeThread({ id: "thr_idle_2", displayTitle: "Idle two" }) },
        ],
        currentThreadId: "thr_root",
        onOpen: () => {},
        onBatchSettleIdle: () => {},
        providerInfoById: new Map(),
        open: true,
        touchSized: true,
      }),
    );
    assert.match(idleCleanupHtml, /min-h-8 rounded-md px-2 py-1 text-xs font-medium[^>]*>[\s\S]*Clean up 2 idle/);

    // Promoted orphan root WITH children allows Pin (canPinWorkspaceTab), renders CornerUpLeft + Workflow, and subbar offers Back to parent.
    const externalPlanThread = makeThread({
      id: "thr_personal_plan",
      projectId: "proj_personal",
      displayTitle: "Cross-project planner",
      parentThreadId: null,
    });
    const crossProjectTab = {
      ...rootTab,
      thread: makeThread({
        id: "thr_cross_orch",
        projectId: "proj_sample0001",
        displayTitle: "Orchestrator",
        parentThreadId: "thr_personal_plan",
        isPinned: false,
      }),
      isOrphanFallback: true,
      orphanReason: "cross-project" as const,
      externalParent: externalPlanThread,
    };
    const unpinnedOrphanHtml = renderToStaticMarkup(
      createElement(WorkspaceTabItem, {
        tab: crossProjectTab,
        tabs: [crossProjectTab],
        active: true,
        activeThreadId: "thr_cross_orch",
        closable: false,
        singleScrollingTab: false,
        onTogglePin: () => {},
        providerInfoById: new Map(),
      }),
    );
    assert.match(unpinnedOrphanHtml, /data-harbor-orphan-origin="cross-project"/);
    assert.match(unpinnedOrphanHtml, /aria-label="Pin Orchestrator"/);
    assert.match(unpinnedOrphanHtml, /data-bb-icon="CornerUpLeft"/);
    assert.match(unpinnedOrphanHtml, /data-bb-icon="Workflow"/);

    // Missing parent note renders in Level 2 and compact pill subtitle.
    const missingParentTab = {
      ...secondTab,
      thread: makeThread({
        id: "thr_missing_orphan",
        displayTitle: "Detached thread",
        parentThreadId: "thr_deleted_parent",
      }),
      isOrphanFallback: true,
      orphanReason: "missing" as const,
      externalParent: null,
    };
    const missingMenuHtml = renderToStaticMarkup(
      createElement(WorkspaceFamilyMenu, {
        tab: missingParentTab,
        activeThreadId: "thr_missing_orphan",
        providerInfoById: new Map(),
        onOpenThread: () => {},
        trigger: createElement("button", { type: "button" }, "Family"),
      }),
    );
    assert.match(missingMenuHtml, /data-harbor-family-missing-parent=""/);
    assert.match(missingMenuHtml, /Parent unavailable/);

    // Fine-pointer compact AllConversationsMenu omits misleading `↳ ` prefix when orphanMissingParent has backTarget={null}.
    const fineCompactMissingHtml = renderToStaticMarkup(
      createElement(AllConversationsMenu, {
        tabs: [missingParentTab],
        currentThreadId: "thr_missing_orphan",
        onOpen: () => {},
        compact: true,
        touchSized: false,
        activeFamily: {
          kind: "orphan-child" as const,
          fallbackTab: missingParentTab,
          externalParent: null,
          reason: "missing" as const,
        },
        backTarget: null,
        providerInfoById: new Map(),
      }),
    );
    assert.match(fineCompactMissingHtml, />Detached thread<\/span>/);
    assert.doesNotMatch(fineCompactMissingHtml, /↳ Detached thread/);

    // H3 compact bar: compact `min-h-7` pill, `[Thread ⋯]` + `gap-1` trailing cluster; `untitled` / null activeThread omits `[Thread ⋯]`; Captain back target shows `◎ <title>`.
    const rootInline = buildWorkspaceTabLocalInlineActions({
      tab: rootTab,
      tabs: [rootTab, secondTab],
      onCloseTabs: () => {},
    });
    const switcherWithExternal = createElement(WorkspaceTabSwitcher, {
      tabs: [externalOnlyTab],
      activeThreadId: "thr_root",
      activeRootId: "thr_root",
      activeFamily: {
        kind: "attached" as const,
        rootTab: externalOnlyTab,
        activeThread: rootThread,
        isChild: false,
        parentThread: null,
        members: [rootThread],
      },
      backTarget: {
        kind: "captain" as const,
        threadId: "thr_cap_1",
        title: "Release Captain",
        reasonLabel: "Captain",
      },
      untitled: false,
      compact: true,
      touchSized: true,
      providerInfoById: new Map(),
      onOpenTab: () => {},
      onOpenThread: () => {},
    });
    const h3CompactBarHtml = renderToStaticMarkup(
      createElement(WorkspaceCompactTabBar, {
        newChatLabel: "New conversation",
        switcher: switcherWithExternal,
        activeThread: rootThread,
        activeThreadInline: rootInline,
        backTarget: {
          kind: "captain" as const,
          threadId: "thr_cap_1",
          title: "Release Captain",
          reasonLabel: "Captain",
        },
        trailing: createElement("button", { type: "button", "data-stub-ws": "" }, "WS"),
        untitled: false,
        touchSized: true,
        isCoarsePointer: true,
        onNewChat: () => {},
        onOpenThread: () => {},
      }),
    );
    assert.match(h3CompactBarHtml, /aria-label="Back to Captain: Release Captain"/);
    assert.match(h3CompactBarHtml, /◎ Release Captain/);
    assert.match(h3CompactBarHtml, /data-harbor-compact-pill=""[^>]*class="[^"]*\bmin-h-7\b[^"]*\brounded-md\b/);
    assert.match(h3CompactBarHtml, /data-harbor-compact-family-trigger=""/);
    assert.match(h3CompactBarHtml, /data-harbor-compact-family-trigger=""[^>]*class="[^"]*min-h-7 gap-1 px-2 text-xs/);
    assert.match(h3CompactBarHtml, /aria-label="Show workflow with 1 child thread"/);
    assert.match(h3CompactBarHtml, /data-harbor-compact-trailing=""[^>]*gap-1\.5/);
    assert.match(h3CompactBarHtml, /data-host-thread-menu="thr_root"/);
    assert.match(h3CompactBarHtml, /data-host-thread-menu="thr_root"[^>]*class="[^"]*\bsize-8\b/);
    assert.match(h3CompactBarHtml, /data-inline-keys="close-others,close-left,close-right"/);
    assert.match(h3CompactBarHtml, /aria-label="Thread actions for Main feature thread"/);

    // Untitled (NewChatPage): OMITS `[Thread ⋯]` completely!
    const untitledCompactBarHtml = renderToStaticMarkup(
      createElement(WorkspaceCompactTabBar, {
        newChatLabel: "New conversation",
        switcher: createElement("span", null, "Untitled"),
        activeThread: null,
        untitled: true,
        touchSized: true,
        onNewChat: () => {},
      }),
    );
    assert.doesNotMatch(untitledCompactBarHtml, /data-host-thread-menu=/);
    assert.doesNotMatch(untitledCompactBarHtml, /Thread actions for/);

    // Compact mobile viewport (`<= 767px`) routes `[Thread ⋯]` through Harbor's height-capped `<Menu>` + `<ThreadActionDrilldownBody>`.
    (globalThis as { __harborStubCompactViewport?: boolean }).__harborStubCompactViewport = true;
    try {
      const mobileCompactBarHtml = renderToStaticMarkup(
        createElement(WorkspaceCompactTabBar, {
          newChatLabel: "New conversation",
          switcher: switcherWithExternal,
          activeThread: rootThread,
          activeThreadInline: rootInline,
          untitled: false,
          touchSized: true,
          isCoarsePointer: true,
          onNewChat: () => {},
        }),
      );
      assert.match(mobileCompactBarHtml, /data-harbor-compact-thread-actions=""/);
      assert.match(mobileCompactBarHtml, /data-host-thread-menu="thr_root"[^>]*class="[^"]*\bsize-8\b/);
    } finally {
      (globalThis as { __harborStubCompactViewport?: boolean }).__harborStubCompactViewport = false;
    }

    // WorkspaceMenu icon (`FolderGit` / `Folder`, never `MoreHorizontal`) & compact vs desktop deduplication.
    const gitWorkspace = {
      key: "ws_git_1",
      projectId: "proj_sample0001",
      kind: "git-worktree" as const,
      label: "feat/header",
      alias: null,
      branch: "feat/header",
      environmentId: "env_checkout",
      canonicalEnvironmentId: "env_checkout",
      environmentIds: ["env_checkout"],
      path: "/work/acme-app",
      hostId: "host_local",
      diagnostic: null,
      managed: true,
      createdAt: 1,
      dangling: false,
      lastActiveAt: 1,
      featureId: "feat_1",
      parentKey: null,
      unseen: false,
      records: [],
    };
    const desktopWsMenuHtml = renderToStaticMarkup(
      createElement(WorkspaceMenu, {
        workspace: gitWorkspace,
        environmentId: "env_checkout",
        compactBar: false,
        onNewChat: () => {},
        onOpenFeatureHub: () => {},
        onOpenCaptain: () => {},
        pendingCount: 2,
        onOpenChanges: () => {},
        changesSummary: "+12 -4",
        hasChanges: true,
        onRemoveWorktree: () => {},
      }),
    );
    assert.match(desktopWsMenuHtml, /data-bb-icon="FolderGit"/);
    assert.doesNotMatch(desktopWsMenuHtml, /data-bb-icon="MoreHorizontal"/);
    assert.match(desktopWsMenuHtml, /Archive all conversations/);
    assert.match(desktopWsMenuHtml, /Remove worktree…/);
    assert.match(desktopWsMenuHtml, /Copy path/);
    assert.doesNotMatch(desktopWsMenuHtml, /Open Feature Hub/);
    assert.doesNotMatch(desktopWsMenuHtml, /Open Captain/);
    assert.doesNotMatch(desktopWsMenuHtml, /All changes/);

    const compactWsMenuHtml = renderToStaticMarkup(
      createElement(WorkspaceMenu, {
        workspace: gitWorkspace,
        environmentId: "env_checkout",
        compactBar: true,
        touchSized: true,
        onNewChat: () => {},
        onOpenFeatureHub: () => {},
        onOpenCaptain: () => {},
        pendingCount: 3,
        onOpenChanges: () => {},
        changesSummary: "+12 -4",
        hasChanges: true,
        onRemoveWorktree: () => {},
      }),
    );
    assert.match(compactWsMenuHtml, /data-bb-icon="FolderGit"/);
    assert.match(compactWsMenuHtml, /data-harbor-workspace-menu-badge="pending"[^>]*>3</);
    assert.match(compactWsMenuHtml, /New conversation in workspace/);
    assert.match(compactWsMenuHtml, /Open Feature Hub/);
    assert.match(compactWsMenuHtml, /Open Captain \(3 pending\)/);
    assert.match(compactWsMenuHtml, /All changes \(\+12 -4\)/);

    const personalWsMenuHtml = renderToStaticMarkup(
      createElement(WorkspaceMenu, {
        workspace: { ...gitWorkspace, kind: "personal" as const },
        environmentId: "env_personal",
        compactBar: true,
        hasChanges: true,
        onRemoveWorktree: () => {},
      }),
    );
    assert.match(personalWsMenuHtml, /data-bb-icon="Folder"/);
    assert.match(personalWsMenuHtml, /data-harbor-workspace-menu-badge="changes"/);

    // Source geometry assertions for unified compact mobile/coarse density and FamilySegment parity.
    const stripSource = readFileSync(
      path.join(pluginRoot, "components/header/WorkspaceTabStrip.tsx"),
      "utf8",
    );
    assert.match(stripSource, /min-h-\[38px\] gap-1\.5 px-2 py-0\.5/);
    assert.match(stripSource, /min-h-9 gap-1 px-1\.5 py-0\.5/);
    assert.doesNotMatch(stripSource, /min-h-12|\[@media\(pointer:coarse\)\]:(size-9|gap-2|h-10)/);
    const breadcrumbSource = readFileSync(
      path.join(pluginRoot, "components/header/WorkspaceBreadcrumb.tsx"),
      "utf8",
    );
    assert.match(breadcrumbSource, /onClick=\{isCoarsePointer \? startRename : undefined\}/);
    assert.doesNotMatch(breadcrumbSource, /\[@media\(pointer:coarse\)\]:min-h-(8|9)/);
    const tabsSource = readFileSync(
      path.join(pluginRoot, "components/header/WorkspaceTabs.tsx"),
      "utf8",
    );
    assert.match(tabsSource, /registerWorkspaceSettleInterceptor\(/);
    assert.match(tabsSource, /useConsumePendingFeatureHubOpen\(/);
    assert.match(tabsSource, /if \(captainTitle === undefined\) return null;/);
    assert.match(tabsSource, /\[@media\(pointer:coarse\)\]:size-8/);
    assert.doesNotMatch(tabsSource, /\[@media\(pointer:coarse\)\]:size-9/);
    const menuTriggerSource = readFileSync(
      path.join(pluginRoot, "components/header/WorkspaceMenu.tsx"),
      "utf8",
    );
    assert.match(menuTriggerSource, /touchSized \? "size-8" : "size-7"/);
    assert.doesNotMatch(menuTriggerSource, /\[@media\(pointer:coarse\)\]:size-9|\bsize-9\b/);
    assert.doesNotMatch(menuTriggerSource, /MoreHorizontal/);
    const menuUiSource = readFileSync(
      path.join(pluginRoot, "components/ui/menu.tsx"),
      "utf8",
    );
    assert.match(menuUiSource, /max-md:pointer-coarse:py-1\.5/);
    assert.match(menuUiSource, /max-h-\[min\(48dvh,calc\(84dvh-var\(--bb-drawer-keyboard-inset,0px\)\)\)\] gap-0\.5 p-1\.5/);
    const allConvSource = readFileSync(
      path.join(pluginRoot, "components/header/AllConversationsMenu.tsx"),
      "utf8",
    );
    assert.match(allConvSource, /max-h-\[36dvh\]/);
    assert.doesNotMatch(allConvSource, /60dvh/);
    const segmentSource = readFileSync(
      path.join(pluginRoot, "components/thread-context/family-segment.tsx"),
      "utf8",
    );
    assert.match(segmentSource, /!isWorkspaceHeaderVisible\(/);
    assert.match(segmentSource, /virtualWorkspaceKeyOfThread\(/);

    // Live React mount: Level-3 ThreadActionDrilldownBody (grouped actions, disabled 2nd-line detail, choices drilldown, hoisted RenameDialog outside Menu, Back preserving drillRootId).
    const globals = globalThis as {
      IS_REACT_ACT_ENVIRONMENT?: boolean;
      document?: Document;
      window?: unknown;
      ResizeObserver?: unknown;
      MutationObserver?: unknown;
      requestAnimationFrame?: (cb: () => void) => number;
      cancelAnimationFrame?: (id: number) => void;
      __harborStubActionRuns?: string[];
      __harborStubCompactViewport?: boolean;
      __harborStubPointerCoarse?: boolean;
    };
    const prevAct = globals.IS_REACT_ACT_ENVIRONMENT;
    const prevDoc = globals.document;
    const prevWindow = globals.window;
    const prevResize = globals.ResizeObserver;
    const prevMut = globals.MutationObserver;
    const prevRaf = globals.requestAnimationFrame;
    const prevCaf = globals.cancelAnimationFrame;
    const prevRuns = globals.__harborStubActionRuns;
    const prevCompact = globals.__harborStubCompactViewport;
    const prevCoarse = globals.__harborStubPointerCoarse;
    const actionRuns: string[] = [];
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    globals.__harborStubActionRuns = actionRuns;
    const doc = createMiniDocument();
    globals.document = doc;
    globals.window = { HTMLIFrameElement: class {} };
    globals.ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
    globals.MutationObserver = class {
      observe() {}
      disconnect() {}
    };
    globals.requestAnimationFrame = () => 1;
    globals.cancelAnimationFrame = () => {};
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const clientRoot = createRoot(container);

    const reactClick = (node: MiniNode | undefined) => {
      assert.ok(node, "Expected clickable node");
      const propsKey = Object.keys(node).find((k) => k.startsWith("__reactProps$"));
      assert.ok(propsKey, "Expected React props on MiniNode");
      const props = (node as unknown as Record<string, { onClick?: (e: unknown) => void }>)[propsKey];
      props?.onClick?.({
        preventDefault() {},
        stopPropagation() {},
      });
    };

    try {
      // 1. Mount AllConversationsMenu drilled to Level 2 -> click child `⋯` -> Level 3 -> verify disabled details + choices -> Back preserves Level 2.
      await act(async () => {
        clientRoot.render(
          createElement(AllConversationsMenu, {
            tabs: [nestedTab, secondTab],
            currentThreadId: "thr_root",
            onOpen: () => {},
            onCloseTabs: () => {},
            activeFamily: {
              kind: "attached" as const,
              rootTab: nestedTab,
              activeThread: rootThread,
              isChild: false,
              parentThread: null,
              members: [rootThread, childOne, grandchild],
            },
            providerInfoById: new Map(),
            open: true,
            drillRootId: "thr_root",
            touchSized: true,
          }),
        );
      });
      const rootNode = container as unknown as MiniNode;
      const mainActionsBtn = collectElements(
        rootNode,
        (el) =>
          el.attributes["data-harbor-row-actions-trigger"] !== undefined &&
          el.attributes["aria-label"] === "Actions for Main feature thread",
      )[0];
      await act(async () => {
        reactClick(mainActionsBtn);
      });

      assert.equal(
        collectElements(rootNode, (el) => "data-harbor-actions-view" in el.attributes).length,
        1,
        "Clicking row ⋯ must transition in-place to Level-3 action view",
      );
      const details = collectElements(
        rootNode,
        (el) => "data-harbor-action-detail" in el.attributes,
      ).map((el) => el.textContent || el.children.map((c) => c.textContent).join(""));
      assert.ok(details.includes("Thread is working or waiting"));
      assert.ok(details.includes("Active subthread in another workspace is working or waiting"));
      assert.ok(details.includes("Nothing to close on this side"));
      const deleteBtn = collectElements(
        rootNode,
        (el) => el.attributes["data-harbor-action-key"] === "bb--core/delete",
      )[0];
      assert.match(deleteBtn?.attributes.class ?? "", /\btext-destructive\b/);

      // Enter choices sub-step -> pick feat_alpha -> invokes action.run("feat_alpha").
      const linkBtn = collectElements(
        rootNode,
        (el) => el.attributes["data-harbor-action-key"] === "harbor/harbor-feature-link",
      )[0];
      await act(async () => {
        reactClick(linkBtn);
      });
      assert.equal(
        collectElements(
          rootNode,
          (el) => el.attributes["data-harbor-actions-choices"] === "harbor/harbor-feature-link",
        ).length,
        1,
      );
      const backFromChoices = collectElements(
        rootNode,
        (el) => "data-harbor-actions-choices-back" in el.attributes,
      )[0];
      await act(async () => {
        reactClick(backFromChoices);
      });
      assert.equal(
        collectElements(rootNode, (el) => "data-harbor-actions-choices" in el.attributes).length,
        0,
      );
      const backToLevel2 = collectElements(
        rootNode,
        (el) => "data-harbor-actions-back" in el.attributes,
      )[0];
      await act(async () => {
        reactClick(backToLevel2);
      });
      assert.equal(
        collectElements(rootNode, (el) => "data-harbor-family-view" in el.attributes).length,
        1,
        "Back from Level 3 must return to Level 2 without losing drillRootId",
      );

      // Re-enter Level 3 and trigger choice selection -> runs with choice id.
      const againActionsBtn = collectElements(
        rootNode,
        (el) =>
          el.attributes["data-harbor-row-actions-trigger"] !== undefined &&
          el.attributes["aria-label"] === "Actions for Main feature thread",
      )[0];
      await act(async () => {
        reactClick(againActionsBtn);
      });
      const linkBtn2 = collectElements(
        rootNode,
        (el) => el.attributes["data-harbor-action-key"] === "harbor/harbor-feature-link",
      )[0];
      await act(async () => {
        reactClick(linkBtn2);
      });
      const alphaChoice = collectElements(
        rootNode,
        (el) => el.attributes["data-harbor-action-choice"] === "feat_alpha",
      )[0];
      await act(async () => {
        reactClick(alphaChoice);
      });
      assert.deepEqual(actionRuns, ["link:thr_root:feat_alpha"]);

      // 2. Rename action closes Menu while keeping hoisted RenameDialog mounted outside Menu.
      let menuClosedByRename = false;
      await act(async () => {
        clientRoot.render(
          createElement(AllConversationsMenu, {
            key: "rename-test",
            open: true,
            onOpenChange: (next: boolean) => {
              if (!next) menuClosedByRename = true;
            },
            tabs: [nestedTab],
            currentThreadId: "thr_root",
            onOpen: () => {},
            providerInfoById: new Map(),
            initialActionTarget: {
              threadId: "thr_root",
              title: "Main feature thread",
              returnTo: "level-1",
              rootTab: nestedTab,
            },
            touchSized: true,
          }),
        );
      });
      const renameBtn = collectElements(
        rootNode,
        (el) => el.attributes["data-harbor-action-key"] === "bb--core/rename",
      )[0];
      await act(async () => {
        reactClick(renameBtn);
      });
      assert.equal(menuClosedByRename, true, "Rename must close the menu overlay first");
      const renameDialogs = collectElements(
        rootNode,
        (el) => el.attributes.role === "dialog",
      );
      assert.equal(
        renameDialogs.length,
        1,
        "Hoisted RenameDialog must stay mounted outside Menu when Rename runs",
      );

      // 3. 3-axis useWorkspaceHeaderLayout: coarse tablet vs mobile vs desktop.
      const capturedLayouts: Array<Record<string, unknown>> = [];
      function LayoutProbe() {
        capturedLayouts.push(useWorkspaceHeaderLayout() as Record<string, unknown>);
        return null;
      }
      globals.__harborStubCompactViewport = false;
      globals.__harborStubPointerCoarse = true;
      await act(async () => {
        clientRoot.render(createElement(LayoutProbe));
      });
      const coarseTabletLayout = capturedLayouts.at(-1);
      assert.equal(coarseTabletLayout?.isCompactViewport, false);
      assert.equal(coarseTabletLayout?.isCoarsePointer, true);
      assert.equal(coarseTabletLayout?.isCompactBar, false);
      assert.equal(coarseTabletLayout?.useTouchChrome, true);

      globals.__harborStubCompactViewport = true;
      globals.__harborStubPointerCoarse = true;
      await act(async () => {
        clientRoot.render(createElement(LayoutProbe));
      });
      const mobileLayout = capturedLayouts.at(-1);
      assert.equal(mobileLayout?.isCompactViewport, true);
      assert.equal(mobileLayout?.isCompactBar, true);
      assert.equal(mobileLayout?.useTouchChrome, true);

      // 4. Coarse-pointer WorkspaceTabItem & WorkspaceFamilySubbar open Level-3 actions with compact min-h-8 touch rows and size-6 triggers.
      await act(async () => {
        clientRoot.render(
          createElement(WorkspaceTabItem, {
            key: "coarse-tab-level3",
            tab: nestedTab,
            tabs: [nestedTab, secondTab],
            active: true,
            isCoarsePointer: true,
            closable: true,
            singleScrollingTab: false,
            providerInfoById: new Map(),
          }),
        );
      });
      const coarseTabMoreBtn = collectElements(
        rootNode,
        (el) =>
          el.attributes["data-harbor-row-actions-trigger"] !== undefined &&
          el.attributes["aria-label"] === "Actions for Main feature thread",
      )[0];
      assert.match(coarseTabMoreBtn?.attributes.class ?? "", /\bsize-6\b/);
      assert.doesNotMatch(coarseTabMoreBtn?.attributes.class ?? "", /\bopacity-0\b/);
      await act(async () => {
        reactClick(coarseTabMoreBtn);
      });
      const coarseTabActionBtns = collectElements(
        rootNode,
        (el) => "data-harbor-action-key" in el.attributes,
      );
      assert.ok(coarseTabActionBtns.length > 0);
      assert.match(coarseTabActionBtns[0]?.attributes.class ?? "", /\bmin-h-8\b/);

      await act(async () => {
        clientRoot.render(
          createElement(WorkspaceFamilySubbar, {
            key: "coarse-subbar-level3",
            compact: false,
            touchSized: true,
            activeFamily: {
              kind: "attached" as const,
              rootTab: fourRootTab,
              activeThread: fourChildren[0].thread,
              isChild: true,
              parentThread: rootThread,
              members: [rootThread, ...fourChildren.map((child) => child.thread)],
            },
            providerInfoById: new Map(),
            onOpenThread: () => {},
          }),
        );
      });
      const coarseSubbarMoreBtn = collectElements(
        rootNode,
        (el) =>
          el.attributes["data-harbor-row-actions-trigger"] !== undefined &&
          el.attributes["aria-label"] === "Actions for Main feature thread",
      )[0];
      assert.match(coarseSubbarMoreBtn?.attributes.class ?? "", /\bsize-6\b/);
      assert.doesNotMatch(coarseSubbarMoreBtn?.attributes.class ?? "", /\bopacity-0\b/);
      await act(async () => {
        reactClick(coarseSubbarMoreBtn);
      });
      const coarseSubbarActionBtns = collectElements(
        rootNode,
        (el) => "data-harbor-action-key" in el.attributes,
      );
      assert.ok(coarseSubbarActionBtns.length > 0);
      assert.match(coarseSubbarActionBtns[0]?.attributes.class ?? "", /\bmin-h-8\b/);

      // 5. Coarse narrow split pane (isNarrowPane && !isCompactViewport && isCoarsePointer) uses unified compact min-h-9 bar.
      globals.__harborStubCompactViewport = false;
      globals.__harborStubPointerCoarse = true;
      const origCreateEl = doc.createElement.bind(doc);
      doc.createElement = ((tag: string) => {
        const node = origCreateEl(tag) as HTMLElement & MiniNode;
        node.getBoundingClientRect = () =>
          ({
            width: 460,
            height: 36,
            left: 0,
            right: 460,
            top: 0,
            bottom: 36,
          }) as DOMRect;
        return node;
      }) as typeof doc.createElement;
      try {
        await act(async () => {
          clientRoot.render(
            createElement(WorkspaceTabStrip, {
              key: "coarse-narrow-strip",
              tabs: [rootTab],
              activeThreadId: "thr_root",
              activeFamily: {
                kind: "attached" as const,
                rootTab,
                activeThread: rootThread,
                isChild: false,
                parentThread: null,
                members: [rootThread, childOne, childTwo],
              },
              untitled: false,
              onNewChat: () => {},
            }),
          );
        });
        const stripRow = collectElements(
          rootNode,
          (el) => "data-harbor-workspace-tabs" in el.attributes,
        )[0];
        assert.equal(stripRow?.attributes["data-compact"], "true");
        assert.match(stripRow?.attributes.class ?? "", /(?:^|\s)min-h-\[38px\](?:\s|$)/);
        assert.match(stripRow?.attributes.class ?? "", /\bgap-1\.5\b/);
      } finally {
        doc.createElement = origCreateEl;
      }

      // 6. ThreadActionDrilldownBody empty state safety when no actions exist.
      const prevStub = (globalThis as Record<string, unknown>).__harborStubThreadActions;
      (globalThis as Record<string, unknown>).__harborStubThreadActions = () => [];
      try {
        const emptyHtml = renderToStaticMarkup(
          createElement(ThreadActionDrilldownBody, {
            target: { threadId: "thr_empty", title: "Empty", returnTo: "level-1" },
            backLabel: "All conversations",
            onBack: () => {},
            onClose: () => {},
            onRequestRename: () => {},
          }),
        );
        assert.match(emptyHtml, /No actions available\./);
      } finally {
        (globalThis as Record<string, unknown>).__harborStubThreadActions = prevStub;
      }
    } finally {
      act(() => {
        clientRoot.unmount();
      });
      globals.IS_REACT_ACT_ENVIRONMENT = prevAct;
      globals.document = prevDoc;
      globals.window = prevWindow;
      globals.ResizeObserver = prevResize;
      globals.MutationObserver = prevMut;
      globals.requestAnimationFrame = prevRaf;
      globals.cancelAnimationFrame = prevCaf;
      globals.__harborStubActionRuns = prevRuns;
      globals.__harborStubCompactViewport = prevCompact;
      globals.__harborStubPointerCoarse = prevCoarse;
    }

    // FamilySegment virtual-workspace deduplication parity (`__bots__` and `__no_workspace__:<projectId>`).
    const botParent = makeThread({
      id: "thr_bot_root",
      projectId: "proj_personal",
      providerId: "bb--bots",
      environment: null,
      parentThreadId: null,
    });
    const botChild = makeThread({
      id: "thr_bot_child",
      projectId: "proj_personal",
      providerId: "bb--bots",
      environment: null,
      parentThreadId: "thr_bot_root",
    });
    const envlessParent = makeThread({
      id: "thr_novm_root",
      projectId: "proj_sample0001",
      providerId: "claude-code",
      environment: null,
      parentThreadId: null,
    });
    const envlessChild = makeThread({
      id: "thr_novm_child",
      projectId: "proj_sample0001",
      providerId: "claude-code",
      environment: null,
      parentThreadId: "thr_novm_root",
    });
    const emptyWorkspaceIndex = {
      byEnvironmentId: new Map(),
      byKey: new Map(),
      workspaceOfThread: () => null,
    };
    assert.equal(
      resolveFamilySegmentVisibility({
        threadId: "thr_bot_child",
        threads: [botParent, botChild],
        index: emptyWorkspaceIndex,
        headerTabsMode: "auto",
        sidebarMode: "workspaces",
        now: 1_700_000_200_000,
      }),
      false,
      "__bots__ virtual workspace header suppresses duplicate FamilySegment chips",
    );
    assert.equal(
      resolveFamilySegmentVisibility({
        threadId: "thr_novm_child",
        threads: [envlessParent, envlessChild],
        index: emptyWorkspaceIndex,
        headerTabsMode: "auto",
        sidebarMode: "workspaces",
        now: 1_700_000_200_000,
      }),
      false,
      "__no_workspace__:<projectId> virtual workspace header suppresses duplicate FamilySegment chips",
    );
    assert.equal(
      resolveFamilySegmentVisibility({
        threadId: "thr_bot_child",
        threads: [botParent, botChild],
        index: emptyWorkspaceIndex,
        headerTabsMode: "off",
        sidebarMode: "workspaces",
        now: 1_700_000_200_000,
      }),
      true,
      "FamilySegment remains visible when headerWorkspaceTabs is off",
    );
    assert.equal(
      resolveFamilySegmentVisibility({
        threadId: "thr_bot_child",
        threads: [botParent, botChild],
        index: emptyWorkspaceIndex,
        headerTabsMode: "auto",
        sidebarMode: "threads",
        now: 1_700_000_200_000,
      }),
      true,
      "FamilySegment remains visible in Threads sidebar mode under auto header tabs",
    );

    // WorkspaceTabStrip renders cleanly in untitled mode without [Thread ⋯].
    const untitledStripHtml = renderToStaticMarkup(
      createElement(WorkspaceTabStrip, {
        tabs: [rootTab],
        activeThreadId: null,
        activeFamily: { kind: "none" },
        untitled: true,
        onNewChat: () => {},
      }),
    );
    assert.match(untitledStripHtml, /data-harbor-workspace-header=""/);
    assert.match(untitledStripHtml, /data-tab-id="__untitled__"/);
    assert.doesNotMatch(untitledStripHtml, /data-host-thread-menu=/);
  });

  it("translates vertical wheel deltas (pixel and line deltaMode) into horizontal ScrollStrip scrolling", async () => {
    const html = renderToStaticMarkup(
      createElement(
        ScrollStrip,
        { className: "flex min-w-0 flex-1 items-center gap-1" },
        createElement("span", null, "Child"),
      ),
    );
    assert.match(html, /\boverflow-x-auto\b/);
    assert.match(html, /\bno-scrollbar\b/);

    const stripSource = readFileSync(
      path.join(pluginRoot, "components/header/WorkspaceTabStrip.tsx"),
      "utf8",
    );
    assert.match(stripSource, /data-harbor-workspace-header="" className="flex w-full min-w-0 max-w-full shrink-0 flex-col"/);

    const globals = globalThis as {
      IS_REACT_ACT_ENVIRONMENT?: boolean;
      document?: Document;
      window?: unknown;
      ResizeObserver?: unknown;
      MutationObserver?: unknown;
      requestAnimationFrame?: (cb: () => void) => number;
      cancelAnimationFrame?: (id: number) => void;
    };
    const prevAct = globals.IS_REACT_ACT_ENVIRONMENT;
    const prevDoc = globals.document;
    const prevWindow = globals.window;
    const prevResize = globals.ResizeObserver;
    const prevMut = globals.MutationObserver;
    const prevRaf = globals.requestAnimationFrame;
    const prevCaf = globals.cancelAnimationFrame;
    const doc = createMiniDocument();
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    globals.document = doc;
    globals.window = { HTMLIFrameElement: class {} };
    globals.ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
    globals.MutationObserver = class {
      observe() {}
      disconnect() {}
    };
    globals.requestAnimationFrame = () => 1;
    globals.cancelAnimationFrame = () => {};

    const origCreateElement = doc.createElement.bind(doc);
    const wheelListeners = new Map<unknown, { cb: (event: WheelEvent) => void; passive?: boolean }[]>();
    doc.createElement = ((tag: string) => {
      const node = origCreateElement(tag) as unknown as HTMLElement & MiniNode & {
        scrollLeft: number;
        scrollWidth: number;
        clientWidth: number;
      };
      node.scrollLeft = 0;
      node.scrollWidth = 800;
      node.clientWidth = 300;
      node.addEventListener = (type: string, cb: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
        if (type === "wheel" && typeof cb === "function") {
          const list = wheelListeners.get(node) ?? [];
          list.push({
            cb: cb as (event: WheelEvent) => void,
            passive: typeof opts === "object" ? opts.passive : undefined,
          });
          wheelListeners.set(node, list);
        }
      };
      node.removeEventListener = (type: string, cb: EventListenerOrEventListenerObject) => {
        if (type === "wheel" && typeof cb === "function") {
          const list = wheelListeners.get(node) ?? [];
          wheelListeners.set(node, list.filter((entry) => entry.cb !== cb));
        }
      };
      return node;
    }) as typeof doc.createElement;

    const clientRoot = createRoot(container);
    try {
      await act(async () => {
        clientRoot.render(
          createElement(
            ScrollStrip,
            { className: "flex min-w-0 flex-1 items-center gap-1" },
            createElement("span", null, "Wave 1"),
          ),
        );
      });
      const stripEl = collectElements(
        container as unknown as MiniNode,
        (el) => "data-harbor-scroll-strip" in el.attributes,
      )[0] as unknown as HTMLElement & {
        scrollLeft: number;
        scrollWidth: number;
        clientWidth: number;
      };
      const entries = wheelListeners.get(stripEl) ?? [];
      assert.equal(entries.length, 1);
      assert.equal(entries[0]?.passive, false);
      const fireWheel = (patch: Partial<WheelEvent>) => {
        let prevented = false;
        entries[0]?.cb({
          deltaX: 0,
          deltaY: 0,
          deltaMode: 0,
          preventDefault() {
            prevented = true;
          },
          ...patch,
        } as WheelEvent);
        return prevented;
      };

      // At start scrolling backwards does not prevent default page scroll.
      assert.equal(fireWheel({ deltaY: -60 }), false);
      assert.equal(stripEl.scrollLeft, 0);

      // Vertical pixel wheel scrolls sideways and consumes the event.
      assert.equal(fireWheel({ deltaY: 120, deltaMode: 0 }), true);
      assert.equal(stripEl.scrollLeft, 120);

      // Line-mode mouse wheel scales by 16px per line.
      assert.equal(fireWheel({ deltaY: 3, deltaMode: 1 }), true);
      assert.equal(stripEl.scrollLeft, 168);

      // Dominant horizontal trackpad swipe is left to native scrolling.
      assert.equal(fireWheel({ deltaX: 50, deltaY: 10 }), false);
      assert.equal(stripEl.scrollLeft, 168);

      // Clamps at overflow max without overshooting, then chains once flush.
      assert.equal(fireWheel({ deltaY: 500, deltaMode: 0 }), true);
      assert.equal(stripEl.scrollLeft, 500);
      assert.equal(fireWheel({ deltaY: 50, deltaMode: 0 }), false);
    } finally {
      act(() => {
        clientRoot.unmount();
      });
      globals.IS_REACT_ACT_ENVIRONMENT = prevAct;
      globals.document = prevDoc;
      globals.window = prevWindow;
      globals.ResizeObserver = prevResize;
      globals.MutationObserver = prevMut;
      globals.requestAnimationFrame = prevRaf;
      globals.cancelAnimationFrame = prevCaf;
    }
  });

  it("delegates thread context menus to host experimental_ThreadActionsContextMenu with Harbor inline items and bulk mode", () => {
    const copied: string[] = [];
    let linkedTarget: string | null | undefined;
    const inline = buildHarborInlineThreadActions({
      thread: { id: "thr_example_1", isArchived: false, projectId: "proj_example_1" },
      canToggleChildren: true,
      childCount: 2,
      expanded: false,
      canPark: true,
      copyThreadId: (id: string) => copied.push(id),
      treeActions: {
        adoptableFeatures: [{ id: "feat_1", name: "Payments" } as never],
        threadFeatureLink: () => null,
        onLinkThreadToFeature: (_threadId: string, featureId: string | null) => {
          linkedTarget = featureId;
        },
        onOpenFeatureHub: () => {},
      },
    }) as ReadonlyArray<{
      key: string;
      action: { run: (input: { value?: string; requestRename: (id: string) => void }) => void };
    }>;
    assert.deepEqual(
      inline.map((item) => item.key),
      [
        "harbor-toggle-children",
        "harbor-copy-id",
        "harbor-link-to-feature",
        "harbor-snooze-tomorrow",
        "harbor-settle",
      ],
    );
    inline.find((item) => item.key === "harbor-copy-id")?.action.run({
      requestRename: () => {},
    });
    assert.deepEqual(copied, ["thr_example_1"]);
    inline.find((item) => item.key === "harbor-link-to-feature")?.action.run({
      value: "feat_1",
      requestRename: () => {},
    });
    assert.equal(linkedTarget, "feat_1");

    const bulkInline = buildHarborInlineThreadActions({
      thread: { id: "thr_example_1", isArchived: false, projectId: "proj_example_1" },
      canPark: true,
      bulkThreadIds: ["thr_example_1", "thr_example_2"],
    });
    assert.deepEqual(bulkInline, []);

    const localInline = buildTreeRowLocalInlineActions({
      canToggleChildren: true,
      childCount: 2,
      expanded: false,
    }) as ReadonlyArray<{ key: string }>;
    assert.deepEqual(
      localInline.map((item) => item.key),
      ["harbor-toggle-children"],
    );

    const singleMenuHtml = renderToStaticMarkup(
      createElement(
        ThreadRowMenu,
        {
          thread: makeThread(),
          canToggleChildren: true,
          childCount: 2,
          canPark: true,
        },
        createElement("div", null, "Row"),
      ),
    );
    assert.match(singleMenuHtml, /data-inline-keys="harbor-toggle-children"/);

    const menuHtml = renderToStaticMarkup(
      createElement(
        ThreadRowMenu,
        {
          thread: makeThread(),
          canPark: true,
          bulkThreadIds: ["thr_example_1", "thr_example_2"],
        },
        createElement("div", null, "Row"),
      ),
    );
    assert.match(menuHtml, /data-host-thread-context-menu="thr_example_1"/);
    assert.match(menuHtml, /data-bulk-count="2"/);
    assert.match(menuHtml, /data-inline-keys=""/);
  });

  it("renders compact host badges, all four diff modes, RollupJump layering, hover preview host rows, and WorkspaceRow card layouts", async () => {
    const compactHostSvg = renderToStaticMarkup(
      createElement(HostDeviceBadge, {
        hostName: "Mac mini",
        remote: true,
        compact: true,
      }),
    );
    assert.match(compactHostSvg, /data-harbor-host-badge="remote"/);
    assert.match(compactHostSvg, /class="[^"]*\bsize-3\b[^"]*opacity-85"/);
    assert.match(compactHostSvg, /<span class="sr-only">Remote host: Mac mini<\/span>/);
    assert.doesNotMatch(compactHostSvg, /font-medium">Mac mini</);

    const compactHostIcon = renderToStaticMarkup(
      createElement(HostDeviceBadge, {
        hostName: "studio",
        hostIcon: "MonitorApple",
        remote: false,
        compact: true,
      }),
    );
    assert.match(compactHostIcon, /data-bb-icon="MonitorApple"/);
    assert.match(compactHostIcon, /class="[^"]*\bsize-3\b[^"]*opacity-85"/);
    assert.match(compactHostIcon, /<span class="sr-only">Host: studio<\/span>/);

    const fullDiff = renderToStaticMarkup(
      createElement(ChangeCounts, { changes: { insertions: 42, deletions: 7 }, mode: "full" }),
    );
    assert.match(fullDiff, /\+42/);
    assert.match(fullDiff, /-7/);

    const compactMixed = renderToStaticMarkup(
      createElement(ChangeCounts, { changes: { insertions: 42, deletions: 7 }, mode: "compact" }),
    );
    assert.match(compactMixed, /data-harbor-diff-mode="compact"/);
    assert.match(compactMixed, /±49/);

    const compactAdd = renderToStaticMarkup(
      createElement(ChangeCounts, { changes: { insertions: 12, deletions: 0 }, mode: "compact" }),
    );
    assert.match(compactAdd, /\+12/);

    const compactDel = renderToStaticMarkup(
      createElement(ChangeCounts, { changes: { insertions: 0, deletions: 8 }, mode: "compact" }),
    );
    assert.match(compactDel, /-8/);

    assert.equal(
      renderToStaticMarkup(
        createElement(ChangeCounts, { changes: { insertions: 30, deletions: 19 }, mode: "major-only" }),
      ),
      "",
    );
    const majorVisible = renderToStaticMarkup(
      createElement(ChangeCounts, { changes: { insertions: 30, deletions: 20 }, mode: "major-only" }),
    );
    assert.match(majorVisible, /data-harbor-diff-mode="major-only"/);
    assert.match(majorVisible, /±50/);

    const dotDiff = renderToStaticMarkup(
      createElement(ChangeCounts, { changes: { insertions: 12, deletions: 3 }, mode: "dot" }),
    );
    assert.match(dotDiff, /data-harbor-diff-mode="dot"/);
    assert.match(dotDiff, /rounded-full bg-amber-500\/85/);
    assert.match(dotDiff, /<span class="sr-only">Uncommitted changes: \+12 -3<\/span>/);

    const locationHtml = renderToStaticMarkup(
      createElement(ThreadLocation, {
        thread: makeThread({
          host: { id: "host_mini", name: "Mac mini" },
        }),
        showBranch: true,
        showHost: true,
        remoteHost: true,
        compactHost: true,
      }),
    );
    assert.match(locationHtml, /class="[^"]*\bsize-3\b[^"]*opacity-85"/);
    assert.match(locationHtml, /<span class="sr-only">Remote host: Mac mini<\/span>/);
    assert.doesNotMatch(locationHtml, /font-medium">Mac mini</);

    const now = 1_700_000_600_000;
    const activeThread = makeThread({
      id: "thr_sample0001",
      indicator: "runtime",
    });
    const rollup = rollupThreads([activeThread], now);
    const rollupJumpHtml = renderToStaticMarkup(
      createElement(RollupJump, {
        rollup,
        onJump: () => {},
        onFallback: () => {},
      }),
    );
    assert.match(rollupJumpHtml, /data-harbor-rollup-jump=""/);
    assert.match(rollupJumpHtml, /pointer-events-auto relative z-10/);

    const hoverCardSource = readFileSync(
      path.join(pluginRoot, "components/ui/hover-card.tsx"),
      "utf8",
    );
    assert.match(hoverCardSource, /\[data-harbor-rollup-jump\]/);

    const baseWorkspace = {
      kind: "git-worktree" as const,
      key: "ws_sample0001",
      label: "UI Refresh",
      alias: "UI Refresh" as string | null,
      branch: "feat/ui-refresh" as string | null,
      environmentId: "env_checkout",
      environmentIds: ["env_checkout"],
      path: "/repos/acme-app/ui-refresh",
      hostId: "host_mini",
      diagnostic: null,
      managed: true,
      createdAt: now - 3_600_000,
      dangling: false,
      lastActiveAt: (now - 5 * 60_000) as number | null,
      featureId: null,
      parentKey: null,
      canonicalEnvironmentId: "env_checkout",
      unseen: false,
    };

    const previewWithBranch = buildWorkspaceHoverPreview({
      title: "UI Refresh",
      ref: baseWorkspace,
      projectName: "acme-app",
      path: baseWorkspace.path,
      hostName: "Mac mini",
      isRemoteHost: true,
      changes: { insertions: 42, deletions: 7 },
      pullRequest: null,
      threadCount: 2,
      latestThreadUpdatedAt: null,
      now,
    });
    assert.deepEqual(
      previewWithBranch.rows.slice(0, 2).map((row: { label: string; value: string }) => [row.label, row.value]),
      [
        ["Branch", "feat/ui-refresh"],
        ["Remote host", "Mac mini"],
      ],
    );
    assert.ok(
      previewWithBranch.rows.some(
        (row: { label: string; value: string }) => row.label === "Active" && row.value === "5m ago",
      ),
    );

    const previewWithoutBranch = buildWorkspaceHoverPreview({
      title: "main",
      ref: { ...baseWorkspace, alias: null, branch: "main", label: "main" },
      projectName: "sample-portal",
      path: baseWorkspace.path,
      hostName: "studio",
      isRemoteHost: false,
      changes: null,
      pullRequest: null,
      threadCount: 1,
      latestThreadUpdatedAt: null,
      now,
    });
    assert.deepEqual(
      previewWithoutBranch.rows[0] && [previewWithoutBranch.rows[0].label, previewWithoutBranch.rows[0].value],
      ["Host", "studio"],
    );

    const viewState = {
      isGroupCollapsed: () => false,
      setGroupCollapsed: () => {},
      isProjectCollapsed: () => false,
      setProjectCollapsed: () => {},
      isArchivedShelfOn: () => false,
      setArchivedShelf: () => {},
      isFeatureExpanded: () => false,
      setFeatureExpanded: () => {},
      featureFilter: "all" as const,
      setFeatureFilter: () => {},
      featureSort: "manual" as const,
      setFeatureSort: () => {},
      isFeaturePinned: () => false,
      setFeaturePinned: () => {},
      toggleFeaturePinned: () => {},
      parkedFeaturesOpen: false,
      setParkedFeaturesOpen: () => {},
      isInactiveProjectExpanded: () => false,
      setInactiveProjectExpanded: () => {},
      toggleInactiveProject: () => {},
      isWorkspaceExpanded: () => false,
      setWorkspaceExpanded: () => {},
      setWorkspaceFolded: () => {},
      familyOverride: () => null,
      setFamilyOverride: () => {},
    };
    const noop = () => {};
    const makeWorkspaceNode = (ref: typeof baseWorkspace, families: readonly unknown[]) => ({
      ref,
      families,
      rollup: rollupThreads(
        (families as Array<{ root: Record<string, unknown>; children: Record<string, unknown>[] }>).flatMap(
          (f) => [f.root, ...f.children],
        ) as never,
        now,
      ),
    });
    const renderWorkspaceCard = (
      node: ReturnType<typeof makeWorkspaceNode>,
      prefOverrides: Record<string, unknown> = {},
      liveOverrides: Record<string, unknown> = {},
    ) => {
      const preferences = resolveHarborPreferences(prefOverrides);
      const treeActions = {
        firstLevel: "workspaces" as const,
        providerInfoById: new Map(),
        hostNameById: new Map([["host_mini", "Mac mini"], ["host_studio", "studio"]]),
        hostsById: {
          host_mini: { id: "host_mini", name: "Mac mini", icon: "MonitorApple" },
          host_studio: { id: "host_studio", name: "studio" },
        },
        primaryHostId: "host_studio",
        distinctHostCount: 2,
        preferences,
        onNavigate: noop,
        selectionHintId: "hint",
        onToggleRoot: noop,
        onNewThreadInWorkspace: noop,
        reorderEnabled: false,
        reorderDisabledReason: null,
        workspaceReorderEnabled: false,
        workspaceReorderDisabledReason: null,
        onWorkspaceReorder: noop,
        onWorkspaceKeyboardMove: noop,
        onReorder: noop,
        onKeyboardMove: noop,
        pinnedReorderEnabled: false,
        pinnedReorderDisabledReason: null,
        onPinnedKeyboardMove: noop,
        onUnarchiveArchived: noop,
        onRenameGroup: noop,
        onRemoveGroup: noop,
        onRenameWorktree: noop,
      };
      const treeLive = {
        activeThreadId: null,
        activeWorkspaceKey: null,
        activeFeatureId: null,
        searching: false,
        forceExpanded: false,
        now,
        lifecycle: { canPark: () => false, settle: noop, snooze: noop },
        paths: { projects: {}, environments: {}, hosts: {} },
        pullRequests: new Map(),
        workspaceChanges: new Map(),
        activeConflictEnvIds: new Set<string>(),
        selectionMode: false,
        selectedRootIds: new Set<string>(),
        archivedByProject: new Map(),
        ...liveOverrides,
      };
      return createElement(
        HarborViewStateProvider,
        { value: viewState },
        createElement(
          TreeActionsProvider,
          { value: treeActions as never },
          createElement(
            TreeLiveStateProvider,
            { value: treeLive as never },
            createElement(WorkspaceRow, {
              node: node as never,
              projectId: "proj_sample0001",
              projectName: "acme-app",
              variant: "card",
            }),
          ),
        ),
      );
    };

    const twoLineNode = makeWorkspaceNode(baseWorkspace, [
      { root: makeThread({ id: "thr_sample0001", indicator: "runtime", updatedAt: now - 2 * 60_000 }), children: [] },
      { root: makeThread({ id: "thr_sample0002", indicator: "idle", updatedAt: now - 4 * 60_000 }), children: [] },
    ]);
    const twoLineHtml = renderToStaticMarkup(
      renderWorkspaceCard(
        twoLineNode,
        {
          workspaceRowLayout: "two-line",
          workspaceGlyphMode: "separate",
          workspaceHostScope: "remote-only",
          workspaceHostStyle: "icon",
          diffDisplayMode: "compact",
        },
        {
          pullRequests: new Map([
            [
              "env_checkout",
              {
                number: 128,
                title: "Refresh UI layout",
                url: "https://github.com/example/acme-app/pull/128",
                state: "open",
              },
            ],
          ]),
          workspaceChanges: new Map([["env_checkout", { insertions: 42, deletions: 7 }]]),
        },
      ),
    );
    assert.match(twoLineHtml, /data-harbor-workspace-card="ws_sample0001"/);
    assert.match(twoLineHtml, /min-h-11 py-1\.5 pl-2/);
    assert.match(twoLineHtml, /data-harbor-workspace-line="2"/);
    assert.match(twoLineHtml, /data-bb-icon="GitBranch"/);
    assert.match(twoLineHtml, /data-harbor-status-dot="working"/);
    assert.doesNotMatch(twoLineHtml, /title="Branch: feat\/ui-refresh"/);
    assert.match(twoLineHtml, /feat\/ui-refresh/);
    assert.doesNotMatch(twoLineHtml, /flex-wrap/);
    assert.match(twoLineHtml, /#128/);
    assert.match(twoLineHtml, /±49/);
    assert.match(twoLineHtml, /data-bb-icon="MonitorApple"/);
    assert.match(twoLineHtml, /<span class="sr-only">Remote host: Mac mini<\/span>/);
    assert.match(twoLineHtml, /title="Last active">2m</);

    const twoLineWithBranchHtml = renderToStaticMarkup(
      renderWorkspaceCard(twoLineNode, {
        workspaceRowLayout: "two-line",
        workspaceShowBranch: true,
      }),
    );
    assert.match(twoLineWithBranchHtml, /title="Branch: feat\/ui-refresh"/);
    assert.match(twoLineWithBranchHtml, /min-w-0 max-w-\[9\.5rem\] shrink truncate/);

    // Auto-collapse: when all metadata items are disabled/empty, two-line card collapses to single line.
    const collapsedNode = makeWorkspaceNode(
      { ...baseWorkspace, hostId: "host_studio", lastActiveAt: null, branch: null, alias: "docs-cleanup", label: "docs-cleanup" },
      [],
    );
    const collapsedHtml = renderToStaticMarkup(
      renderWorkspaceCard(collapsedNode, {
        workspaceRowLayout: "two-line",
        workspaceShowBranch: false,
        workspaceShowThreadCount: false,
        workspaceShowPullRequest: false,
        workspaceShowDiff: false,
        workspaceShowLastActive: false,
        workspaceShowConflict: false,
        workspaceHostScope: "off",
      }),
    );
    assert.match(collapsedHtml, /min-h-7 pl-2/);
    assert.doesNotMatch(collapsedHtml, /min-h-11/);
    assert.doesNotMatch(collapsedHtml, /data-harbor-workspace-line="2"/);

    // Rename mode renders WorkspaceNameField exclusively without background label/badges/button.
    const globals = globalThis as {
      IS_REACT_ACT_ENVIRONMENT?: boolean;
      document?: Document;
      window?: unknown;
      __harborStubMenuHandlers?: Map<string, () => void>;
    };
    const prevAct = globals.IS_REACT_ACT_ENVIRONMENT;
    const prevDoc = globals.document;
    const prevWindow = globals.window;
    const prevHandlers = globals.__harborStubMenuHandlers;
    const menuHandlers = new Map<string, () => void>();
    const doc = createMiniDocument();
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    globals.document = doc;
    globals.window = { HTMLIFrameElement: class {} };
    globals.__harborStubMenuHandlers = menuHandlers;
    const clientRoot = createRoot(container);
    try {
      await act(async () => {
        clientRoot.render(
          renderWorkspaceCard(twoLineNode, {
            workspaceRowLayout: "two-line",
            workspaceGlyphMode: "separate",
          }),
        );
      });
      const triggerRename = menuHandlers.get("Rename worktree…");
      assert.ok(triggerRename, "Rename worktree… menu handler must be registered");
      await act(async () => {
        triggerRename();
      });
      const rootNode = container as unknown as MiniNode;
      const renameInputs = collectElements(
        rootNode,
        (el) => el.tagName === "INPUT" && el.attributes["aria-label"] === "Rename worktree UI Refresh",
      );
      assert.equal(renameInputs.length, 1);
      assert.equal(
        collectElements(rootNode, (el) => "data-harbor-workspace-line" in el.attributes).length,
        0,
      );
      assert.equal(
        collectElements(rootNode, (el) => "data-harbor-status-dot" in el.attributes).length,
        0,
      );
      assert.equal(
        collectElements(rootNode, (el) => el.tagName === "BUTTON" && el.attributes["aria-label"] === "UI Refresh").length,
        0,
      );
    } finally {
      act(() => {
        clientRoot.unmount();
      });
      globals.IS_REACT_ACT_ENVIRONMENT = prevAct;
      globals.document = prevDoc;
      globals.window = prevWindow;
      globals.__harborStubMenuHandlers = prevHandlers;
    }
  });

  it("keeps WorkspaceRowsPreview 1-line parity (branch subtitle + age + hover collapse) and zero circular view-menu imports", () => {
    const singleLinePreviewHtml = renderToStaticMarkup(
      createElement(WorkspaceRowsPreview, {
        preferences: resolveHarborPreferences({
          workspaceRowLayout: "single-line",
          workspaceActionsVisibility: "hover",
          workspaceShowBranch: true,
          workspaceShowLastActive: true,
        }),
        multipleMachines: true,
      }),
    );
    assert.match(singleLinePreviewHtml, /data-harbor-preview-layout="single-line"/);
    assert.match(singleLinePreviewHtml, /feat\/ui-refresh/);
    assert.match(singleLinePreviewHtml, />2m</);
    assert.match(singleLinePreviewHtml, /tabindex="-1"/);
    assert.match(singleLinePreviewHtml, /w-0 overflow-hidden opacity-0/);

    const wsBlocksSrc = readFileSync(
      path.join(pluginRoot, "components/inbox/view-menu-workspace-blocks.tsx"),
      "utf8",
    );
    assert.doesNotMatch(wsBlocksSrc, /from\s+["']@\/components\/inbox\/view-menu-blocks["']/);

    const spreadPreviewHtml = renderToStaticMarkup(
      createElement(WorkspaceRowsPreview, {
        preferences: resolveHarborPreferences({
          workspaceRowLayout: "two-line",
        }),
        multipleMachines: true,
      }),
    );
    assert.match(spreadPreviewHtml, /data-harbor-preview-align="spread"/);
    assert.match(spreadPreviewHtml, /ml-auto flex shrink-0 items-center justify-end/);
    assert.doesNotMatch(spreadPreviewHtml, /flex-wrap/);

    const rightPreviewHtml = renderToStaticMarkup(
      createElement(WorkspaceRowsPreview, {
        preferences: resolveHarborPreferences({
          workspaceRowLayout: "two-line",
          workspaceMetaAlign: "right",
        }),
        multipleMachines: true,
      }),
    );
    assert.match(rightPreviewHtml, /data-harbor-preview-align="right"/);
    assert.match(rightPreviewHtml, /justify-end/);

    const leftPreviewHtml = renderToStaticMarkup(
      createElement(WorkspaceRowsPreview, {
        preferences: resolveHarborPreferences({
          workspaceRowLayout: "two-line",
          workspaceMetaAlign: "left",
        }),
        multipleMachines: true,
      }),
    );
    assert.match(leftPreviewHtml, /data-harbor-preview-align="left"/);
    assert.doesNotMatch(
      leftPreviewHtml,
      /ml-auto flex shrink-0 items-center justify-end/,
    );
  });
});
