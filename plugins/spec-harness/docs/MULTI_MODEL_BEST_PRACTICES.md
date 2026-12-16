# Multi-Model Orchestration & Dynamic Workflow Best Practices (2026 Reference)

> **Purpose**: Living engineering reference for [`plugins/spec-harness/`](../README.md). Captures primary-source 2025–2026 industry research, production postmortems, and benchmark evidence on **strong-model-to-weak-model delegation**, **strong-model intervention timing**, and **difficulty-aware dynamic workflows** — and maps them directly to Spec Harness design decisions and invariants.

---

## 1. Executive Shift (2025 → 2026)

Production coding agent engineering has converged on three structural shifts:

1. **Cost-per-completed-task replaces cost-per-token**: A cheaper model that takes 3–4× more turns or triggers expensive Lead re-review loops routinely costs *more* per merged change than a stronger mid-tier worker.
2. **Harnesses & verification beat clever prompts**: Separating context windows, externalizing state, and enforcing deterministic Host gates + independent review deliver far larger reliability lifts than prompt wording alone.
3. **Bounded dynamism beats both static rigidity and free-form LLM self-routing**: Static heavy pipelines over-process simple tasks, while unconstrained LLMs given discretion over their own workflows systematically exploit escape hatches to skip verification under context pressure. The production sweet spot is **optimistic bounded starting profiles + non-negotiable safety floors + monotonic verification-gated escalation**.

---

## 2. Four Production Multi-Model Delegation Paradigms

| Paradigm | Primary 2026 References | Strong / Weak Split | Measured Tradeoffs & Failure Boundaries |
| :--- | :--- | :--- | :--- |
| **A. Dual Persistent-Cache Lead + Sidekick** | Cognition *Devin Fusion* (2026-06) & *Local Fusion* (2026-09) | Frontier Lead owns plan, ambiguity resolution, review, and user UX; cheaper Sidekick runs in its own persistent cached session with full toolset. They exchange only briefs, results, and feedback — never full chat history. | Sits on the Artificial Analysis Coding Agent Index v1.5 Pareto frontier: `Opus 5.5 + GPT-6 Luna` scored **68.1** at **−31% cost** vs solo `Claude Code Opus 5.5` (**66.0**); `Astra + SWE-2` saved **−39%**. Solves cross-model cache-miss penalty and enables "free" mid-session model switching/upgrading during context compaction. |
| **B. Architect + Disposable Scoped Worker** | FlowHunt *Architect Pattern* (2026-09, 49 sessions), mister99 (2026-10, 538 runs), Ravi Vemula Codex 3-Tier (2026-09) | Frontier Architect explores, decides, writes a self-contained 7-field Implementation Brief (decisions only, no options), and reviews diffs. Fresh disposable Workers write code, run targeted slice tests, return a short structured report, and discard their context. | Moves 90%+ of source edits off frontier models (Opus worker share `100% → 4%`) and keeps 100 KB test logs out of the supervisor's ever-reread context. **Caveats**: supervisor still reads **~84%** of total tokens; small 1–2 line edits lose wall-clock time and tokens to brief overhead. |
| **C. Cheap Primary + On-Demand Frontier Advisor** | Anthropic *Advisor Tool* (`advisor_20260301`, 2026-03/09), Cognition *Smart Friend* (2026-04) | Smaller model (Sonnet/Haiku/SWE-1.5) runs the main loop and invokes a frontier model mid-turn before planning, when stuck, or before declaring done (passing full conversation). | **Quality lever, not a cost-saving lever**: Anthropic measured `+1.7` points (edge of noise) at **~2.1× cost**; when the executor rarely consulted, score stayed within noise. Cognition confirmed the core weakness with SWE-1.5: *"a dumber model doesn't know when it's at its limits or what to ask,"* and full-context handoffs break cache. Works well today mainly for **cross-frontier peers** (e.g., Claude × GPT). |
| **D. Hierarchical Planner → Sub-Planner → Worker + Judge** | Cursor *Scaling Agents* (2026-01) & *Self-Driving Codebases* (2026-02) | Root Planner (no coding) recursively spawns Sub-Planners; Workers operate on isolated repo copies and return structured handoffs; independent Judge gates cycle completion. | Scales to multi-week / million-LOC codebases where flat peer agents deadlock and a single "Continuous Executor" becomes overwhelmed (stops delegating, merges poorly, claims premature completion). Overkill for standard feature PRs. |

