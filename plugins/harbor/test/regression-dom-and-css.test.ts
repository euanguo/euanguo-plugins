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
  "@bb-ui/tabs",
  "@bb-ui/pill",
  "@bb-ui/icon",
  "@bb-ui/tooltip",
  "@bb-ui/popover",
  "@bb-ui/dropdown-menu",
  "@bb-ui/context-menu",
  "@bb-ui/dialog",
  "@bb-ui/hover-card",
  "@bb-ui/hooks/use-compact-viewport",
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
        path.join(pluginRoot, "components/settings/settings-tabs.tsx"),
        path.join(pluginRoot, "components/inbox/features-switch.tsx"),
        path.join(pluginRoot, "components/inbox/thread-row-lines.tsx"),
        path.join(pluginRoot, "components/inbox/thread-row-link.tsx"),
        path.join(pluginRoot, "components/inbox/row-metadata.tsx"),
        path.join(pluginRoot, "components/header/workspace-tab-item.tsx"),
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
export function experimental_ProviderIcon({ provider, providerKind: _pk, className, ...rest }) {
  return createElement("span", { "data-provider-icon": provider?.id ?? "unknown", className, ...rest });
}
export function useRpc() {
  return { call: async () => ({}) };
}
export async function experimental_copyToClipboard() {
  return true;
}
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
  if (id === "@bb-ui/icon") {
    return `
import { createElement } from "react";
export function Icon({ name, className, ...rest }) {
  return createElement("svg", { "data-bb-icon": name, className, ...rest });
}
`;
  }
  if (id === "@bb-ui/hooks/use-compact-viewport") {
    return `export function useIsCompactViewport() { return false; }`;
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
export const DropdownMenuItem = box("item");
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
export function HoverCardContent({ children, ...rest }) {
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
  { SettingsTabs },
  { ChangeCounts, HostDeviceBadge, WorkspaceConflictBadge },
  {
    WorkspaceTabItem,
    TAB_FLOOR_SIZER_CLASS,
    workspaceTabSizingClass,
  },
  { OVERLAY_Z_VALUES, Z_DIALOG, Z_DIALOG_POPOVER, Z_HOVER, Z_MENU, Z_SUBMENU, Z_TOOLTIP },
  { Menu, MENU_CONTENT_CLASS, MENU_SUBMENU_CLASS },
  { Popover, PopoverContent, PopoverTrigger },
  { HarborTooltip },
  { Modal },
  { overlayCoordinator },
  { resolveSidebarRowLayout },
  { familyStatusPresentation },
] = await Promise.all([
  compiledImport("components/inbox/thread-row-lines.js"),
  compiledImport("components/inbox/features-switch.js"),
  compiledImport("components/inbox/thread-row-link.js"),
  compiledImport("components/settings/settings-tabs.js"),
  compiledImport("components/inbox/row-metadata.js"),
  compiledImport("components/header/workspace-tab-item.js"),
  compiledImport("components/ui/overlay-layers.js"),
  compiledImport("components/ui/menu.js"),
  compiledImport("components/ui/popover.js"),
  compiledImport("components/ui/tooltip.js"),
  compiledImport("components/ui/modal.js"),
  compiledImport("lib/ui/overlay-coordinator.js"),
  compiledImport("lib/domain/thread-row-layout.js"),
  compiledImport("lib/domain/family-status.js"),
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
});
