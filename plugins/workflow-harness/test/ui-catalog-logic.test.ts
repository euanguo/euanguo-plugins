import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GATE_KIND_LABELS, addableSkills, defaultCandidateOf, defaultEnvironmentOf, defaultModelOf,
  environmentById, gateCommandsText, gateKindLabel, isReasoningLevel, parseGateCommands, projectById,
  reasoningLevelsFor,
  type CatalogEnvironmentView, type CatalogModelView, type CatalogProjectView, type CatalogProviderView,
  type CatalogSkillView } from "../hooks/catalog-logic.ts";

/**
 * The picker vocabulary is pure data plus pure functions, so the guarantees the
 * UI relies on are testable without a renderer: no raw gate enum reaches a
 * label, a project switch lands on a usable environment, orchestrator skills
 * are never offered to a leaf node, and gate command text round-trips.
 */

const environment = (id: string, status: string | null, baseBranch: string | null): CatalogEnvironmentView => ({
  id, name: id, path: `/repos/acme-app/${id}`, hostId: "host_sample0001", baseBranch, status });

const project = (environments: readonly CatalogEnvironmentView[]): CatalogProjectView => ({
  id: "proj_sample0001", name: "acme-app", defaultPath: "/repos/acme-app",
  defaultHostId: "host_sample0001", environments: [...environments] });

const model = (overrides: Partial<CatalogModelView> = {}): CatalogModelView => ({
  model: "deepseek-v9", displayName: "DeepSeek V9", isDefault: false,
  reasoningLevels: [], defaultReasoningLevel: null, ...overrides });

describe("catalog labels", () => {
  it("names every gate kind in Chinese and never leaks the raw enum", () => {
    for (const [kind, label] of Object.entries(GATE_KIND_LABELS)) {
      assert.notEqual(label, kind);
      assert.equal(gateKindLabel(kind), label);
    }
    assert.equal(gateKindLabel(null), "人工确认");
    assert.equal(gateKindLabel(undefined), "人工确认");
    assert.equal(gateKindLabel("not_a_gate"), "人工确认");
  });
});

describe("project and environment resolution", () => {
  const ready = environment("env_ready", "ready", "main");
  const broken = environment("env_broken", "error", null);
  const unknownStatus = environment("env_unknown", null, null);

  it("resolves a project by id and an environment inside it", () => {
    const acme = project([ready, broken]);
    assert.equal(projectById([acme], "proj_sample0001"), acme);
    assert.equal(projectById([acme], "proj_missing"), null);
    assert.equal(projectById([acme], null), null);
    assert.equal(environmentById(acme, "env_broken"), broken);
    assert.equal(environmentById(acme, "env_missing"), null);
    assert.equal(environmentById(null, "env_ready"), null);
  });

  it("prefers a ready environment, then one with no status, then the first", () => {
    assert.equal(defaultEnvironmentOf(project([broken, ready]))?.id, "env_ready");
    assert.equal(defaultEnvironmentOf(project([broken, unknownStatus]))?.id, "env_unknown");
    assert.equal(defaultEnvironmentOf(project([broken]))?.id, "env_broken");
    assert.equal(defaultEnvironmentOf(project([])), null);
    assert.equal(defaultEnvironmentOf(null), null);
  });
});

describe("provider and skill pickers", () => {
  it("offers only leaf skills that are not already mounted", () => {
    const skills: readonly CatalogSkillView[] = [
      { name: "oil-frontend", description: null, isClassB: false },
      { name: "poteto-mode", description: null, isClassB: true },
      { name: "arena", description: null, isClassB: true },
      { name: "shadcn", description: null, isClassB: false } ];
    assert.deepEqual(addableSkills(skills, []).map((skill) => skill.name), ["oil-frontend", "shadcn"]);
    assert.deepEqual(addableSkills(skills, ["oil-frontend"]).map((skill) => skill.name), ["shadcn"]);
  });

  it("falls back to the engine reasoning list and picks a provider's default model", () => {
    assert.deepEqual(reasoningLevelsFor(null), ["none", "low", "medium", "high", "xhigh", "max"]);
    assert.deepEqual(reasoningLevelsFor(model()), ["none", "low", "medium", "high", "xhigh", "max"]);
    assert.deepEqual(reasoningLevelsFor(model({ reasoningLevels: ["max"] })), ["max"]);

    const provider: CatalogProviderView = {
      id: "pi", name: "Pi", available: true,
      models: [model({ model: "first" }), model({ model: "preferred", isDefault: true })] };
    assert.equal(defaultModelOf(provider)?.model, "preferred");
    assert.equal(defaultModelOf({ ...provider, models: [model({ model: "only" })] })?.model, "only");
    assert.equal(defaultModelOf({ ...provider, models: [] }), null);
    assert.equal(defaultModelOf(null), null);
  });

  it("prefills a new cascade candidate from a provider's default model and level", () => {
    const provider: CatalogProviderView = {
      id: "pi", name: "Pi", available: true,
      models: [model({ model: "fallback" }), model({ model: "preferred", isDefault: true, defaultReasoningLevel: "max" })],
    };
    assert.deepEqual(defaultCandidateOf(provider), { providerId: "pi", model: "preferred", reasoningLevel: "max" });
    // A level the engine does not accept is dropped instead of written through.
    assert.deepEqual(
      defaultCandidateOf({ ...provider, models: [model({ model: "odd", isDefault: true, defaultReasoningLevel: "ultra" })] }),
      { providerId: "pi", model: "odd" },
    );
    assert.deepEqual(defaultCandidateOf(null), { providerId: "", model: "" });
    assert.equal(isReasoningLevel("max"), true);
    assert.equal(isReasoningLevel("ultra"), false);
    assert.equal(isReasoningLevel(null), false);
  });
});

describe("gate command text", () => {
  it("round-trips one command per line, trimming, deduping, and capping", () => {
    assert.deepEqual(parseGateCommands("npm test\n\n  npm run lint  \nnpm test\n"), ["npm test", "npm run lint"]);
    assert.deepEqual(parseGateCommands("   \n\t\n"), []);
    assert.equal(parseGateCommands(Array.from({ length: 40 }, (_, index) => `cmd ${index}`).join("\n")).length, 32);
    assert.equal(gateCommandsText(["npm test", "make build"]), "npm test\nmake build");
    assert.equal(gateCommandsText(undefined), "");
    assert.deepEqual(parseGateCommands(gateCommandsText(["npm test"])), ["npm test"]);
  });
});