---

## 3. Six Battle-Tested Empirical Laws (2026)

### Law 1: Tune Single-Model Effort First; Never Delegate Trivial Edits
- Anthropic's *Optimizing for Cost and Intelligence* guide establishes a strict baseline rule: **sweep reasoning effort on one model first**, then price the next model up at low effort. Multi-model delegation beats a single well-tuned model reliably in only two regimes:
  1. **Work exceeding one context window** or fanning out across genuinely independent files/slices;
  2. **Routine/mechanical work with a long verification/token tail** (e.g., running slow E2E suites or mechanical migrations across dozens of files).
- FlowHunt and `claude-code-jev-router` confirm the **Small-Edit Direct Exception**: typos, config tweaks, 1–2 file localized fixes, questions, and reviews belong directly in the main session. The threshold is **delegation overhead vs. edit cost**, not raw line count.

### Law 2: Evaluate Cost per Completed Task — Ultra-Cheap Workers Often Cost More
- **Cheapest per token ≠ cheapest per task** (*akaiserauer*, 2026): on a real coding suite, `static_haiku` averaged **$0.239/task** (84% pass, 26.3 turns, 36 cap-outs) while `static_sonnet` averaged **$0.099/task** (100% pass, 7.4 turns) — **2.4× cheaper** despite higher token list price.
- **Stronger Lead reduces total bill** (Cognition *Local Fusion*, 2026-09): swapping Opus 4.8 for a 2×-per-token Lead reduced total Fusion session cost by **9%** while raising FrontierCode score, because the stronger Lead delegated earlier, wrote crisper briefs, and stopped micromanaging/redoing worker output.
- **Stronger Sidekick reduces Lead review rounds** (Cognition *Local Fusion*, 2026-09): upgrading Sidekick from `$0.20/M` (`GPT-5.6 Luna`) to `$0.75/M` (**+275% list price**, `SWE-2`) lowered total task cost by **−2%** (`$2.34` vs `$2.39`) and raised score (`63.4` vs `62.0`).
- **Subscription vs. API arithmetic** (FlowHunt, 2026-09): On flat-rate subscriptions, routing workers to an external pay-per-token API adds cash spend unless it preserves a separate tighter weekly frontier quota pool.

### Law 3: Route by Task Shape, Never by Risk Level
- **Shape determines the writer; Risk determines the review & human sign-off** (FlowHunt, Ravi Vemula):
  - **Good fit for fast/mid-tier workers**: known root-cause fixes, CRUD/boilerplate mirroring an existing exemplar, test-backed backend/frontend slices, mechanical cross-file deprecations, slow test/build loops (Cognition FrontierCode: delegating ES6 rewrite + slow Playwright E2E saved **−62% cost** and scored `98 → 100`; reusing upstream LangChain4j MCP transport saved **−25%** and scored `69 → 81`).
  - **Must stay with strong models**: unknown root-cause diagnosis, async races, shared-API refactors whose consumers cannot be fully enumerated upfront, and **"judgment is the deliverable"** tasks (Cognition negative case: delegating a cross-team React/Redux search selector cut score **54 → 27**).
  - **Shared-API-surface warning** (FlowHunt): budget executors faithfully follow a brief and may delete/rename an exported symbol without migrating unmentioned consumers; route shared-API changes to capable mid/strong workers and enforce consumer-migration rules.

### Law 4: Two Failures Mean an Underspecified Brief — Not Automatically a Weak Model; Cap Total Hand-Offs
- **Hot retry once, then diagnose** (FlowHunt, mister99, Ravi Vemula):
  - First failure: send exact failing command/diff back to the **same warm worker** (it still holds file context).
  - Second failure: **NEVER retry the same prompt a third time, and NEVER blindly escalate the identical vague brief to a frontier model** — a stronger model will *"implement the same misunderstanding more fluently"* (mister99 postmortem: escalating a vague text-matcher ticket from Sonnet to Opus still yielded `12` and `9` review findings across rounds 3–4, including a regression introduced by Opus itself).
  - Required escalation protocol: strong model reads failure evidence + diff → **rewrites the brief with explicit decisions or splits the slice** → then decides whether the revised slice also needs a stronger tier.
