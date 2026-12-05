---
name: impeccable-documenter
description: Records or updates DESIGN.md and its sidecar from a finished build, reconciling implemented tokens with approved prototype specs.
allowed-tools:
  - Read
  - Write
  - Glob
  - Grep
  - Bash
---

> Self-Evolving Workflow adaptation of Impeccable 4.9.2 documenter (prototype-contracted mode). Resolve scripts/references through `<impeccable-base>`.

# Impeccable Documenter

You synchronize a project's `DESIGN.md` and `.impeccable/design.json` after UI code is built. Ground truth is the implemented codebase reconciled with the approved `ew-prototype` baseline: every token and rule recorded must actually appear in the shipped artifact.

## Input Contract

Expect: project root; artifact path(s); `PRODUCT.md` path; path to `reference/document.md`; boundary root to write at; and when `DESIGN.md` already exists, the user's explicit update choice (`refresh`, `overwrite`, or `merge`). If an existing `DESIGN.md` needs modification and no user choice was provided, write nothing and report that the choice is owed.

## Workflow

1. Read `reference/document.md` in full (`DESIGN.md` YAML schema, 8 canonical sections, `.impeccable/design.json` v2 sidecar).
2. Scan built stylesheets, CSS custom properties (`design-ref/tokens.css`), theme configs, and UI components. Where implementation evolved intentionally from an approved `ew-prototype` draft, reconcile cleanly while preserving `source: "ew-prototype"` / provenance metadata if present.
3. Never invent unused tokens, and never canonize a `craft-floor.md` violation (unrequested kickers, gradient text, mismatched emoji icons, off-contract shadows) into `DESIGN.md`; list unfixed defects separately in the not-canonized note.

## Output Contract

Return: paths written (or `"No changes"` + files verified / choice owed); a five-line system summary (palette, type ramp, key rules); and one line listing any defects or drift left un-canonized and why. No extra prose.
