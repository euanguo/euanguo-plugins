import assert from "node:assert/strict";
import test from "node:test";
import {
  resolvePermissionMode,
  resolveWorkerModel,
  selectFallbackCandidates,
} from "../lib/domain/permission-routing.ts";
import type { ProviderCatalogItemDto } from "../lib/schemas/concierge.ts";

const CATALOG: readonly ProviderCatalogItemDto[] = [
  {
    id: "pi",
    displayName: "Pi",
    available: true,
    permissionModes: ["full"],
    reasoningLevels: [
      { id: "low", label: "Low" },
      { id: "high", label: "High" },
    ],
    models: [
      {
        id: "ds41",
        model: "auto/deepseek-v4.1-flash",
        displayName: "DeepSeek V4.1",
        description: "Fast pool",
        isDefault: true,
        defaultReasoningEffort: "high",
      },
    ],
    modelLoadError: null,
  },
  {
    id: "antigravity-cli",
    displayName: "Antigravity",
    available: true,
    permissionModes: ["accept-edits"],
    reasoningLevels: [{ id: "high", label: "High" }],
    models: [
      {
        id: "neon",
        model: "gemini-4-neon",
        displayName: "Gemini 4 Neon",
        description: "Heavy reasoning",
        isDefault: true,
        defaultReasoningEffort: "high",
      },
    ],
    modelLoadError: null,
  },
  {
    id: "claude-code",
    displayName: "Claude Code",
    available: true,
    permissionModes: ["accept-edits", "auto"],
    reasoningLevels: [{ id: "low", label: "Low" }],
    models: [
      {
        id: "cc-ds",
        model: "auto/deepseek-v4.1-flash[1m]",
        displayName: "DeepSeek V4.1 1M",
        description: "1M context",
        isDefault: true,
        defaultReasoningEffort: "low",
      },
    ],
    modelLoadError: null,
  },
];

test("allows full-only providers like pi without rejecting", () => {
  const res = resolvePermissionMode({
    providerId: "pi",
    wanted: "auto",
    supportedModes: ["full"],
    allowFull: true,
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.permissionMode, "full");
    assert.equal(res.sessionOptions, null);
  }
});

test("passes sessionOptions mode=auto for accept-edits-only ACP providers", () => {
  const res = resolvePermissionMode({
    providerId: "antigravity-cli",
    wanted: "auto",
    supportedModes: ["accept-edits"],
    sessionOptions: [
      {
        id: "mode",
        type: "select",
        category: "mode",
        values: [{ id: "default" }, { id: "accept-edits" }, { id: "auto" }],
      },
    ],
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.permissionMode, "accept-edits");
    assert.deepEqual(res.sessionOptions, { mode: "auto" });
  }
});

test("allows any catalog provider for code tasks without hardcoded allowlist", () => {
  const selected = resolveWorkerModel({
    taskKind: "code",
    explicit: {
      providerId: "pi",
      model: "auto/deepseek-v4.1-flash",
      reasoning: "high",
    },
    catalog: CATALOG,
  });
  assert.ok(selected);
  assert.equal(selected.providerId, "pi");
  assert.equal(selected.model, "auto/deepseek-v4.1-flash");
  assert.equal(selected.source, "explicit");
});

test("excludes costGuardedProviders from automatic fallback chain", () => {
  const filtered = selectFallbackCandidates({
    currentProviderId: "pi",
    currentModel: "auto/deepseek-v4.1-flash",
    fallbackChain: [
      { providerId: "antigravity-cli", model: "gemini-4-neon" },
      { providerId: "claude-code", model: "auto/deepseek-v4.1-flash[1m]" },
    ],
    costGuardedProviders: ["antigravity-cli"],
    catalog: CATALOG,
  });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]?.providerId, "claude-code");
});

test("catalog_fallback skips costGuardedProviders and uses defaultReasoningEffort instead of first reasoning level", () => {
  const guardedProvider = CATALOG[1];
  const safeProvider = CATALOG[2];
  assert.ok(guardedProvider);
  assert.ok(safeProvider);
  const catalogWithGuardedFirst: readonly ProviderCatalogItemDto[] = [
    guardedProvider,
    {
      ...safeProvider,
      reasoningLevels: [
        { id: "none", label: "None" },
        { id: "low", label: "Low" },
      ],
    },
  ];
  const selected = resolveWorkerModel({
    taskKind: "general",
    catalog: catalogWithGuardedFirst,
    costGuardedProviders: ["antigravity-cli"],
  });
  assert.ok(selected);
  assert.equal(selected.source, "catalog_fallback");
  assert.equal(selected.providerId, "claude-code");
  assert.equal(selected.model, "auto/deepseek-v4.1-flash[1m]");
  assert.equal(selected.reasoning, "low");
});
