# Shape

Discover what should be made and how its UX/interaction should work, then return a confirmed design brief without writing code. Visual style selection and multi-variant layout prototyping belong to `ew-prototype` (`frontend` track).

## Phase 1: Discovery interview

Do not write code yet.

### Cadence

- Use the structured question tool when available; otherwise ask and stop.
- Ask two or three related questions per round, then wait. One round is the default; add a second only when answers expose a material gap.
- Assert plausible readings from `PRODUCT.md` / `DESIGN.md` and invite correction instead of dumping questionnaires.

### Round 1: purpose, people, and outcome

Choose the questions that most change UX structure:

- What is this surface or feature for, and what problem must it solve?
- Who reaches it, in what context, and what primary action must succeed?
- What product-specific truth separates this from a generic layout?

### Round 2: material, behavior, and boundaries (only if unresolved)

- What real content, data ranges (min/typical/max), and assets exist?
- Which interactive states matter (`first-run`, `empty`, `loading`, `error`, `overflow`, `permissions`)?
- What must remain untouched, and which platform/a11y/i18n/performance constraints bind implementation?

## Phase 2: Check Design System Readiness

- Check whether `DESIGN.md` / `design-ref/MASTER.md` already defines visual authority for this workspace:
  - **Already settled**: bind the brief to the existing `DESIGN.md` palette, mode, and component language.
  - **Open visual direction / layout structure**: recommend running `/ew-prototype frontend` right after `shape` confirms requirements so `?variant=` candidates can be evaluated before `ew-plan` / implementation.

## Phase 3: Write the brief

Write a concise brief (3–5 bullets when narrow; full 7-item list for complex multi-screen features):

1. **Job and audience:** who arrives, context, need, and visitor mode (`Operate`/`Persuade`/`Read`/`Experience`).
2. **Outcome and proof:** primary task/action, success criteria, real content/evidence constraints.
3. **Visual & layout direction:** bound `DESIGN.md` reference (or open question flagged for `ew-prototype`), information sequence, and key interaction thesis.
4. **Scope and boundaries:** fidelity, target files/routes, untouched areas, non-goals.
5. **States and ranges:** realistic data counts and mandatory edge states.
6. **Interaction and responsiveness:** hierarchy, breakpoints, affordances, reduced-motion behavior.
7. **Constraints and open decisions:** platform, a11y, localization, and items awaiting prototype verification.

## Confirm and stop

Present the brief for explicit confirmation, then stop: `shape` writes no code and never alters `DESIGN.md`. Mark assumptions plainly when running unattended without an answer channel.
