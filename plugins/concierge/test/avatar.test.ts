import assert from "node:assert/strict";
import test from "node:test";
import { validateAvatar } from "open-bot-avatar";
import {
  BOT_SHAPES,
  DICEBEAR_STYLES_META,
  mapAgentRuntimeToBotState,
  renderAvatarDataUri,
  renderAvatarSvgString,
  resolveAgentAvatarConfig,
  validateAvatarConfig,
} from "../lib/domain/avatar.ts";

test("all 17 MIT open-bot-avatar silhouettes validate and render SVG data URIs", () => {
  assert.equal(BOT_SHAPES.length, 17);
  for (const shape of BOT_SHAPES) {
    const check = validateAvatar(shape.definition);
    assert.equal(check.ok, true, `Shape ${shape.id} invalid`);
    const svg = renderAvatarSvgString({
      kind: "bot",
      shape: shape.id,
      color: "#3b82f6",
      material: "glass",
    });
    assert.ok(svg?.includes("<svg"));
    const uri = renderAvatarDataUri({
      kind: "bot",
      shape: shape.id,
      color: "#10b981",
      material: "fluffy",
    });
    assert.ok(uri?.startsWith("data:image/svg+xml;charset=utf-8,"));
  }
});

test("DiceBear CC0 character styles render offline SVG deterministically", () => {
  for (const meta of DICEBEAR_STYLES_META) {
    const uri1 = renderAvatarDataUri({
      kind: "dicebear",
      style: meta.id,
      seed: "concierge-test-seed",
      bg: "#dbeafe",
    });
    const uri2 = renderAvatarDataUri({
      kind: "dicebear",
      style: meta.id,
      seed: "concierge-test-seed",
      bg: "#dbeafe",
    });
    assert.ok(uri1?.startsWith("data:image/svg+xml;charset=utf-8,"));
    assert.equal(uri1, uri2);
  }
});

test("resolveAgentAvatarConfig deterministically falls back when avatarConfig is absent", () => {
  const first = resolveAgentAvatarConfig({
    id: "agt_alpha123",
    name: "Alpha",
    avatarColor: "#3b82f6",
  });
  const second = resolveAgentAvatarConfig({
    id: "agt_alpha123",
    name: "Alpha",
    avatarColor: "#3b82f6",
  });
  assert.deepEqual(first, second);
  assert.equal(first.kind, "bot");
});

test("validateAvatarConfig rejects unsafe upload MIME types and oversized data URLs", () => {
  assert.throws(() =>
    validateAvatarConfig({
      kind: "upload",
      dataUrl: "data:image/svg+xml;base64,PHN2Zz4=",
    }),
  );
  assert.throws(() =>
    validateAvatarConfig({
      kind: "upload",
      dataUrl: `data:image/png;base64,${"A".repeat(370_000)}`,
    }),
  );
  const valid = validateAvatarConfig({
    kind: "upload",
    dataUrl: "data:image/png;base64,iVBORw0KGgo=",
  });
  assert.equal(valid.kind, "upload");
});

test("mapAgentRuntimeToBotState maps activity, approvals, and thread state cleanly", () => {
  assert.deepEqual(
    mapAgentRuntimeToBotState({ paused: true, activity: "working" }),
    { state: "idle", mood: "neutral" },
  );
  assert.deepEqual(
    mapAgentRuntimeToBotState({ activity: "idle", pendingApprovals: 2 }),
    { state: "waiting", mood: "neutral" },
  );
  assert.deepEqual(
    mapAgentRuntimeToBotState({ liveThreadStatus: "error" }),
    { state: "blocked", mood: "neutral" },
  );
  assert.deepEqual(
    mapAgentRuntimeToBotState({ liveThreadStatus: "active" }),
    { state: "thinking", mood: "neutral" },
  );
  assert.deepEqual(
    mapAgentRuntimeToBotState({ activity: "working", activeWorkers: 1 }),
    { state: "working", mood: "happy" },
  );
  assert.deepEqual(mapAgentRuntimeToBotState({ activity: "idle" }), {
    state: "idle",
    mood: "happy",
  });
});
