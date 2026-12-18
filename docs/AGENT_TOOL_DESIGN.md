# Agent-First Tool & ACI Design Standard

This repository builds plugins and harness extensions that expose **agent tools** and **skills** to coding agents. Traditional REST/RPC APIs optimize for deterministic UI code; agent tools optimize for a **finite, multi-turn LLM context window** and **constrained JSON-schema tool decoding**.

Every plugin or harness addon in `euanguo/euanguo-plugins` that registers agent tools, mention providers, or a plugin `SKILL.md` MUST follow this Agent-Computer Interface (ACI) standard from Day 1.

---

## Core Principle: Separate UI RPC from the Agent-Computer Interface

React UI panels need full graphs, full specs, all environments, and opaque IDs to render dropdowns and canvases. Agents do not.

- **Keep UI RPC contracts rich and complete** for client views.
- **Build a dedicated ACI boundary** for agent tools: strongly typed task-level inputs, compact plain-text / TOON outputs, server-side filtering, and file-handle spilling for large payloads.
- **Never dump raw UI RPC responses directly into an LLM tool result.** Every bloated tool output is resent on every subsequent turn, compounding cost, latency, and context rot.

---

## 1. Tool Granularity: Task-Level Strong-Typed Tools (3–5 Max per Role)

Avoid both extremes:

| Pattern | Why It Fails |
| --- | --- |
| **1:1 Endpoint Sprawl** (20–40 CRUD tools) | Inflates every turn's tool-definition prompt (10k–30k tokens), creates semantic overlap, and increases wrong-tool selection. |
| **Untyped Mega-Dispatcher** (`call(action: string, params: Record<string, unknown>)`) | Breaks provider constrained decoding. The LLM cannot see required fields or enums, so it burns turns guessing parameters or reading source code, and forces a bloated `SKILL.md` to compensate. |
| **Task-Level Focused Tools** *(Required)* | Group operations into **3–5 intent-oriented tools** (e.g., `*_inspect`, `*_launch`, `*_control`) with strict `z.strictObject` schemas, explicit `enum`s, and sensible defaults. Total schema cost stays small (~400–800 tokens) while first-try parameter accuracy approaches 100%. |

### Role-Scoped Exposure & First-Sentence Routing
- **Mount only the tools a thread role actually needs** (for example via `bb.agents.configure`): operator chat threads, active managed worker threads, and read-only/forked threads must receive distinct minimal tool sets.
- **First-sentence rule**: Put the exact routing decision (*"when to pick this tool"*) in the first sentence of every tool `description`. Avoid multi-paragraph prose inside JSON schemas.
- **Explicit property names**: Use self-describing keys (`startFromNodeId`, `diffBaseRef`, `skillQuery`) rather than opaque abbreviations (`nid`, `ref`, `q`).

---

## 2. Wire Format: Strict JSON Schema In, Compact Plain-Text / TOON Out

Inputs and outputs have opposite constraints:

- **Tool Inputs (LLM → Host)**: MUST use strict **JSON Schema** (`z.strictObject` + `enum` + narrow optional types). Model APIs enforce JSON Schema at the decoding layer, guaranteeing syntactic validity.
- **Tool Outputs (Host → LLM)**: SHOULD default to **compact line-oriented plain text + TOON tabular headers**, NOT raw JSON. LLMs read tokens, not `JSON.parse()`. Repeating `"nodeId":`, `"status":`, quotes, braces, and escaped newlines adds **35%–55% pure syntax tax**.

### Recommended Output Conventions
1. **Single-object headers**: `key: value` lines; omit `null`, empty arrays, raw millisecond timestamps, and opaque 64-char hashes in `concise` mode. Put the most actionable state (`status`, `error`, `next`) in the first 3 lines.
2. **Uniform collections (TOON tabular rows)**: Declare columns once in the header, then emit `|`-delimited rows:
   ```text
   runs[2]{runId,status,preset,ver,baseSha,title}:
     run_sample0002 | blocked | dynamic | v1 | 9a8b7c6d | Architecture Review
     run_sample0001 | running | delivery | v1 | 9a8b7c6d | Checkout Refactor
   ```
3. **Flat tag/name lists**: Emit comma-separated values with a total count (`skills_atomic(42, showing 5 matching "review"): ce-code-review, ...`) instead of arrays of wrapper objects.
4. **Exception for machine callbacks**: Keep a tiny (`<= 200 B`) structured confirmation only when a tight worker callback protocol (`*_submit_node`) requires machine-exact fields.

---

## 3. Progressive Depth: `format: "concise" | "detailed"` & Server-Side Slicing

- **Expose a uniform verbosity switch**: `format?: "concise" | "detailed"` (default `"concise"`).
  - `concise` targets **~70–400 tokens**: summary metadata, active/failed items, and a 1-line `next:` hint showing how to drill down.
  - `detailed` returns full data (spilled to disk when oversized; see §4).
