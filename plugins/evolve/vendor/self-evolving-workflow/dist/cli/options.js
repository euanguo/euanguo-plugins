import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
export function readCliPackageVersion() {
    try {
        const pkgPath = fileURLToPath(new URL('../../package.json', import.meta.url));
        const parsed = JSON.parse(readFileSync(pkgPath, 'utf8'));
        return typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : '0.0.0';
    }
    catch {
        return '0.0.0';
    }
}
export function knowledgeHelp(invocation = 'evolve') {
    return `Usage: ${invocation} <command> [options]

  search <query>                           Aggregate knowledge and code (--from kb,code|all)
                                           --mode merged|context --scope project|global|local
  kb add <text>                            Add a record (--kind episodic|reference|constraint)
  kb get <id>...                           Read complete record(s) and provenance (--pick <n,...>)
  kb list                                  List records with filters and stable pagination
  kb search <query>                        Search knowledge records only
  kb update <id> [text]                     Update a record without replacing omitted fields
  kb delete <id>                           Delete episodic data or propose retiring formal knowledge
  kb init|build|ingest <file>               Initialize, index or ingest knowledge documents
  kb lint                                  Audit knowledge freshness, conflicts and anchors
  kb consolidate                           Dynamically classify and fold cold memories into fuzzy summaries (--mode auto|extractive|llm)
  kb observations [list|refresh|get|propose] Manage telemetry-driven hot-topic living observations (--min-proof, --mode)
  kb topics                                List dynamic episodic topics and tier distribution
  kb analytics                             Summarize query hotspots, hit/read matrix and gaps
  kb conflicts [resolve <id>]              List or resolve recorded knowledge conflicts
  kb lineage <id>                          Inspect supersession, merge and promotion lineage
  kb export                                Export curated knowledge (--target json|markdown|notion|<plugin>)
  kb import [source]                       Preview legacy knowledge migration (--project, --apply)
  kb propose <change.json>                  Stage a governed knowledge change (--evidence)
  kb changes [change-id]                    Inspect staged changes and application receipts
  kb apply <change-id>                      Apply an approved change
  kb config                                Configure external API settings and host hooks (--scope project|global)
  kb ui                                    Launch local Evolve Studio web workbench (--port, --host, --open)
  kb mcp                                   Start SEP-1865 MCP App stdio server (also via evolve-mcp)
  kb sync                                  Extract saved host conversations (--host codex|claude|agy|all)
  kb extract <messages.json>               Extract episodic records (--session, --mode chat|code)
  kb reminders [ack [id]]                   List or acknowledge knowledge/evolution reminders
  kb hook-jobs [retry|dismiss|restore [id]] Inspect, retry, dismiss or restore background extraction jobs
  kb closeouts                            Inspect durable Session closeout jobs (--state open|pending|running|failed|done|all)
  kb doctor                               Inspect hooks, model configuration and knowledge backlog (--llm probes the model)
  kb storage                              Preview legacy database migration (--apply to migrate)
  kb feedback <id>                        Record actual use of a read entry (--reads, --outcome, --evidence)
  kb harvest pending                       Process pending and retry failed Session closeouts
  kb sources <id>                          Read original messages and transcript locations
  kb history <id>                          Read archived versions of an episodic record
  kb conversation <id>                     Read a conversation page (--host, --page, --limit)
  kb harvest session|conversation|skill|receipt|scan <id>
                                           Extract review candidates (--project)
  kb candidates show|route|publish|dismiss|restore <id>
                                           Inspect, route, publish, dismiss or restore reviewed candidates
  code backend                             Show the selected CodeGraph SDK and version
  code build|sync                          Build or update the project code graph
  code search <query>                      Find code symbols
  code graph <id> [to-id]                   Follow callers/callees or trace a path (--direction, --depth)
  history collect                          Incrementally collect signals from transcripts, memory, wiki, or LLM
  history list                             List Codex, Claude Code and Agy sessions in this project
  history search [<query>]                 Search collected signals and host transcripts (--signals-only, --role)
  history show <session-id>                Inspect full messages and tool calls around an --anchor
  session review <id>                      Review Session execution signals
  skill review|draft|replay|apply|rollback   Review and evolve a Skill from evidence
                                           draft --supersedes <learning-id> replaces an existing learning
  skill retire <entry> <learning-id>...     Draft removal of learnings (--evidence, --reason)
  skill learnings <entry>                   Report learning usage and consolidation pressure
  skill design task|run|review|replay|apply|rollback <id>
                                           Execute the governed Skill design chain

Options:
  --root <dir>          Project root (default current directory)
  --scope <scope>       project: project only; global: user knowledge only; local: both (default)
  --kind <kind>         episodic, reference or constraint
  --status <status>     active, deprecated, needs_review or all
  --state <state>       Filter closeout jobs: open, pending, running, failed, done or all
  --task <kind>         Filter applicability; maps to episodic scene
  --path <path>         Filter applicable file/dir paths (repeatable)
  --category <cat>      Filter formal knowledge categories (repeatable)
  --session <id>        Filter records; context mode binds the Run context identifier
  --memory-session <id> Filter episodic records independently in context mode
  --tier <tier>         Filter memory tier: hot, warm, fuzzy, deep, top (default) or all
  --topic <topic>       Filter or assign dynamic episodic topic
  --tag <tag>           Filter or assign dynamic episodic tag (repeatable)
  --within <fuzzy-id>   Drill down and search inside a fuzzy memory's folded members
  --members             Include member list when reading a fuzzy memory via kb get
  --expand-fuzzy        Automatically include top matching members for fuzzy search hits
  --min-cluster <n>     Minimum member count to form a fuzzy memory (default 3)
  --min-proof <n>       Minimum supporting memories to synthesize a living observation (default 2)
  --force-fold          Consolidate eligible non-conflicting memories regardless of decay threshold
  --occurred-at <iso>   Event occurrence timestamp (ISO 8601) when adding/updating episodic memory
  --valid-until <iso>   Optional expiration timestamp (ISO 8601) for episodic memory
  --occurred-after <iso> Filter memories occurring at or after ISO timestamp
  --occurred-before <iso> Filter memories occurring at or before ISO timestamp
  --budget-chars <n>    Unified character budget for search --mode context across all sections
  --budget-tokens <n>   Unified token budget for search --mode context (approx. 3.5 chars/token)
  --limit <n>           Maximum results (default 10); context keeps all applicable constraints
  --page <n>            Page number for merged search, kb list/search or conversation
  --hop <n>             Knowledge graph expansion depth
  --title <text>        Formal knowledge title
  --content <text>      Record content (or supply positional text)
  --entry-scope <scope> Formal applicability: project, task:<kind> or path:<glob> (repeatable)
  --evidence <ref>      Evidence for formal knowledge writes (repeatable)
  --closeout <id>       Bind a closeout receipt ID when staging formal Wiki changes
  --candidate <id>      Bind a closeout candidate ID (--relationship overlap|conflict|independent --reason <text>)
  --apply               Apply a formal change; otherwise writes return a proposal
  --resolved            Resolve formal applicability when reading via kb get
  --history             Include archived episodic versions in kb get (or acknowledged reminders)
  --sources             Include source messages or evidence refs in kb get
  --lineage             Include supersession/merge/promotion lineage in kb get
  --sync-conflicts      Persist detected kb lint conflicts into telemetry.db
  --db <path>           Override the project episodic database
  --namespace <name>    Episodic namespace (default default)
  --reads <path>        Persist a knowledge_reads receipt across calls
  --from-search <id>    Associate an exact read with a recorded search (or q-N query ID)
  --pick <n[,m...]>     Select item index(es) from the recorded search when using --reads
  --trace               Include knowledge_reads in the result
  --format <mode>       Output format: json (default) or compact (plain text)
  --verbose             Return full unslimmed debug fields and pretty JSON
  --supersedes <id>     Mark earlier record(s) superseded (repeatable)
  --superseded-by <id>  Record successor entry ID when retiring or replacing
  --promoted-from <id>  Record source episodic/wiki ID(s) on create or update/merge (repeatable)
  --merged-from <id>    Record merged source entry ID(s) (repeatable)
  --target <name>       Export target adapter: json (default), markdown, notion, or plugin name
  --target-profile <id> Sync state profile key for incremental export
  --out <path>          Output file or directory for export
  --exporter <file.mjs> Load a custom exporter adapter module
  --database-id <id>    Target Notion database ID
  --parent-page-id <id> Parent Notion page ID for auto-creating a database
  --dry-run             Preview incremental export diff without modifying targets
  --include-deprecated  Include deprecated/superseded entries in export
  --list-targets        List built-in and plugin export adapters
  --help                Show this message

Writes default to project; --scope global selects user knowledge. Formal writes use governed proposals.
Context defaults to episodic + formal knowledge + code. --from kb excludes code.
Task/category/session filters apply to knowledge; --path also filters code file paths.
Configure an external OpenAI-compatible API via interactive kb config (TUI),
.evolve/config.json (~/.evolve/config.json for global), or AGENT_MEMORY_LLM_BASE_URL,
AGENT_MEMORY_LLM_MODEL, AGENT_MEMORY_LLM_API_KEY, AGENT_MEMORY_LLM_REASONING_EFFORT,
AGENT_MEMORY_LLM_TEMPERATURE, AGENT_MEMORY_LLM_MAX_TOKENS, AGENT_MEMORY_LLM_TOP_P and
AGENT_MEMORY_LLM_TIMEOUT_MS (Evolve does not bundle a local model).
Message files contain an array of {id, role, timestamp, content}. Commands return compact JSON by default (pass --verbose for full fields or --format compact for plain text).
`;
}
export function searchHelp(invocation = 'evolve') {
    return `Usage: ${invocation} search <query> [options]

Aggregate formal Wiki constraints/references, episodic memories, and CodeGraph symbols.

Modes & Sources:
  --mode context|merged   context: Knowledge Gate envelope (constraints + references + episodic + code)
                          merged (default): RRF-ranked cross-source results
  --from kb,code|all      Select sources (default all; --from kb excludes code)
  --scope local|project|global  Search project + global (default local)

Filtering & Budgets:
  --kind episodic|reference|constraint   Narrow knowledge kind
  --task <kind>           Applicable task kind (maps to episodic scene)
  --path <glob>           Applicable file/dir paths (repeatable)
  --category <cat>        Formal Wiki categories (repeatable)
  --session <id>          Bind current Run context (--memory-session <id> filters episodic)
  --tier top|hot|warm|fuzzy|deep|all     Memory tier filter (default top)
  --within <fuzzy-id>     Drill down inside a fuzzy memory's folded members
  --expand-fuzzy          Include top matching folded members for fuzzy hits
  --budget-chars <n>      Unified character budget across context sections
  --budget-tokens <n>     Unified token budget (~3.5 chars/token)
  --limit <n>             Max results per bucket (default 10)
  --reads <path>          Record knowledge-reads/1.0 receipt (enables q-N:idx in kb get)
  --format json|compact   Compact JSON (default) or token-lean plain text (--verbose for full fields)
`;
}
export function kbHelp(invocation = 'evolve', showAll = false) {
    const core = `Usage: ${invocation} kb <action> [options]

Core Mainline (daily read/write/feedback):
  kb get <id|q-N:idx>...  Read full record(s) (--pick, --resolved, --members, --history, --sources, --lineage)
  kb add <text>           Write episodic memory, or stage governed Wiki proposal (--kind reference|constraint)
  kb update <id> [text]   Update episodic memory, or stage Wiki update/promote (--kind constraint, --supersedes)
  kb delete <id>          Archive episodic memory, or stage Wiki retire (--superseded-by)
  kb list                 List records with filters & pagination (--kind, --tier, --topic, --status)
  kb feedback <id>        Record actual use on an existing --reads receipt (--outcome adopted|helpful|ineffective|conflict)

Governance & Closeout:
  kb changes [change-id]  Inspect staged Wiki proposals in closeout.db
  kb apply <change-id>    Apply an explicitly approved Wiki change
  kb closeouts [session]  Inspect durable Session closeout jobs (--state)
  kb harvest <op> <id>    Extract review candidates (session|conversation|skill|receipt|pending|scan)
  kb candidates <op>      Manage candidates (show|route|publish|dismiss|restore)
  kb propose <file.json>  Stage a Wiki change from JSON (prefer kb add/update with --closeout/--candidate)

Curation, Diagnostics & Setup:
  kb consolidate          Fold non-conflicting cold memories into fuzzy summaries (--mode auto|extractive|llm, --dry-run)
  kb lint                 Read-only freshness/conflict/anchor audit (--sync-conflicts to persist conflicts)
  kb analytics            Query hotspots, zero-hit gaps, feedback & promotion candidates
  kb conflicts [resolve]  List or resolve recorded conflicts
  kb lineage <id>         Inspect supersedes/merges/promotes_to/consolidates lineage
  kb doctor               Unified health check (model, hooks, closeouts, reminders, storage)
  kb export               Incremental export (--target json|markdown|notion|<plugin>, --dry-run)
  kb config               Configure external LLM API and host hooks (--scope project|global)

Common Options:
  --root <dir>            Project root (default .)
  --scope local|project|global  Query scope (default local; writes default to project)
  --reads <path>          Persist knowledge-reads/1.0 receipt across search/get/feedback
  --format json|compact   Compact JSON (default) or plain text (--verbose for full fields)
  --help --all            Show all extended/maintenance subcommands and full option list
`;
    if (!showAll)
        return core;
    return `${core}
Extended / Maintenance Commands:
  kb search <query>       Knowledge-only search (prefer \`${invocation} search <query> --from kb\`)
  kb topics               List dynamic episodic topics and tier counts
  kb observations <op>    Telemetry-driven living observations (list|refresh|get|propose)
  kb sources <id>         Read original messages or evidence refs for an episodic record
  kb history <id>         Read archived versions of an episodic record (also \`kb get <id> --history\`)
  kb conversation <id>    Page host conversation for a record/session (also \`${invocation} history show\`)
  kb init|build|ingest    Initialize Wiki templates, force index rebuild, or LLM-ingest docs
  kb sync|extract         LLM-extract episodic memories from host transcripts or JSON messages
  kb import|storage       One-time legacy migration (.workflow/ specs/knowhow & .agent-memory/ DBs)
  kb reminders|hook-jobs  Inspect/ack reminders or retry/dismiss background hook jobs
  kb ui|mcp               Launch Evolve Studio web workbench or SEP-1865 MCP App stdio server

Key Options:
  --kind episodic|reference|constraint   Record kind filter or write target
  --title <text> / --content <text>      Formal Wiki title & body
  --entry-scope <scope> / --category <c> Wiki applicability & category (repeatable)
  --evidence <ref>                       Evidence reference (repeatable)
  --closeout <id> --candidate <id>       Bind closeout candidate (--relationship overlap|conflict|independent --reason <text>)
  --apply                                Apply staged formal Wiki change immediately
  --resolved / --members                 Resolve Wiki applicability / list fuzzy members in kb get
  --history / --sources / --lineage      Attach archived versions, source refs, or lineage in kb get
  --supersedes <id> / --superseded-by    Record replacement lineage
  --promoted-from <id> / --merged-from   Record promotion / merge lineage
  --tier top|hot|warm|fuzzy|deep|all     Memory tier filter (default top)
  --topic <t> / --tag <t> / --within     Dynamic topic/tag filter or fuzzy member drilldown
  --sync-conflicts                       Persist kb lint conflict findings into telemetry.db
  --target json|markdown|notion|<plugin> Export target (--out, --dry-run, --list-targets)
`;
}
export const knowledgeOptions = {
    root: { type: 'string' },
    'wiki-root': { type: 'string' },
    db: { type: 'string' },
    namespace: { type: 'string' },
    scope: { type: 'string' },
    from: { type: 'string' },
    kind: { type: 'string' },
    title: { type: 'string' },
    content: { type: 'string' },
    'entry-scope': { type: 'string', multiple: true },
    direction: { type: 'string' },
    global: { type: 'boolean' },
    limit: { type: 'string' },
    page: { type: 'string' },
    depth: { type: 'string' },
    hop: { type: 'string' },
    type: { type: 'string' },
    scene: { type: 'string' },
    session: { type: 'string' },
    'memory-session': { type: 'string' },
    'context-file': { type: 'string' },
    id: { type: 'string' },
    priority: { type: 'string' },
    mode: { type: 'string' },
    host: { type: 'string' },
    'base-url': { type: 'string' },
    model: { type: 'string' },
    'reasoning-effort': { type: 'string' },
    temperature: { type: 'string' },
    'max-tokens': { type: 'string' },
    'top-p': { type: 'string' },
    'clear-model': { type: 'boolean' },
    yes: { type: 'boolean' },
    skill: { type: 'string' }, // 收尾路由和执行回执的 Skill 标识。
    task: { type: 'string' },
    category: { type: 'string', multiple: true },
    keyword: { type: 'string' },
    repository: { type: 'string' },
    'include-path-scoped': { type: 'boolean' },
    trace: { type: 'boolean' },
    'trace-file': { type: 'string' },
    reads: { type: 'string' },
    'from-search': { type: 'string' },
    resolved: { type: 'boolean' },
    path: { type: 'string', multiple: true },
    history: { type: 'boolean' },
    project: { type: 'string' },
    uid: { type: 'string' },
    'knowhow-only': { type: 'boolean' },
    apply: { type: 'boolean' },
    transcript: { type: 'string' },
    'knowledge-receipt': { type: 'string' },
    receipt: { type: 'string' },
    'skill-version': { type: 'string' },
    'repeat-count': { type: 'string' },
    'step-count': { type: 'string' },
    'signal-kind': { type: 'string', multiple: true },
    'cross-skill': { type: 'boolean' },
    'new-contract': { type: 'boolean' },
    'new-artifacts': { type: 'boolean' },
    'requires-routing': { type: 'boolean' },
    'skill-intent': { type: 'boolean' },
    status: { type: 'string' },
    state: { type: 'string' },
    'record-only': { type: 'boolean' },
    evidence: { type: 'string', multiple: true },
    entry: { type: 'string' },
    closeout: { type: 'string' },
    candidate: { type: 'string' },
    when: { type: 'string' },
    supersedes: { type: 'string', multiple: true },
    reason: { type: 'string' },
    runner: { type: 'string' },
    scenarios: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
    json: { type: 'boolean' },
    format: { type: 'string' },
    verbose: { type: 'boolean' },
    pick: { type: 'string' },
    'root-b64': { type: 'string' },
    'timeout-ms': { type: 'string' },
    'batch-compare': { type: 'boolean' },
    'no-batch-compare': { type: 'boolean' },
    'no-global': { type: 'boolean' },
    background: { type: 'boolean' },
    purpose: { type: 'string' },
    schema: { type: 'string' },
    force: { type: 'boolean' },
    propose: { type: 'boolean' },
    since: { type: 'string' },
    'signals-only': { type: 'boolean' },
    regex: { type: 'boolean' },
    role: { type: 'string' },
    source: { type: 'string' },
    llm: { type: 'boolean' },
    all: { type: 'boolean' },
    'all-projects': { type: 'boolean' },
    anchor: { type: 'string' },
    context: { type: 'string' },
    'include-tools': { type: 'boolean' },
    'no-llm': { type: 'boolean' },
    outcome: { type: 'string' },
    'content-hash': { type: 'string' },
    'superseded-by': { type: 'string' },
    'promoted-from': { type: 'string', multiple: true },
    'merged-from': { type: 'string', multiple: true },
    target: { type: 'string' },
    'target-profile': { type: 'string' },
    out: { type: 'string' },
    exporter: { type: 'string' },
    'database-id': { type: 'string' },
    'parent-page-id': { type: 'string' },
    'dry-run': { type: 'boolean' },
    'include-deprecated': { type: 'boolean' },
    'list-targets': { type: 'boolean' },
    port: { type: 'string' },
    open: { type: 'boolean' },
    tier: { type: 'string' },
    'record-kind': { type: 'string' },
    topic: { type: 'string' },
    tag: { type: 'string', multiple: true },
    within: { type: 'string' },
    members: { type: 'boolean' },
    'expand-fuzzy': { type: 'boolean' },
    'min-cluster': { type: 'string' },
    'min-proof': { type: 'string' },
    'max-fuzzy-parents': { type: 'string' },
    'force-fold': { type: 'boolean' },
    'occurred-at': { type: 'string' },
    'valid-until': { type: 'string' },
    'occurred-after': { type: 'string' },
    'occurred-before': { type: 'string' },
    'budget-chars': { type: 'string' },
    'budget-tokens': { type: 'string' },
    'sync-conflicts': { type: 'boolean' },
    sources: { type: 'boolean' },
    lineage: { type: 'boolean' },
    relationship: { type: 'string' },
};
