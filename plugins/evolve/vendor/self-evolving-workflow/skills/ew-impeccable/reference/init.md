<!-- Modified for Self-Evolving Workflow. See UPSTREAM.md. -->

# Init flow

`init` captures durable product truth in `PRODUCT.md`. It does not choose aesthetic worlds or write `DESIGN.md`: `ew-prototype` (`frontend` track) owns visual direction/style selection and initial `DESIGN.md` emission, while [document.md](document.md) extracts `DESIGN.md` from existing code. Existing runnable web projects may also receive `.impeccable/live/config.json`.

## Step 1: Load current state

Use the `PRODUCT.md` path resolved by `impeccable context`. Update it cleanly instead of creating competing authority.

- **No `PRODUCT.md`:** explore, interview, and write it.
- **`PRODUCT.md` exists:** ask only what product knowledge is stale or missing; preserve confirmed fields.
- **Only `DESIGN.md` exists:** leave `DESIGN.md` untouched and create `PRODUCT.md`.
- **Redesign/rebrand request:** preserve confirmed product truth unless the user updates it; visual replacement runs through `/ew-prototype frontend`.

Never silently overwrite an existing file or invent CSS tokens during `init`.

## Step 2: Explore the project

Before asking questions, scan repo docs, package manifests, routes, domain terminology, brand commitments, accessibility signals, and dev server scripts (`package.json`).

Form a platform hypothesis: `web`, `ios`, `android`, or `adaptive`.

## Step 3: Interview for product truth

Use the structured question tool (`ask_question` or host equivalent) when available, asking at most three focused questions per round and waiting for user confirmation before writing `PRODUCT.md`:

1. Who is the primary user, in what situation, and what job are they performing?
2. What core capability or mechanism differentiates this product?
3. What durable constraints, brand assets, or compliance rules must downstream tasks preserve?

Confirm greenfield stack separately if undecided (or route open stack/architecture choices to `/ew-prototype arch`). Do not ask for visual themes, fonts, or aesthetic references during `init` unless the user states a binding brand constraint.

## Step 4: Write PRODUCT.md

Write only confirmed facts (explicitly marking any unattended inferences). Omit irrelevant sections:

```markdown
# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

[Greenfield only if confirmed; omit when codebase manifests already answer it.]

## Users

[Primary users, situation, and job.]

## Product Purpose

[What the product delivers and what success means.]

## Positioning

[Key differentiator grounded in real product behavior.]

## Operating Context

[Workflows, environments, viewports, documents, and operational constraints.]

## Capabilities and Constraints

[Confirmed functionality, technical bounds, and explicitly open decisions.]

## Brand Commitments

[Confirmed product name, existing logo/assets, voice, and binding identity rules. Omit if none.]

## Evidence on Hand

[Verified codebase anchors, datasets, or screenshots with exact paths. Never fabricate benchmarks or claims.]

## Product Principles

[3–5 durable strategic principles; no visual recipes.]

## Accessibility & Inclusion

[Target accessibility standard when established, e.g. WCAG 2.2 AA.]
```

## Step 5: Configure live mode & next step

If a web dev server config can be confirmed, optionally initialize `.impeccable/live/config.json` (or defer to [live-setup.md](live-setup.md)). Once `PRODUCT.md` is saved:
- If `DESIGN.md` is still missing on greenfield/redesign work -> recommend `/ew-prototype frontend` to compare visual options and generate `DESIGN.md` / `design-ref/MASTER.md`;
- If UI code already exists -> recommend `/ew-impeccable document` (to capture existing tokens) or `/ew-impeccable audit` / `critique`.
