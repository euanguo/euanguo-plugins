import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type ModelCandidate,
  type ModelHealthRecord,
  type ProviderCatalogEntry,
  createEmptyCascades,
} from "../lib/schemas.ts";
import {
  makeModelHealthKey,
  makeModelSignature,
  moveCandidate,
  reorderCandidates,
  resolveEffectiveCascades,
  resolveEffectivePermissionMode,
  selectModelCandidate,
  selectParallelWaveCandidates,
} from "../server/model-router.ts";

const NOW = 1_700_000_100_000;

function cand(
  id: string,
  providerId: string,
  model: string,
  extra: Partial<ModelCandidate> = {},
): ModelCandidate {
  return {
    id,
    providerId,
    model,
    enabled: true,
    ...extra,
  };
}

describe("model-router", () => {
  it("supports dynamic reordering (up, down, top, explicit order)", () => {
    const list = [
      cand("a", "pi", "model-a"),
      cand("b", "pi", "model-b"),
      cand("c", "codex", "model-c"),
    ];
    assert.deepEqual(
      moveCandidate(list, "c", "top").map((c) => c.id),
      ["c", "a", "b"],
    );
    assert.deepEqual(
      moveCandidate(list, "b", "up").map((c) => c.id),
      ["b", "a", "c"],
    );
    assert.deepEqual(
      reorderCandidates(list, ["c", "b"]).map((c) => c.id),
      ["c", "b", "a"],
    );
  });

  it("skips candidates cooled down directly OR via shared quotaPoolKey", () => {
    const cascades = {
      ...createEmptyCascades(),
      worker: [
        cand("m1", "pi", "fast-1", { quotaPoolKey: "pool-shared" }),
        cand("m2", "pi", "fast-2", { quotaPoolKey: "pool-shared" }),
        cand("m3", "codex", "gpt-5.4"),
      ],
    };

    const health: ModelHealthRecord[] = [
      {
        key: makeModelHealthKey("host_1", "pi", "fast-1"),
        hostId: "host_1",
        providerId: "pi",
        model: "fast-1",
        quotaPoolKey: "pool-shared",
        consecutiveFailures: 1,
        cooldownUntil: NOW + 60_000,
        lastError: "HTTP 429 rate limited",
        updatedAt: NOW - 1000,
      },
    ];

    const res = selectModelCandidate({
      stage: "worker",
      hostId: "host_1",
      cascades,
      healthRecords: health,
      now: NOW,
    });
    assert.equal(res.candidate?.id, "m3");
    assert.equal(res.skippedReasons.length, 2);
  });

  it("avoids reviewer self-collision against last active worker model, and falls back gracefully if no alternative", () => {
    const cascades = {
      ...createEmptyCascades(),
      diff_review: [
        cand("r1", "pi", "model-alpha"),
        cand("r2", "codex", "model-beta"),
      ],
    };

    const res = selectModelCandidate({
      stage: "diff_review",
      hostId: "host_1",
      cascades,
      healthRecords: [],
      lastWorkerSignature: makeModelSignature("pi", "model-alpha"),
      heterogeneousReview: true,
      now: NOW,
    });
    assert.equal(res.candidate?.id, "r2");
    assert.equal(res.heterogeneousCollisionAvoided, true);
    assert.equal(res.heterogeneousFallback, false);

    // Only one model available -> falls back gracefully rather than deadlocking
    const singleCascade = {
      ...createEmptyCascades(),
      diff_review: [cand("r1", "pi", "model-alpha")],
    };
    const fallback = selectModelCandidate({
      stage: "diff_review",
      hostId: "host_1",
      cascades: singleCascade,
      healthRecords: [],
      lastWorkerSignature: makeModelSignature("pi", "model-alpha"),
      heterogeneousReview: true,
      now: NOW,
    });
    assert.equal(fallback.candidate?.id, "r1");
    assert.equal(fallback.heterogeneousFallback, true);
  });

  it("negotiates permissionMode against real provider capabilities (e.g. pi only supports full)", () => {
    const catalog: ProviderCatalogEntry[] = [
      {
        providerId: "pi",
        name: "Pi",
        available: true,
        permissionModes: ["full"],
        models: [],
        error: null,
      },
      {
        providerId: "codex",
        name: "Codex",
        available: true,
        permissionModes: ["accept-edits", "auto", "full"],
        models: [],
        error: null,
      },
    ];

    assert.equal(resolveEffectivePermissionMode("accept-edits", catalog[0]), "full");
    assert.equal(resolveEffectivePermissionMode("accept-edits", catalog[1]), "accept-edits");

    const cascades = {
      ...createEmptyCascades(),
      worker: [cand("w1", "pi", "model-x", { permissionMode: "accept-edits" })],
    };
    const selected = selectModelCandidate({
      stage: "worker",
      hostId: "host_1",
      cascades,
      healthRecords: [],
      catalog,
      now: NOW,
    });
    assert.equal(selected.resolvedPermissionMode, "full");
  });

  it("rejects unknown providerId/model against live catalog and respects explicit empty project cascade overrides", () => {
    const catalog: ProviderCatalogEntry[] = [
      {
        providerId: "codex",
        name: "Codex",
        available: true,
        permissionModes: ["auto", "full"],
        models: [
          {
            model: "gpt-5.4",
            displayName: "GPT 5.4",
            description: "",
            isDefault: true,
            reasoningLevels: ["high"],
            defaultReasoningLevel: "high",
            serviceTiers: [],
          },
        ],
        error: null,
      },
    ];

    const cascades = {
      ...createEmptyCascades(),
      worker: [
        cand("bad_prov", "nonexistent-provider", "m1"),
        cand("bad_model", "codex", "missing-model"),
        cand("good", "codex", "gpt-5.4"),
      ],
    };
    const res = selectModelCandidate({
      stage: "worker",
      hostId: "host_1",
      cascades,
      healthRecords: [],
      catalog,
      now: NOW,
    });
    assert.equal(res.candidate?.id, "good");
    assert.equal(res.skippedReasons.length, 2);

    // Explicit empty [] override clears global stage cascade without resurrecting global defaults
    const effective = resolveEffectiveCascades(cascades, {
      cascadeOverrides: { worker: [] },
    });
    assert.equal(effective.worker.length, 0);
  });

  it("spreads parallel wave worker picks across distinct quota pools and providers first", () => {
    const cascades = {
      ...createEmptyCascades(),
      worker: [
        cand("w1", "pi", "model-1", { quotaPoolKey: "pool-a" }),
        cand("w2", "pi", "model-2", { quotaPoolKey: "pool-a" }),
        cand("w3", "codex", "gpt-5.4", { quotaPoolKey: "pool-b" }),
        cand("w4", "antigravity-pro", "gemini-4-hydrogen", { quotaPoolKey: "pool-c" }),
      ],
    };

    const picks = selectParallelWaveCandidates({
      count: 3,
      hostId: "host_1",
      cascades,
      healthRecords: [],
      now: NOW,
    });
    assert.equal(picks.length, 3);
    // First 3 picks spread across distinct pools & providers (w1, w3, w4) before doubling up pool-a (w2)
    assert.deepEqual(
      picks.map((p) => p.candidate.id),
      ["w1", "w3", "w4"],
    );
  });
});
