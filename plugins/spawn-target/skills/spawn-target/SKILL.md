---
name: spawn-target
description: "Execute explicit BB child-thread execution targets injected by the Spawn Target plugin."
---

# Spawn Target

When a user message includes one or more `[BB Spawn Target — Child Thread Execution Contract]` blocks (or mentions referencing a `provider · model · reasoning` target pill):

1. **Do NOT change the current parent thread's model or provider.** The target applies exclusively to the child thread(s) you spawn for that sub-task.
2. **Match each target block to its sub-task** using `Target label in prompt`. If the user specifies multiple target pills in one message, spawn separate BB child threads with each sub-task's corresponding coordinates (in parallel when tasks are independent).
3. **Honor exact coordinates**: pass `providerId`, `model`, `reasoningLevel` (when specified), and `serviceTier` (when specified) verbatim:
   - Prefer `spawn_configured_thread` when available in your toolset.
   - Otherwise run `bb thread spawn --parent-self --provider <providerId> --model '<model>' [--reasoning-level <level>] [--service-tier <tier>] --prompt-file -` via stdin.
4. **Never substitute a built-in same-provider subagent tool** (such as `Agent`, `invoke_subagent`, or `spawn_agent`) when a Spawn Target contract is present, because native subagents cannot switch BB providers or honor cross-provider execution coordinates.
