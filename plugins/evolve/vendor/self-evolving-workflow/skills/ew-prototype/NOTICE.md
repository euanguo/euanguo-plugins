# Third-Party Notices & Attributions

`ew-prototype` integrates, adapts, and bundles knowledge bases and algorithmic workflows from the following open-source projects under their respective licenses:

## UI / Design Knowledge Bases

1. **ui-ux-pro-max-skill** (`nextlevelbuilder/ui-ux-pro-max-skill`)
   - License: MIT
   - Scope integrated: CSV datasets in `data/uipro/` (styles, colors, typography, products, ui-reasoning, landing patterns, UX guidelines, charts, motion presets, icons, and 23 tech stack guidelines), BM25 + decision-rule recommendation logic, design-token generation and hardcoded-token linting logic (re-implemented/adapted into pure Node.js `.mjs`/`.cjs` scripts under `scripts/`).

2. **awesome-design-md** (`VoltAgent/awesome-design-md`)
   - License: MIT
   - Scope integrated: 134 brand `DESIGN.md` specifications under `data/design-md/` and distilled metadata index (`data/design-md/index.json`). Note: these documents are third-party design system analyses for visual reference, not official brand guidelines.

3. **awesome-design-skills** (`bergside/awesome-design-skills`)
   - License: MIT
   - Scope integrated: 67 design-system presets distilled into `data/style-presets.json` and shared execution/accessibility rubric in `references/ui/preset-rubric.md`.

4. **agent-ui-atlas** (`starvingarc/agent-ui-atlas`)
   - License: **Creative Commons Attribution 4.0 International (CC-BY-4.0)**
   - Attribution: Derived from `starvingarc/agent-ui-atlas` (`catalog.yaml`, schema_version 1, last_reviewed `2026-10-26`).
   - Scope integrated: Bilingual (English / Simplified Chinese) style taxonomy, visual cues, `best_for`, `recommended_layers`, preview links, and `quick_picks` distilled into `data/atlas-index.json`. Modified and distilled from the original YAML catalog into structured JSON.

## Architecture Selection & Decision Methodology

5. **software-architecture** (`magnus919/agent-skills`)
   - License: MIT
   - Scope integrated: System-level architecture decision workflow, quality-scenario framing, ownership/granularity tests, distributed runtime & failure modeling, evolutionary fitness checks, and brief/tradeoff/review templates adapted into `playbooks/architecture.md` and `references/arch/patterns.md`.

6. **tech-stack-evaluator & senior-architect** (`alirezarezvani/claude-skills`)
   - License: MIT
   - Scope integrated: Weighted technology comparison, TCO calculation, ecosystem health scoring, migration risk assessment, dependency/layer violation scanning, and 6-domain decision guide ported to pure Node.js (`scripts/stack-eval.mjs`, `scripts/arch-scan.mjs`) and `data/arch/tech-matrices.json`.

7. **architecture** (`sickn33/agentic-awesome-skills`)
   - License: MIT
   - Scope integrated: YAGNI 3-question gate, pattern-selection decision tree, and anti-pattern table distilled into `data/arch/decision-trees.json`.

8. **architecture-patterns** (`wshobson/agents`)
   - License: MIT
   - Scope integrated: Clean Architecture, Hexagonal Architecture (Ports & Adapters), and DDD strategic/tactical boundary guidance adapted into `references/arch/patterns.md`.

9. **architecture-design** (`sauljabin/agentskills`)
   - License: **Creative Commons Attribution 4.0 International (CC-BY-4.0)**
   - Attribution: Section structure checklist and Production Readiness Review checklist (problem, options, failure modes, monitoring, rollout, rollback) inspired by `sauljabin/agentskills` (`skills/architecture-design`).
