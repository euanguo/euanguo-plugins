# Shared UI Preset Rubric (`ew-prototype` -> `frontend`)

Consolidated engineering, accessibility, copywriting, and verification gates distilled once from `awesome-design-skills` (`data/style-presets.json`) so individual style presets carry only distinct tokens and brand personality without duplicated rules.

## 1. Accessibility & Contrast Floor

- Target **WCAG 2.2 AA**: `>= 4.5:1` contrast for normal body copy, `>= 3:1` for large headings (`>= 24px` or `>= 18.67px bold`), UI controls, and focus indicators.
- Ensure keyboard reachability across all interactive elements with visible `:focus-visible` outlines (never strip focus rings without an accessible high-contrast replacement).
- Respect `prefers-reduced-motion: reduce` for transitions, hover transforms, parallax, or continuous motion; preserve static readable final states.
- Enforce touch/click hit targets `>= 40x40px` on primary interactive controls and mobile breakpoints.

## 2. Token & Component Discipline

- Drive spacing, color, radius, and typography through CSS custom properties (`design-ref/tokens.css`) or framework tokens rather than ad-hoc hex literals or arbitrary pixel values.
- Use consistent icon sets (single SVG stroke weight/library across a surface; never mix emojis with crisp UI chrome icons).
- Design all core interactive states explicitly across variants: **default, hover, focus-visible, active, disabled, loading, empty, and error**.

## 3. UX Copy & Hierarchy

- Front-load clarity in headings and primary actions (clear verb + object rather than vague marketing slogans on Operate surfaces).
- Keep tabular figures (`font-variant-numeric: tabular-nums`) on metrics, benchmarks, timestamps, prices, and numeric tables.
- Preserve realistic domain data ranges during prototyping (avoid identical lorem-ipsum card heights that hide real wrapping and overflow behavior).

## 4. Verification Gate Before Commit

1. Visually inspect rendered `?variant=` candidates at both desktop (`1440px`) and narrow/mobile (`360–390px`) widths.
2. Verify console error freedom, contrast ratios (`ui-search.mjs --design-system`), and clean keyboard Tab traversal.
3. Run `node <proto-base>/scripts/validate-tokens.cjs --dir <target>` after implementation or extraction to catch hardcoded color/spacing regressions.