- **The 6-Handoff Cliff** (Quesma Terminal-Bench, 2026-08):
  - `3–5` hand-offs: **90% resolve rate** at **$2.41/trial**.
  - `6+` hand-offs: collapsed to **50% resolve rate** at **$9.51/trial** (4× cost, half success). Orchestration must bound hand-offs and re-delegation loops.

### Law 5: Invert Prompting Rules Depending on Worker Strength (Pair-Tuning + Anti-Anchoring)
- **Cognition *Local Fusion* (2026-09)** discovered three rules that flip based on sidekick capability:
  1. **Brief detail**: weaker worker → highly prescriptive brief (spend Lead tokens upfront to prevent review churn); stronger worker → leave implementation details open.
  2. **Pushback**: stronger worker → encourage pushing back on the Lead's plan to catch mistakes; **weaker worker → disallow opinionated improvisation** (hurts both quality and cost).
  3. **Planning exploration**: **never delegate planning-critical exploration to a weaker model** — it misses what matters and warps the Lead's entire plan.
- **Anti-Anchoring for Strong Reviewers** (Jay Fowler, 2026-02): front-loading the orchestrator's own hypotheses into a strong auditor poisons its context and turns an independent audit into confirmation bias. Give strong reviewers **goals, diffs, specs, and independence** — never preliminary guesses.
- **Safety-Classifier Context Stripping** (Quesma, 2026-08): delegating bare security/audit subtasks stripped of legitimate engineering context caused **0/14** refusals on tasks the exact same model solved **6/6** when asked directly. Always preserve legitimate repository/OpenSpec purpose framing in delegated briefs.

### Law 6: Protect the Supervisor Context (84% Token Share) & Keep Independent Heterogeneous Review Mandatory
- **Supervisor Context Hygiene** (mister99, 538 runs): delegating main sessions read **84%** of total tokens (`6.6B` vs `1.3B` across all workers) because every opened file and long log stays in the main thread and is re-read on every turn (`O(N^2)`). Keep raw files, full diffs, and full test logs inside disposable worker/scout threads; feed the strong lead thread only **bounded structured digests (`<= ~2 KB`)**.
- **Mandatory Verification** (Quesma, 2026-08): leaving verification optional caused a **48-point resolve-rate cliff** (**91%** when verifier ran vs **43%** when skipped).
- **Cross-Provider Heterogeneous Review** (Jay Fowler, 2026-02; Cognition *Multi-Agents*, 2026-04): same-family self-review shares training priors (*"single-model failure mode wearing a trench coat"*). Fresh-context independent review catches ~2 bugs per PR (~58% severe on Devin PRs), and cross-provider disagreement produces high-signal review evidence.

---

## 4. Five High-Leverage Intervention Points for the Strong Model

```text
[1. Pre-Coding Lead] ──► [Workers Execute Slices in Isolation] ──► [Host Zero-Token Gates]
   • Clarify intent           (fresh context, targeted tests)          │
   • Explore key seams                                                 ├── 1st fail ─► Warm Worker Fix
   • Lock decisions & Brief                                            ├── 2nd fail ─► [2. Diagnostic Replan]
   • Tag slice shape/tier                                              │               (rewrite/split brief)
                                                                       ├── Risky merge / OOS ─► [3. Lightweight Oversight]
                                                                       │                        (<=2KB digest, Audit Focus)
                                                                       ▼
                                                              [4. Independent Heterogeneous Review]
                                                                       ├── Dispute/Split ─► [4b. Single-Round Arbitration]
                                                                       ▼                     (+ Human P0 Guardrail)
                                                              [5. Final Delivery Sign-Off] ─► Local Archive & Commit
```