- **Filter before context**: Every catalog or list tool MUST support server-side scoping (`sections`, `query`, `status`, sensible `limit` defaults such as `15–20`). Skip unrequested backend/SDK queries completely so slicing saves both latency and tokens.
- **Zero echo on mutations**: Launch/create/update tools MUST NOT echo back the caller's full input graph, spec, or prompt text. Return only the created ID, status, key derived metrics (node count, violations, warnings), and the next step.

---

## 4. Spill-to-File Handles Instead of Blind Truncation

Never slice JSON or structured output mid-string (`text.slice(0, 12_000) + "... [truncated]"`) — that produces corrupt syntax and silently destroys critical tail fields (such as `nodes[]` or `errors`).

When a `detailed` response, log, diff, or artifact exceeds the inline budget (recommended threshold: **4 KB**):

1. Write the full payload atomically to a bounded plugin spill directory (for example `<dataDir>/spills/<safe-name>.json`), pruning old files to keep disk usage capped (e.g., latest 40 files).
2. Return a **3–5 line summary** plus the **exact absolute file path and size**:
   ```text
   artifact: art_sample0001 (review_verdict, closed, 48.2 KB)
   summary: verdict=fail | open: 2 P0, 3 P1
   full_payload: /Users/example/.bb/plugins/sample/spills/art_sample0001.json (48.2 KB) — inspect selectively with read_file(StartLine, EndLine)
   ```
3. Never write spills inside the target Git repository; keep them in plugin/thread data storage.

---

## 5. Implicit Context Binding & Semantic Identifiers

LLMs hallucinate and waste calls chasing opaque machine IDs (`proj_*`, `env_*`, `host_*`, `thr_*`).

- **Auto-bind execution context on the server**: Derive `projectId`, active workspace/repo path, `environmentId`, and `originThreadId` automatically from the tool execution context (`ctx.projectId`, `ctx.threadId`, active host/environment lookup). Keep explicit overrides optional for cross-project calls only.
- **Prefer semantic names over opaque IDs**: Surface human-readable preset IDs, node IDs, branch names, and short 8-char commit SHAs in `concise` output. Show full hashes or internal IDs only when required for a follow-up action or in `detailed` mode.

---

## 6. Poka-Yoke Security & Actionable Plain-Text Errors

- **Structural impossibility (Poka-Yoke)**: High-authority human decisions (approving execution plans, waiving P0 findings, final delivery sign-off, modifying global floors, relaxing safety policies) MUST NOT exist as callable options in agent tool schemas AND MUST remain enforced server-side against verified client callers.
- **Self-correcting plain-text errors**: Never return bare error codes (`INVALID_INPUT`) or raw nested Zod JSON stacks. Return 1–2 lines of plain text naming what failed and the exact next valid call or legal values:
  ```text
  Error (PRESET_NOT_FOUND): preset "fast-fix" does not exist.
  Hint: available presets are tdd-bugfix, arena-interrogate, research-rfc, openspec-delivery, poteto-engineering.
  ```

---

## 7. Progressive-Disclosure `SKILL.md` & Fair Mention Context Budgets

- **Lean `SKILL.md` (`<= 60` lines / `<= 3 KB` target)**: A plugin's `SKILL.md` is loaded into chat context for operators. Keep it strictly to:
  1. When to use the plugin and its 3–5 tools (rely on typed tool schemas for parameter details).
  2. Minimal high-frequency recipes.
  3. Non-negotiable safety boundaries.
  - **Forbidden in `SKILL.md`**: contributor/developer conventions (mirror rules, LOC budgets, layer diagrams), milestone changelogs, or exhaustive per-preset essays. Put those in `<package>/docs/ARCHITECTURE.md`.
- **Fair multi-skill mention budgets**: When a mention provider bundles multiple `SKILL.md` files into one inline context block, divide the remaining character budget fairly across all resolved skills instead of letting early skills starve and drop trailing skills. Append the exact file path (`read_file: <path>`) whenever a skill body is trimmed.

---

## 8. Pre-Ship ACI Verification Checklist

Before shipping any new plugin tool surface or modifying an existing one, verify:

1. **Tool count & typing**: `<= 5` task-level tools per thread role; zero untyped `Record<string, unknown>` mega-dispatchers; zero UI-only / privileged actions exposed in agent schemas.
2. **Concise output budget**: Common inspection calls (`status`, `list`, `catalog` slices, `launch`) stay **under 1.5 KB (~400 tokens)** in default `concise` mode with zero raw JSON syntax bloat.
3. **Zero broken truncation**: Large payloads (>4 KB) spill cleanly to `<dataDir>/spills/` with a readable summary + path handle (never sliced mid-JSON).
4. **Zero mandatory UUID boilerplate**: Common calls succeed without passing `projectId`, `environmentId`, `hostId`, or `environmentPath` when called from a project thread.
5. **Actionable errors**: Invalid names/inputs return a 1–2 line plain-text hint that lets the agent recover in one turn.
6. **Lean `SKILL.md`**: `<= 60` lines, zero contributor/dev noise, zero internal/personal identifiers.
7. **Automated tests**: Include unit tests asserting concise byte budgets, spill-to-file behavior + pruning, `sections`/`query` filtering without breaking full UI RPCs, Poka-Yoke security refusals, and `SKILL.md` line/byte ceilings.
