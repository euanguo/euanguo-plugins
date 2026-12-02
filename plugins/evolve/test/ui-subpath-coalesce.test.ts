import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  coalesceDecision,
  REALTIME_COALESCE_MS,
} from "../lib/ui/realtime-coalesce.ts";
import { formatEvolveSubPath, parseEvolveSubPath } from "../lib/ui/subpath.ts";

describe("evolve UI routing & realtime coalescing", () => {
  it("parses and formats project & section subPaths safely", () => {
    assert.deepEqual(parseEvolveSubPath(""), {
      projectKey: null,
      section: "overview",
    });
    assert.deepEqual(parseEvolveSubPath("acme-app-1234567890ab/codegraph"), {
      projectKey: "acme-app-1234567890ab",
      section: "codegraph",
    });
    assert.deepEqual(parseEvolveSubPath("wiki"), {
      projectKey: null,
      section: "wiki",
    });
    assert.equal(
      formatEvolveSubPath("acme-app-1234567890ab", "rules"),
      "acme-app-1234567890ab/rules",
    );
  });

  it("coalesces burst realtime signals with leading + trailing read policy", () => {
    const first = coalesceDecision({
      now: 1000,
      lastRunAt: 0,
      windowMs: REALTIME_COALESCE_MS,
      trailingScheduled: false,
    });
    assert.deepEqual(first, { kind: "run-now" });

    const burst = coalesceDecision({
      now: 1050,
      lastRunAt: 1000,
      windowMs: REALTIME_COALESCE_MS,
      trailingScheduled: false,
    });
    assert.deepEqual(burst, { kind: "schedule", delayMs: REALTIME_COALESCE_MS - 50 });

    const extra = coalesceDecision({
      now: 1080,
      lastRunAt: 1000,
      windowMs: REALTIME_COALESCE_MS,
      trailingScheduled: true,
    });
    assert.deepEqual(extra, { kind: "swallow" });
  });
});
