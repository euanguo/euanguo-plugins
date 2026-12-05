# Prototype Handoff Contracts (`ew-prototype` -> Downstream Chain)

`ew-prototype` acts as the authoritative upstream gate between exploratory ideation (`ew-brainstorm`, `ew-grill`) and structured engineering (`ew-blueprint`, `ew-analyze`, `ew-plan`, `ew-execute`, `ew-impeccable`, `ew-odyssey`).

## 1. Bound Run Primary Artifact (`outputs/prototype-decision.json`)

When dispatched inside an Evolve Session (`session-mode: run`), emit `{run_dir}/outputs/prototype-decision.json`:

```json
{
  "_meta": {
    "kind": "prototype-decision",
    "schema": "prototype-decision/1.0",
    "role": "primary",
    "alias": "current-prototype"
  },
  "ok": true,
  "mode": "arch | frontend | fullstack",
  "status": "approved | provisional | deferred",
  "question": "Primary architectural or UI question settled by this prototype",
  "prototype_branch": "prototype/<slug> or null",
  "root": "<workspace-root>",
  "written": ["..."],
  "skipped": ["..."],
  "architecture": {
    "chosen_stack": "...",
    "adr_path": "docs/adr/ADR-001-....md",
    "decision_path": "architecture-decision.json",
    "architecture_template_evidence": [
      {
        "template_id": "proto-adr-001-...",
        "kind": "template",
        "reference_only": true,
        "title": "...",
        "chosen_stack": "...",
        "adr_path": "docs/adr/ADR-001-....md",
        "fitness_checks": ["..."]
      }
    ],
    "spike_evidence": [
      { "name": "...", "metric": "...", "verified": true }
    ]
  },
  "frontend": {
    "reference_brand": "linear.app or null",
    "reference_preset": "minimal or null",
    "color_mode": "dark | light",
    "stack": "react | html-tailwind | ... or null",
    "design_md": "DESIGN.md (or null if absent/skipped)",
    "design_sidecar": ".impeccable/design.json (or null)",
    "master_md": "design-ref/MASTER.md (or null)",
    "tokens_css": "design-ref/tokens.css (or null)",
    "tokens_json": "design-ref/tokens.json (or null)",
    "product_md": "PRODUCT.md (or null)"
  }
}
```

## 2. Workspace Files Consumed by Downstream Skills

| Consumer Skill | Required/Consumed Files | Behavior Guarantee |
| --- | --- | --- |
| **`ew-impeccable`** | `DESIGN.md`, `.impeccable/design.json`, `PRODUCT.md` | Inherits the approved palette, typography, layout rules, and component specs directly via `impeccable context`; never invents a competing world or requires `concept-seed`. |
| **`ew-odyssey --mode ui`** | `DESIGN.md`, `PRODUCT.md`, `ew-impeccable` `craft-floor.md` | Audits and refines multi-round UI quality against the prototype-committed contract. |
| **`ew-plan`** | `design-ref/MASTER.md`, `DESIGN.md`, `architecture-decision.json` | Injects `DESIGN.md` and `design-ref/MASTER.md` into UI tasks' `read_first[]` and preserves `architecture_template_evidence[]` (`kind=template`, `reference_only=true`). |
| **`ew-analyze` / `ew-blueprint`** | `architecture-decision.json`, `docs/adr/ADR-*.md` | Absorbs `architecture_template_evidence[]` and ADR tradeoffs without re-running blind external stack searches. |
| **`ew-odyssey --mode arch`** | `docs/adr/ADR-*.md`, `architecture-decision.json` | Respects settled stack ADRs unless hotspot error/churn evidence justifies reopening. |

## 3. Format Compatibility Notes (`DESIGN.md`)

- Frontmatter follows Stitch / Impeccable canonical YAML (`name`, `description`, `source: "ew-prototype"`, optional `referenceBrand` / `referencePreset`, `colorMode`, `direction`, `colors` including `card-fg`/`muted-fg`, `typography`, `rounded`, `spacing`, `components`) and omits any legacy `world:` catalog key.
- Markdown sections follow the canonical 8-section order expected by `ew-impeccable/reference/document.md`: `Overview`, `Colors`, `Typography`, `Layout`, `Elevation & Depth`, `Shapes`, `Components`, `Do's and Don'ts`.
- Sidecar `.impeccable/design.json` adheres to `schemaVersion: 2` (`extensions`, `components[]` with self-contained `ds-*` CSS snippets, `narrative`) so `impeccable-documenter` can refresh/merge it cleanly after final implementation.