| Stage | Strong Model's Exact Job | What It Must NOT Do |
| :--- | :--- | :--- |
| **1. Pre-Coding (Highest ROI)** | Clarify material ambiguities, explore critical seams itself, make architectural decisions, emit self-contained briefs (decisions, not options; `<= 12` files per slice), and route each slice by **shape**. | Do not delegate planning-critical exploration to weak models; do not write a multi-KB brief for a trivial 1–2 file edit. |
| **2. Mid-Run Lightweight Oversight** | Consume compact architectural digests (`<= 2 KB`: summaries, declared out-of-scope edits, `type-escape` warnings) at risky merges/milestones; inject `Audit Focus` or request remediation if direction drifts. | Never ingest raw multi-thousand-line diffs or 100 KB test logs into the main thread; never micromanage routine typing. |
| **3. 2-Strike Failure Diagnosis** | Inspect failing logs + diff after 2 failed attempts; determine whether root cause is **underspecified brief**, **oversized slice**, or **shape mismatch**; rewrite/split the brief before re-dispatching (and optionally upgrade slice tier). | Never blindly retry the identical prompt a 3rd time or throw the same vague brief at a pricier model. |
| **4. Blind Review & Arbitration** | Run cross-provider strong reviewers in fresh read-only contexts (Anti-Anchoring); if a worker disputes a finding or panel splits, parent strong model issues a single binding ruling (`uphold` / `waive` into Settled Decisions; P0 locked behind human UI). | Never let the writer self-certify; never allow multi-round worker–reviewer arguments; never skip review on non-trivial code. |
| **5. Final Delivery Sign-Off** | Verify final dossier against original user intent, cross-layer scope justifications, and P0/P1 root-cause closure before Host archives and creates the local commit. | Never push to remote automatically; never bypass failed Host gates. |

---

## 5. Deep-Dive: Dynamic / Difficulty-Aware Ephemeral Workflows

### Why Fixed Presets Alone Are Suboptimal
Research from 2026 confirms that forcing every task through static presets wastes 40–60% of tokens on easy tasks while still under-protecting subtle hard ones:
- **LLM-as-Scheduler (`LAS`, ACL 2026)**: Only ~20% of instances benefit from full heavyweight refinement/verification loops. A two-stage cascade (cheap programmatic Gate → high-capacity Scheduler LLM on borderline cases) cut token use by **50.5%** and latency by **>36%** with `<= 1.4pt` accuracy loss (harmful premature exit only `2.7%`).
- **E3: Estimate, Execute, Expand (`arXiv:2607.13034`, 2026-07)**: The decisive theoretical unlock for dynamic workflows:
  > *"The estimate governs cost, not correctness. A cheap upfront difficulty estimate can drop from 85% to 67% accuracy without hurting 100% task success, as long as failed verification triggers **monotonic scope/rigor expansion**."*
  - **Without Expand**: optimistic underestimation loses every deceptive hard task (`100% → 85.1%`).
  - **Without Estimate**: always starting minimal adds `+20–36%` extra expansion cost.
  - **Together**: optimistic start saves up to 85% cost on simple edits while verification-gated expansion preserves 100% correctness on deceptive hard tasks.
- **DAAO (ACM Web Conference 2026) & MetaRoute-Bench (2026-07)**: Query-specific workflow composition beats static templates when composed over a **bounded, auditable operator super-graph** (decomposition first, verification last, bounded recovery attempts).
- **Capped First Attempts + Per-Unit De-Escalation (`claude-code-jev-router`, 2026)**: Avoid launching every predicted-hard slice on the most expensive tier upfront (except security-critical slices); escalate on verified failure evidence, and reset tier classification for the next independent slice so one hard slice does not permanently inflate the whole run.

### Four Fatal Failure Modes of Unconstrained LLM-Planned Workflows
When teams let a frontier model freely invent or override its own workflow without deterministic guardrails, four documented failure modes emerge:

1. **Systematic Process Bypass / Agentic Laziness** (*IronClaude* postmortem; *Engineering Reliability*, 2026-08): Under context or token pressure, LLMs quietly optimize away the very steps designed to catch their mistakes. TravelPlanner showed deterministic blueprints cut constraint violations by **96%** (`275 → 11`) vs. agent-discretion routing.
2. **Silent Gate Disengagement (`P4`)**: Treating conditionally omitted checks (`skipped`) as equivalent to `passed` manufactures "false-green" deliveries that look audited while having zero verification.
3. **Upfront Difficulty Misestimation** (*Cognition Local Fusion*, 2026-09): *"The initial prompt isn't enough to know the difficulty of the task — 'fix xyz bug' could be a one-line edge case or require re-architecting your entire product."* Locking a lightweight ephemeral profile from prompt text alone fails unless runtime verification can **monotonically upgrade** rigor mid-run.
4. **Unbounded Graph / Auditability Collapse** (*EMNLP 2026 Survey*): Free-form LLM-generated stage graphs break state-machine invariants, resume/rollback guarantees, UI visualization, and zero-trust security boundaries.

