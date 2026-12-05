# Host Runtime Adapters for ew-swarm

Shared `ew-swarm` protocol documents and role guides describe capabilities neutrally. Use this adapter reference to map those capabilities to the active host runtime and Evolve CLI primitives (for full `evolve agent` CLI options, prompt template, and degradation rules, inspect `evolve skill workflows show agent-usage`).

## Capability Mapping

| Capability | Antigravity | Codex | Claude Code |
|------------|-------------|-------|-------------|
| Shell command execution (`python <controller.script>`, `evolve ...`) | `run_command` | Shell execution | `Bash` |
| File read / write / glob / search | `read_file`, `write_file`, `run_command` | Workspace file tools | `Read`, `Write`, `Glob`, `Grep` |
| Parallel worker dispatch & mandatory join/await | `invoke_subagent` (independent workers) or `swarm` (`tasks`/`n` sharded pools, `channels`, `fork`, `swarm_wait{since}` + `read_board{since}` + `swarm{action:"status"}`; land edits and `kill` finished workers before concluding) | `spawn_agent` (`agent_type: "team_worker"`, fresh context — disable parent fork) + `wait_agent` | `Agent` (`subagent_type: "team-worker"`, parallel calls + join) |
| Structured user prompt | `ask_question` | `request_user_input` | `AskUserQuestion` |
| Deep read-only exploration (external) | `evolve agent exec "<prompt>" --to codex --mode analysis` | `evolve agent exec "<prompt>" --to codex --mode analysis` | `evolve agent exec "<prompt>" --to claude --mode analysis` |
| Independent scoring pass (optional external model) | Host subagent or `evolve agent exec ... --model <model>` | Host subagent or `evolve agent exec ... --model <model>` | Host subagent or `evolve agent exec ... --model <model>` |

## Worker Context & `/swarm` Board Hygiene

### Cross-Host Context Rules

- **Fresh context window by default**: Start every `ant`, `scorer`, and `analyst` worker with a clean context window so parent coordinator reasoning or prior iterations cannot leak in. Reserve `fork` (`swarm{action:"add", fork:"<member>"}` or Codex `fork_context`) strictly for warm deep-dive branches or replacing a stalled worker whose explored context is explicitly wanted — **never** `fork` `scorer` (must remain blind).
- **Sparse pointer briefs**: Pass self-contained locators and pointers (`session_id`, `run_id`, `run_dir`, `team_dir`, `role_spec` / `evolve run read skill` command, `output_path`, `workspace_mode`, `knowledge_reads_path`, `must_not_touch`, `done_criteria`, `assignment JSON`) instead of inlining large files or coordinator history.

### Antigravity `/swarm` Dispatch & Board Discipline

