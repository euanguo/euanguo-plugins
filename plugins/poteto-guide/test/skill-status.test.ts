import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  parseSkillFrontmatter,
  scanPotetoInstallStatus,
} from "../server/skill-status.ts";

function writeSkill(root: string, name: string, body: string) {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "SKILL.md"), body, "utf8");
}

describe("poteto-guide runtime skill scanner", () => {
  it("parses frontmatter description and disable-model-invocation", () => {
    const parsed = parseSkillFrontmatter(
      [
        "---",
        "name: setup-pstack",
        'description: "Configure models per role."',
        "disable-model-invocation: false",
        "---",
        "# Body",
      ].join("\n"),
    );
    assert.equal(parsed.name, "setup-pstack");
    assert.equal(parsed.description, "Configure models per role.");
    assert.equal(parsed.disableModelInvocation, false);
  });

  it("handles missing or unreadable dataDir gracefully", () => {
    const res = scanPotetoInstallStatus({
      dataDir: "/nonexistent/bb-data-dir-for-test",
      knownSkillIds: ["poteto-help"],
      now: () => "2027-01-01T00:00:00.000Z",
    });
    assert.equal(res.status, "unavailable");
    assert.equal(res.snapshotFound, false);
    assert.equal(res.installedSkills.length, 0);
  });

  it("selects the snapshot with the most matching pstack skills and detects AGENTS.md", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "poteto-guide-test-"));
    try {
      const snapOld = path.join(tmp, "runtime", "global-skills", "snap-old", "skills");
      const snapRich = path.join(tmp, "runtime", "global-skills", "snap-rich", "skills");
      const snapOther = path.join(tmp, "runtime", "global-skills", "snap-other", "skills");

      writeSkill(snapOld, "poteto-help", "---\nname: poteto-help\ndescription: Old\ndisable-model-invocation: true\n---");
      writeSkill(snapOther, "unrelated", "---\nname: unrelated\ndescription: Nope\n---");

      writeSkill(snapRich, "poteto-help", "---\nname: poteto-help\ndescription: Rich help\ndisable-model-invocation: true\n---");
      writeSkill(snapRich, "how", "---\nname: how\ndescription: Explains code\ndisable-model-invocation: true\n---");
      writeSkill(snapRich, "principle-prove-it-works", "---\nname: principle-prove-it-works\ndescription: Prove\n---");
      writeSkill(snapRich, "ketchup-video", "---\nname: ketchup-video\ndescription: Video recap\n---");

      const pbDir = path.join(snapRich, "poteto-mode", "playbooks");
      mkdirSync(pbDir, { recursive: true });
      writeFileSync(path.join(pbDir, "babysit.md"), "# Babysit\n", "utf8");
      writeFileSync(path.join(pbDir, "feature.md"), "# Feature\n", "utf8");

      writeFileSync(path.join(tmp, "AGENTS.md"), "<!-- pstack-models:begin -->\n", "utf8");

      const result = scanPotetoInstallStatus({
        dataDir: tmp,
        knownSkillIds: ["poteto-help", "how", "why"],
        knownExtraPstackIds: ["ketchup-video", "make-bot-ui"],
        now: () => "2027-01-01T00:00:00.000Z",
      });

      assert.equal(result.status, "ok");
      assert.equal(result.snapshotFound, true);
      assert.equal(result.pstackModelsState, "configured");
      assert.deepEqual(
        result.installedSkills.map((s) => s.id),
        ["how", "poteto-help"],
      );
      assert.deepEqual(result.installedPlaybooks, ["babysit", "feature"]);
      assert.deepEqual(result.installedPrinciples, ["principle-prove-it-works"]);
      assert.deepEqual(
        result.extraPstackSkills.map((s) => s.id),
        ["ketchup-video"],
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