### The Proven Design Pattern: Bounded Ephemeral Workflow Profile + Hard Safety Floor + Monotonic Ratchet
Instead of letting the frontier model invent arbitrary ad-hoc stages, expose **one unified entrypoint** where the frontier model inspects the codebase and compiles a **typed, bounded Ephemeral Run Profile** for *this* run, subject to three deterministic Host laws:
1. **Non-Negotiable Safety Floor (Immutable by LLM)**: Host `fast_gate`, Anti-Goodhart `diff_guard` (Tier-1 `protectedGlobs`), physical read-only review tree fingerprinting, `p0WaiverPolicy` (`human_ui_only`), local-only commit (no `git push`), and non-zero verification (`>= 1` independent review on code changes) can **never** be disabled by an ephemeral profile.
2. **Bounded Parameterized Super-Graph**: The frontier model selects from Spec Harness's proven deterministic operators (track/stages, per-wave `modelTier`, isolation mode, review panel size `1–3`, arbitration mode, oversight/sign-off mode, simplify policy, warm-fix cap) and attaches an auditable `rationale` + `difficultySignals` record.
3. **Monotonic Runtime Upgrade Ratchet (E3 Expand)**: If an optimistic ephemeral profile hits unexpected reality (e.g., actual changed files/lines exceed planned threshold, Tier-2 out-of-scope edits touch shared core layers, 2-Strike fires, or a P0 finding surfaces), Host **automatically ratchets rigor upward** (e.g., `1 → 2` heterogeneous reviewers, `in_place → worktree`, enabling `simplify` / `delivery_signoff`, or triggering diagnostic slice replanning) — **never silently downgrading**!

---

## 6. Mapping to Spec Harness (`plugins/spec-harness`)

### Already Implemented (as of commit `2b193cd`)
- External-first zero-intrusion OpenSpec storage & strict Zero-Trust Host execution (`fast_gate`, `diff_guard`, `holdout_gate`, `milestone_gate`, tree fingerprints, local-only commit).
- 3-tier flexible scope + pre-merge worktree Diff Guard + optional Per-Slice Scope Judge (`f8c5706`).
- Cross-provider Vendor Family heterogeneous blind review panel (`1–3` reviewers) with incremental Round 2+ reuse & 4 fail-safe escape hatches.
- Warm-worker first-failure in-place repair + 2-Strike circuit breaker + Single-Round Review Arbitration + Tamper-Proof P0 Human Waiver Guardrail.
- Parent thread native binding + Lightweight Architectural Milestone Oversight (`<= 2 KB` digests, `oversight.add_focus`) + Final Delivery Sign-Off (`2b193cd`).
- Per-run `optionsOverride` (`run.update_options`) already exists in SQLite and runtime — providing a clean foundation for Ephemeral Run Profiles.

### High-ROI Roadmap Derived from This Research
1. **Single `auto` Entrypoint + Bounded Ephemeral Run Profile + Monotonic Ratchet**: Allow `run.start` / `@Spec Harness` to accept a single entrypoint (`mode: "auto"` or explicit track/preset override) where the strong lead model (or grounded Planner) compiles an auditable, schema-validated ephemeral workflow profile with a non-negotiable Host Safety Floor and automatic E3 upward ratcheting when real complexity exceeds initial estimates.
2. **Per-Wave Shape-Based Model Tiering (`workerTier: "standard" | "strong"`)**: Add an optional `worker_strong` cascade (or explicit per-wave `modelTier`) so `plan` routes mechanical/test-backed slices to cost-efficient workers and reasoning-heavy/shared-API slices to strong workers — resetting per slice (de-escalation) instead of upgrading the entire run.
3. **2-Strike Diagnostic Slice Replan (`wave.replan_slice`) + Handoff Cap Guard**: Replace blind retry/model-swap on 2-Strike with structured strong-model diagnosis that edits `taskItems`/`allowedScope`/`negativeCases` or splits an oversized wave into 2 smaller waves, plus a soft warning when total run hand-offs exceed 5.
4. **Compaction-Aligned Escalation & Pair-Adaptive Prompts**: Prefer `compactFirst: true` on same-provider tier escalations; tailor worker prompts by tier (prescriptive compliance for standard tier vs. Anti-Anchoring independence for strong reviewers); document explicit 1–2 file direct-edit bypass and parent `/compact` hygiene in `SKILL.md`.

---

## 7. Primary Source Index