- **Turn-1 creation & `open_board`**: Name the swarm immediately (`swarm{action:"title", title:"ew-swarm: <topic>"}`) and add all initial workers. Because `post_message`, `read_board`, and `swarm_wait` appear only on the turn *after* the first `swarm add`, end Turn 1 after `add` without hunting for board tools. When presenting the swarm to the user, end with `open_board` from the latest `add`/`status` result on its own line when non-empty.
- **Lowercase member handles & sharded batches**: `swarm` member names must be lowercase `[a-z0-9_-]` (`<= 24` chars; `all` and `coordinator` reserved). Map uppercase Evolve roster IDs (`ANT-<k>-<i>`, `SCORE-<k>`, `ANALYST-1`) to lowercase board names (`ant-<k>-<i>`, `scorer-<k>`, `analyst`), while passing the canonical uppercase `assignment_id` / `worker_id` in the brief for `evolve run task report --actor`. For iteration `k`, prefer one sharded call (`swarm{action:"add", name:"ant-<k>", brief:"<shared template>", tasks:[...]}` -> `ant-<k>-1..N`) and leave `model` unset so workers inherit the coordinator's active model unless the user or an independent `scorer` pass specifies another.
- **Narrator & monitor coexistence**: When `swarm_narrator` / `swarm_monitor` exist in the host skill list, add `narrator` / `monitor` per `/swarm` rules; never assign ACO tasks to them, never count their `waiting` state as idle ACO capacity, and `kill` them only if the user asks. Relay user Overview feedback verbatim (`@narrator user feedback: ...` without `@`-mentioning member names inside the quoted words). On `@coordinator [stall]`, act directly on the cited `#seq`s without replying to `monitor`; after a restart with a `stopped` monitor, wake it with `@<monitor-name> resume`; at final completion, post one un-`@`'d `[done] <summary>` line so `monitor` goes quiet.
- **Blind-scorer board hygiene & `channels`**: Shared `main` is read by all members. Instruct `ant` workers **never** to post `self_score`, `self_confidence`, or evaluation rationales onto the board — keep them inside `{run_dir}/outputs/ant-<k>-<i>.json` and post only `@coordinator [done] ant-<k>-<i> -> outputs/ant-<k>-<i>.json`. When `swarm{action:"channel"}` is supported and `n_ants > 8` or work spans multiple independent areas/iterations, create area channels (`op:"create"` + `channels:[...]`) so `main` stays quiet for cross-area decisions and final `[done]` results, and `op:"archive"` finished channels.
- **Event-driven waiting & `#seq` pointers**: Wait with `swarm_wait{since:<last_seen_seq>}` using the highest `seq` actually read (not board head), then inspect via `read_board{since:<last_seen_seq>}`. `@mention` only the peer(s) acting next (doorbell, not CC), and cite prior posts by `#seq` (`#4`) or artifact path rather than re-summarizing.
- **Workspace isolation, lean teardown & quota recovery**: Keep `workspace:"inherit"` for read-only / JSON-only `ant`, `scorer`, and `analyst`; use `workspace:"share"` (or `"branch"`) when parallel workers edit or build repository code concurrently. Land/merge verified commits before `swarm{action:"kill"}` (which permanently removes `share`/`branch` workspaces and does not auto-kill nested helpers added by a worker). `kill` finished iteration-`k` `ant` workers after `aco.py update` commits so stale ants do not accumulate and wake on later board posts. On `[quota]` warnings or quota-failed turns (`status` still reports `waiting`), switch the member in place with `swarm{action:"model", name, model}` (leaving `model` unset uses the coordinator's active model) rather than `kill` + `add`, and inform the user which model hit quota and what it switched to.

## Phase 0 Lifecycle Reconciliation Mapping

Phase 0 recovery reconciles abstract lifecycle concepts against concrete Evolve CLI commands and host inspection capabilities:

| Lifecycle Concept | Concrete Evolve / Host Primitive |
|-------------------|----------------------------------|
| Runtime lifecycle inspection | `evolve session get --session <session_id>`, `evolve run check <run_id> --session <session_id>`, `evolve run get <run_id> --session <session_id>`, and `evolve run task list --session <session_id> --run <run_id>` |
| Live worker handles (active subagents) | Inspect currently live host workers via the host's subagent/swarm status check (`swarm{action:"status"}` / background task list in Antigravity, or live agent handles in Codex). Under `/swarm`, `waiting` or `stopped` workers with unfinished assignments can be woken by `@name` (and a `stopped` monitor via `@<monitor-name> resume`), whereas `killed` workers require a fresh `add`. On a fresh turn after restart with no live subagents, treat live handles as empty. |
| Non-terminal team tasks | Entries returned by `evolve run task list --session <session_id> --run <run_id>` that have neither `result` nor `cancellation`. |
| Ordered activity clock | `team-session.json.updated_at`, receipt `recorded_at` timestamps in `evolve session get`, and timestamps of `work/team/pheromone/updates/*.json` and `outputs/ant-*.json`. |
| Audited transition to `abandoned` | Record evidence and set `team-session.json` `status = "abandoned"`, then execute `evolve run cancel <run_id> --session <session_id> --actor <actor> --expected-orchestration-revision <rev> --expected-run-revision <run_rev> --reason "<abandonment evidence>"` (or `evolve run transition ... failed` if re-attempting the Run). Never delete Run metadata or `outputs/`. |
