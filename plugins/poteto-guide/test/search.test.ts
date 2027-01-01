import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  filterGuideCatalog,
  groupSkillsByCategory,
  popNavigationHistory,
  pushNavigationHistory,
} from "../lib/search.ts";

describe("poteto-guide search and history helpers", () => {
  it("returns all skills, playbooks, and principles when query is empty and category is all", () => {
    const result = filterGuideCatalog({ query: "", category: "all" });
    assert.equal(result.skills.length, 34);
    assert.equal(result.playbooks.length, 22);
    assert.equal(result.principles.length, 22);
  });

  it("filters favorites cleanly and hides appendix when query is empty", () => {
    const favs = new Set(["how", "interrogate"]);
    const allFavs = filterGuideCatalog({
      query: "",
      category: "favorites",
      favoriteIds: favs,
    });
    assert.deepEqual(
      allFavs.skills.map((s) => s.id),
      ["how", "interrogate"],
    );
    assert.equal(allFavs.playbooks.length, 0);
    assert.equal(allFavs.principles.length, 0);

    const searchedFavs = filterGuideCatalog({
      query: "盲审",
      category: "favorites",
      favoriteIds: favs,
    });
    assert.deepEqual(
      searchedFavs.skills.map((s) => s.id),
      ["interrogate"],
    );
  });

  it("filters by category when query is empty and hides appendix", () => {
    const result = filterGuideCatalog({ query: "", category: "verify" });
    assert.equal(result.skills.length, 6);
    assert.ok(result.skills.every((s) => s.category === "verify"));
    assert.equal(result.playbooks.length, 0);
    assert.equal(result.principles.length, 0);
  });

  it("matches Chinese scenario keywords and English IDs across sections", () => {
    const blast = filterGuideCatalog({ query: "爆炸半径", category: "all" });
    assert.ok(blast.skills.some((s) => s.id === "blast-radius"));

    const babysit = filterGuideCatalog({ query: "babysit", category: "all" });
    assert.ok(babysit.playbooks.some((p) => p.id === "babysit"));

    const idempotent = filterGuideCatalog({ query: "幂等", category: "all" });
    assert.ok(idempotent.principles.some((p) => p.id === "principle-make-operations-idempotent"));
  });

  it("groups filtered skills by category preserving order", () => {
    const grouped = groupSkillsByCategory(
      filterGuideCatalog({ query: "", category: "understand" }).skills,
    );
    assert.equal(grouped.size, 1);
    assert.equal(grouped.get("understand")?.length, 6);
  });

  it("manages bounded relation navigation history", () => {
    let history: string[] = [];
    history = pushNavigationHistory(history, "how", "why");
    history = pushNavigationHistory(history, "why", "teach");
    history = pushNavigationHistory(history, "teach", "teach");
    assert.deepEqual(history, ["how", "why"]);

    const first = popNavigationHistory(history);
    assert.equal(first.target, "why");
    assert.deepEqual(first.rest, ["how"]);

    for (let i = 0; i < 20; i += 1) {
      history = pushNavigationHistory(history, `s${i}`, `s${i + 1}`);
    }
    assert.equal(history.length, 12);
  });
});