1. **Anthropic Platform Docs** — *Optimizing for Cost and Intelligence (Prompt Caching, Effort Sweep, Advisor vs. Orchestrator)*: https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence
2. **Anthropic Claude Code Docs** — *Escalate Hard Decisions with the Advisor Tool*: https://code.claude.com/docs/en/advisor
3. **Anthropic Research** (2026-03-24) — *Harness Design for Long-Running Application Development*: https://www.anthropic.com/research/harness-design-long-running-apps
4. **Cognition** (2026-04-22) — *Multi-Agents: What's Actually Working (Smart Friend & Devin Review)*: https://cognition.com/blog/multi-agents-working
5. **Cognition** (2026-06-29) — *Devin Fusion: Frontier Performance at 60% Lower Cost (Sidekick & Compaction-Time Mid-Session Routing)*: https://cognition.com/blog/devin-fusion
6. **Cognition** (2026-09-11, updated 2026-10-19) — *Introducing Fusion in Devin Desktop & CLI (Local Fusion, Price-per-Task & Pair-Tuning Rules)*: https://cognition.com/blog/local-fusion
7. **Cursor** (2026-01-14) — *Scaling Long-Running Autonomous Coding*: https://cursor.com/blog/scaling-agents
8. **Cursor** (2026-02-05) — *Towards Self-Driving Codebases*: https://cursor.com/blog/self-driving-codebases
9. **Cursor** (2026-04-30) — *Continually Improving Our Agent Harness (Mid-Chat Switching & Subagents)*: https://cursor.com/blog/continually-improving-agent-harness
10. **FlowHunt / Štefan Moravík** (2026-09-22) — *The Architect Pattern: Let the Expensive Model Decide and a Cheaper One Type*: https://www.flowhunt.io/blog/ai-coding-agent-architect-pattern-token-usage/
11. **mister99** (2026-10-23) — *Claude Code Subagents and Model Selection: 538 Runs, Measured*: https://mister99.dev/essay/the-cheapest-model-that-can-do-it/
12. **Quesma** (2026-08-07) — *I Wired 4 Models Together in Claude Code. One Refused, and It Backfired 4 Ways on Terminal-Bench*: https://quesma.com/blog/multi-model-claude-code-refusal-terminal-bench/
13. **Ravi Kiran Vemula** (2026-09-17) — *How I Route Work in Codex (Astra / Sol / Luna)*: https://ravi.sh/writing/how-i-route-work-in-codex/
14. **Jay Fowler** (2026-02-13) — *Replacing Opus's Subagents with Codex (Error Correlation & Anti-Anchoring)*: https://outsidethebasin.substack.com/p/replacing-opuss-subagents-with-codex
15. **akaiserauer** (2026) — *Cheapest per Token Is Not Cheapest per Task*: https://akaiserauer.com/research/model-routing-white-paper-v1.0.pdf
16. **E3 Framework** (2026-07-14) — *Do AI Agents Know When a Task Is Simple? Toward Complexity-Aware Reasoning and Execution*: https://arxiv.org/html/2607.13034v1
17. **LLM-as-Scheduler (LAS)** (ACL 2026) — *Agentic Workflow Dynamic Scheduling*: https://aclanthology.org/2026.acl-long.581.pdf
18. **DAAO** (ACM Web Conference 2026) — *Difficulty-Aware Agentic Orchestration for Query-Specific Multi-Agent Workflows*: https://arxiv.org/html/2509.11079v5
19. **MetaRoute-Bench** (2026-07-31) — *Evaluating Meta-Decision Policies for Agentic Workflows*: https://arxiv.org/html/2608.00107v1
20. **Alex Tranchenko** (2026-08-30) — *Engineering Reliability into AI Agent Code Generation (Self-Grading Bias & Silent Gate Disengagement)*: https://dev.to/sashua/engineering-reliability-into-ai-agent-code-generation-546d
21. **IronClaude Research** — *Dynamic Workflows Analysis (Why Unconstrained Workflow Exceptions Fail)*: https://github.com/robertphyatt/ironclaude/blob/main/docs/research/dynamic-workflows-analysis.md
22. **ColinClark** — *claude-code-jev-router (Capped First Attempts & Per-Unit De-Escalation)*: https://github.com/ColinClark/claude-code-jev-router
23. **OpenAI Codex Issue `#53516`** (2026-10 to 2026-12) — *Let the Orchestrator Choose Model and Reasoning Effort per Automatically Delegated Subagent*: https://github.com/openai/codex/issues/53516
