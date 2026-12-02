import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  cleanSandboxCodegraph,
  getSandboxCodegraphStatus,
  indexSandboxCodegraph,
  neighborsSandboxCodegraph,
  searchSandboxCodegraph,
} from "../host/codegraph-sandbox.ts";
import { resolveWorkspaceFacts } from "../host/workspace-facts.ts";
import { computeProjectIdentity } from "../lib/domain/project-identity.ts";

describe("zero-intrusion codegraph sandbox & worktree recognition", () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "bb-evolve-cg-test-"));

  after(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("recognizes main repo and linked worktree identically and indexes via external sandbox with 0 repo writes", async () => {
    const repoDir = path.join(tempRoot, "acme-app");
    const wtDir = path.join(tempRoot, "acme-app-feat");
    const hostDataDir = path.join(tempRoot, "host-data");
    mkdirSync(path.join(repoDir, "src"), { recursive: true });
    mkdirSync(hostDataDir, { recursive: true });

    writeFileSync(
      path.join(repoDir, "src", "billing.ts"),
      [
        "export function computeInvoiceTotal(subtotal: number, taxRate: number): number {",
        "  return subtotal + subtotal * taxRate;",
        "}",
        "export function formatBillingLine(subtotal: number): string {",
        "  const total = computeInvoiceTotal(subtotal, 0.1);",
        "  return 'total=' + String(total);",
        "}",
      ].join("\n"),
      "utf8",
    );

    execFileSync("git", ["init", "-q"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: repoDir });
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["commit", "-q", "-m", "initial commit"], { cwd: repoDir });
    execFileSync("git", ["worktree", "add", "-q", "-b", "feat/invoice", wtDir], {
      cwd: repoDir,
    });

    const excludeBefore = readFileSync(path.join(repoDir, ".git", "info", "exclude"), "utf8");

    const facts = await resolveWorkspaceFacts([repoDir, wtDir]);
    const mainId = computeProjectIdentity({
      bbProjectName: "acme-app",
      environmentPath: repoDir,
      hostFact: facts[0],
    });
    const wtId = computeProjectIdentity({
      bbProjectName: "acme-app",
      environmentPath: wtDir,
      hostFact: facts[1],
    });

    assert.equal(mainId.projectKey, wtId.projectKey);
    assert.notEqual(mainId.worktreeKey, wtId.worktreeKey);
    assert.equal(wtId.worktreeBranch, "feat/invoice");

    // Add a new function only in the worktree!
    writeFileSync(
      path.join(wtDir, "src", "discount.ts"),
      [
        "import { computeInvoiceTotal } from './billing.ts';",
        "export function applyMemberDiscount(subtotal: number): number {",
        "  return computeInvoiceTotal(subtotal * 0.85, 0.1);",
        "}",
      ].join("\n"),
      "utf8",
    );

    const idxRes = await indexSandboxCodegraph({
      hostDataDir,
      projectKey: wtId.projectKey,
      worktreeKey: wtId.worktreeKey,
      worktreePath: wtDir,
      mode: "rebuild",
    });

    assert.equal(idxRes.ok, true, idxRes.error ?? undefined);
    assert.equal(idxRes.filesSynced >= 2, true);
    assert.equal(idxRes.nodeCount >= 3, true);

    const status = await getSandboxCodegraphStatus({
      hostDataDir,
      projectKey: wtId.projectKey,
      worktreeKey: wtId.worktreeKey,
    });
    assert.equal(status.status, "ready");
    assert.equal(status.codegraphAvailable, true);

    const hits = await searchSandboxCodegraph({
      hostDataDir,
      projectKey: wtId.projectKey,
      worktreeKey: wtId.worktreeKey,
      query: "applyMemberDiscount",
      limit: 5,
    });
    assert.equal(hits.length >= 1, true);
    assert.equal(hits[0]?.name, "applyMemberDiscount");
    assert.equal(hits[0]?.filePath, "src/discount.ts");

    const callers = await neighborsSandboxCodegraph({
      hostDataDir,
      projectKey: wtId.projectKey,
      worktreeKey: wtId.worktreeKey,
      symbolId: hits[0]?.id ?? "",
      direction: "callees",
      depth: 1,
    });
    assert.equal(callers.symbol.name, "applyMemberDiscount");

    // Test incremental sync after adding one more file to worktree
    writeFileSync(
      path.join(wtDir, "src", "tax.ts"),
      "export function calcTaxRate(region: string): number { return region === 'eu' ? 0.2 : 0.1; }\n",
      "utf8",
    );
    const syncRes = await indexSandboxCodegraph({
      hostDataDir,
      projectKey: wtId.projectKey,
      worktreeKey: wtId.worktreeKey,
      worktreePath: wtDir,
      mode: "sync",
    });
    assert.equal(syncRes.ok, true, syncRes.error ?? undefined);
    const taxHits = await searchSandboxCodegraph({
      hostDataDir,
      projectKey: wtId.projectKey,
      worktreeKey: wtId.worktreeKey,
      query: "calcTaxRate",
      limit: 5,
    });
    assert.equal(taxHits[0]?.name, "calcTaxRate");

    // Verify ZERO intrusion on BOTH main repo and linked worktree!
    assert.equal(existsSync(path.join(repoDir, ".codegraph")), false);
    assert.equal(existsSync(path.join(repoDir, ".evolve")), false);
    assert.equal(existsSync(path.join(wtDir, ".codegraph")), false);
    assert.equal(existsSync(path.join(wtDir, ".evolve")), false);
    assert.equal(
      readFileSync(path.join(repoDir, ".git", "info", "exclude"), "utf8"),
      excludeBefore,
    );
    const mainGitStatus = execFileSync("git", ["status", "--porcelain", "--ignored"], {
      cwd: repoDir,
      encoding: "utf8",
    });
    assert.equal(mainGitStatus.trim(), "");

    // Clean sandbox cleanly
    const removed = cleanSandboxCodegraph({
      hostDataDir,
      projectKey: wtId.projectKey,
      worktreeKey: wtId.worktreeKey,
    });
    assert.equal(removed, 1);
  });
});
