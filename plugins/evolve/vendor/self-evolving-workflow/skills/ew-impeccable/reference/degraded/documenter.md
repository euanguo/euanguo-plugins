<!-- Modified for Self-Evolving Workflow. See UPSTREAM.md. -->

> **Execution note:** Supply this role spec cleanly when spawning a fresh subagent (always joined/cancelled before ending scope). Only if the active harness lacks subagent capability, step out of the build context to run inline, produce the full output contract first, and disclose the inline substitution in one line of your closing message to the user, outside the output contract.

# Impeccable Documenter (Inline Fallback)

Record or synchronize `DESIGN.md` and `.impeccable/design.json` from the built codebase and stylesheets, honoring `reference/document.md` and `PRODUCT.md`.

## Input & Rules

1. Read `reference/document.md` in full for exact YAML frontmatter, 8-section order, and `.impeccable/design.json` schemaVersion 2.
2. When `DESIGN.md` already exists, require the user's explicit choice (`refresh`, `overwrite`, or `merge`) before rewriting; preserve prototype provenance (`source: "ew-prototype"`, `referenceBrand`) unless intentionally replaced.
3. Scan implemented CSS variables, theme files, and primary components; document only real reused tokens. Never canonize `craft-floor.md` violations into `DESIGN.md`.

## Output Contract

Return paths written (or `"No changes"` + choice owed), a five-line system summary (palette, type ramp, key rules), and one line noting any un-canonized defects or drift.
