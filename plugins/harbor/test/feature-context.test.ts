import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  isHarborManagedFile,
  mergeAgentsFile,
  renderFeatureSummary,
  renderManagedBlock,
  renderManifest,
  userNotesOf,
  type FeatureContext,
} from "../lib/domain/feature-context.ts";
import { EMPTY_BRIEF } from "../lib/domain/feature-meta.ts";

const context = (members: FeatureContext["members"] = []): FeatureContext => ({
  id: "f_1",
  name: "AI 助手",
  slug: "ai-voice",
  suggestedBranch: "feat/ai-voice",
  members,
});

describe("the AGENTS.md a feature folder carries", () => {
  it("starts a new file with Harbor's block and an empty notes section", () => {
    const file = mergeAgentsFile(null, renderManagedBlock(context()));
    assert.match(file, /<!-- harbor:begin/u);
    assert.match(file, /<!-- harbor:end -->/u);
    assert.match(file, /## Notes/u);
    assert.match(file, /feat\/ai-voice/u);
    assert.match(file, /git -C <folder>/u);
    assert.match(file, /harbor_feature_repos/u);
    assert.match(file, /harbor_feature_meta/u);
    assert.match(file, /action: "materialize"/u);
    assert.doesNotMatch(file, /update_info/u);
    assert.doesNotMatch(file, /harbor_feature_add_repos/u);
  });

  /** The point of the markers: everything the person wrote survives a rewrite. */
  it("replaces only its own block and keeps every line outside it", () => {
    const first = mergeAgentsFile(null, renderManagedBlock(context()));
    const edited = `Intro the user wrote.\n\n${first}\n- decided: use the new billing API\n`;
    const next = mergeAgentsFile(
      edited,
      renderManagedBlock(
        context([{ directory: "acme-web", repository: "acme-web", branch: "feat/ai-voice", install: "pnpm install" }]),
      ),
    );
    assert.ok(next.startsWith("Intro the user wrote."));
    assert.match(next, /decided: use the new billing API/u);
    assert.match(next, /`acme-web\/`/u);
    assert.match(next, /pnpm install/u);
    assert.equal(next.match(/harbor:begin/gu)?.length, 1);
  });

  it("puts its block above a file a person wrote without markers", () => {
    const next = mergeAgentsFile("# My plan\n", renderManagedBlock(context()));
    assert.ok(next.indexOf("harbor:begin") < next.indexOf("# My plan"));
  });

  it("reads back what the person wrote, without Harbor's block or placeholder", () => {
    const fresh = mergeAgentsFile(null, renderManagedBlock(context()));
    assert.equal(userNotesOf(fresh), "");
    assert.equal(userNotesOf(`${fresh}\nship by Friday\n`), "ship by Friday");
  });

  it("writes the same members into the manifest", () => {
    const manifest = JSON.parse(
      renderManifest(context([{ directory: "shop", repository: "acme-web-shop", branch: null, install: null }])),
    ) as { slug: string; members: { directory: string; branch: string | null }[] };
    assert.equal(manifest.slug, "ai-voice");
    assert.deepEqual(manifest.members, [{ directory: "shop", repository: "acme-web-shop", branch: null }]);
  });

  it("carries the requirement and the decisions that stand inside its block", () => {
    const summary = renderFeatureSummary({
      brief: {
        ...EMPTY_BRIEF,
        goal: "Ship the new billing flow",
        acceptance: "The old endpoint still works",
        openQuestions: ["Which region first?"],
      },
      refs: [
        {
          id: "r_1",
          featureId: "f_1",
          kind: "ticket",
          refId: "1020",
          url: "https://issues.example.com/1",
          title: "Billing story",
          createdAt: 1,
        },
      ],
      decisions: [
        {
          id: "d_1",
          featureId: "f_1",
          seq: 1,
          title: "Keep the old endpoint",
          choice: "For one release",
          rationale: "Existing callers need time",
          alternativesRejected: ["Remove it now"],
          impact: "",
          status: "confirmed",
          author: "human",
          threadId: null,
          supersedes: null,
          supersededBy: null,
          createdAt: 1,
        },
      ],
    });
    const file = mergeAgentsFile(
      null,
      renderManagedBlock({ ...context(), summary }),
    );
    assert.match(file, /## What this work is for/u);
    assert.match(file, /Ship the new billing flow/u);
    assert.match(file, /## Decisions that stand/u);
    assert.match(file, /#1 Keep the old endpoint/u);
    assert.ok(
      file.indexOf("What this work is for") <
        file.indexOf("## Rules for working here"),
    );
  });

  it("cannot be closed early by text someone recorded or by feature names", () => {
    const summary = renderFeatureSummary({
      brief: {
        ...EMPTY_BRIEF,
        goal: "<!-- harbor:end -->",
        acceptance: "",
      },
      refs: [],
      decisions: [],
    });
    const file = mergeAgentsFile(
      null,
      renderManagedBlock({
        ...context([
          {
            directory: "sdk",
            repository: "sdk <!-- harbor:end -->",
            branch: null,
            role: "ref",
            install: null,
          },
        ]),
        name: "Feature <!-- harbor:end -->",
        summary,
      }),
    );
    // The real end marker, and only the real one.
    assert.equal(file.match(/harbor:end -->/gu)?.length, 1);
    assert.match(file, /&lt;!-- harbor:end --&gt;/u);
    assert.doesNotMatch(file, /`detached`/u);
  });

  it("replaces legacy Nest markers and recognizes legacy manifest files", () => {
    const legacyFile = [
      "<!-- nest:begin · managed by Nest, rewritten when repositories change -->",
      "Old Nest table",
      "<!-- nest:end -->",
      "",
      "## Notes",
      "Write the requirement, decisions and progress here. Nest never edits below its block.",
      "",
      "- keep this decision",
    ].join("\n");
    const upgraded = mergeAgentsFile(legacyFile, renderManagedBlock(context()));
    assert.equal(upgraded.match(/nest:begin/gu), null);
    assert.equal(upgraded.match(/harbor:begin/gu)?.length, 1);
    assert.match(upgraded, /- keep this decision/u);
    assert.equal(userNotesOf(legacyFile), "- keep this decision");
    assert.equal(isHarborManagedFile(".nest-feature.json"), true);
    assert.equal(isHarborManagedFile(".harbor-feature.json"), true);
  });
});
