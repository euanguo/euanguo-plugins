import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GUIDE_CATEGORIES,
  PLAYBOOK_GUIDE_ENTRIES,
  PRINCIPLE_GUIDE_ENTRIES,
  SKILL_GUIDE_BY_ID,
  SKILL_GUIDE_ENTRIES,
} from "../lib/catalog.ts";

describe("poteto-guide catalog integrity", () => {
  it("contains 34 unique curated skills across 6 categories", () => {
    assert.equal(GUIDE_CATEGORIES.length, 6);
    assert.equal(SKILL_GUIDE_ENTRIES.length, 34);
    assert.equal(SKILL_GUIDE_BY_ID.size, 34);

    const categoryIds = new Set(GUIDE_CATEGORIES.map((c) => c.id));
    for (const entry of SKILL_GUIDE_ENTRIES) {
      assert.ok(categoryIds.has(entry.category), `${entry.id} has unknown category ${entry.category}`);
      assert.ok(entry.summary.trim().length >= 8, `${entry.id} summary too short`);
      assert.ok(entry.scenario.trim().length >= 6, `${entry.id} scenario too short`);
      assert.ok(entry.likelyActions.length >= 2, `${entry.id} needs >=2 likelyActions`);
      assert.ok(entry.examplePrompt.trim().length >= 4, `${entry.id} missing examplePrompt`);
    }
  });

  it("ensures every relation target resolves to a valid skill entry", () => {
    for (const entry of SKILL_GUIDE_ENTRIES) {
      for (const rel of entry.relations) {
        assert.ok(
          SKILL_GUIDE_BY_ID.has(rel.targetId),
          `${entry.id} references unknown targetId "${rel.targetId}"`,
        );
        assert.notEqual(rel.targetId, entry.id, `${entry.id} must not self-reference`);
        assert.ok(rel.note.trim().length > 0, `${entry.id} -> ${rel.targetId} missing note`);
      }
    }
  });

  it("covers 22 playbooks and 22 principles without duplicate IDs", () => {
    assert.equal(PLAYBOOK_GUIDE_ENTRIES.length, 22);
    assert.equal(new Set(PLAYBOOK_GUIDE_ENTRIES.map((p) => p.id)).size, 22);
    assert.equal(PRINCIPLE_GUIDE_ENTRIES.length, 22);
    assert.equal(new Set(PRINCIPLE_GUIDE_ENTRIES.map((p) => p.id)).size, 22);
  });
});
