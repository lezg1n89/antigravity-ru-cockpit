## Visual Design Exploration (Antigravity Native Flow)

If the chosen approach involves user-facing UI (screens, pages, forms, dashboards, or interactive elements), explore and validate the visual direction using native Antigravity tools:
- **`ui-ux-pro-max`** — local design-system, typography, color palette, and UX pattern discovery.
- **`generative_ui`** — live interactive HTML/CSS/SVG mockups and side-by-side comparison boards rendered inline in chat or as standalone artifacts.
- **`image-generator`** (subagent) — bespoke visual concepts, illustrations, or hero assets when photographic/artistic imagery is needed.
- **`browser`** (subagent) — live rendering and screenshot verification when testing an HTML prototype in a real viewport.

If the idea is backend-only, infrastructure, or has no UI component — skip this section silently.

### Step 1: Gather design context

1. Check if `DESIGN.md` exists in `<ProjectRoot>`. If it does, read it via `read_file` for design system constraints (colors, typography, spacing, component patterns) and respect them.
2. If no `DESIGN.md` exists, consult `ui-ux-pro-max` (or propose 2–3 distinct visual directions) to avoid generic AI defaults.
3. Apply core design principles:
   - **Information hierarchy** — what does the user see first, second, third?
   - **Interaction states** — loading, empty, error, success, partial.
   - **Edge case paranoia** — what if the name is 47 chars? Zero results? Network fails?
   - **Subtraction default** — "as little design as possible" (Rams). Every element earns its pixels.
   - **Design for trust** — every interface element builds or erodes user trust.
4. **Anti-cliché rule:** Do not fall back on overused defaults: cream ground + high-contrast serif + terracotta accent; near-black + single neon accent + glowing edges; italic accent words inside headlines; numbered `01 / 02 / 03` section labels; tiny tracked monospace labels; pill-shaped buttons everywhere.

### Step 2: Generate 2–3 visual variants (or rough wireframe)

Choose the lightest format that answers the user's layout question:
- **Interactive UI comparison / clickable mockup (`generative_ui`):** Build a self-contained interactive HTML widget (inline CSS, realistic domain content — never "Lorem ipsum", 1–3 core states/screens, HTML comments explaining layout decisions) showing 2–3 distinct layout/style variants side by side or via tabs so the user can compare them immediately.
- **Visual concept / illustration (`image-generator`):** When high-craft artwork, brand imagery, or visual moodboards add clarity, invoke `image-generator` and present the resulting visuals alongside the layout structure.
- **Rough wireframe mode (when layout clarity beats polish):** Use neutral grayscale, system fonts, thin gray borders, and clear spacing to test hierarchy before styling.

### Step 3: Render, inspect & iterate

1. Present the live `generative_ui` mockup (or verify a saved HTML prototype via the `browser` subagent at desktop `1280px` and mobile `390px` viewports if needed).
2. Ask via `ask_question`: `"Which direction feels right (A / B / C), or what would you like to remix or adjust?"`
3. Iterate until the user approves a direction or says "good enough".

### Step 4: Save the approved choice

- Save approved HTML prototypes or reference notes under `<ProjectRoot>/docs/ft/` (or `<ProjectRoot>/docs/designs/` if used in the project) and record chosen visual constraints (palette, typography, layout thesis, rejected directions) in `DESIGN.md` and `DECISIONS.md`.
- Reference the saved artifact path in the design doc's **Recommended Approach** section.

### Step 5: Independent design critique (optional)

After the visual direction is drafted, optionally offer via `ask_question`:
> "Want an independent design critique and alternative aesthetic direction from a fresh subagent?"
> - A) Yes — get an independent design perspective
> - B) No — proceed to Phase 4.5

If A, dispatch a fresh read-only subagent with the approved approach and prototype summary asking for:
1. A one-sentence visual thesis (mood, material, energy) and content plan (hero → support → detail → CTA).
2. Two concrete interaction ideas that elevate the feel.
3. Specific typography, hex colors, and spacing values — explicitly avoiding the anti-cliché defaults listed in Step 1.
4. Ending with `Recommendation: <direction> because <product-specific reason>`.

Present the subagent's perspective verbatim under `INDEPENDENT DESIGN DIRECTION:`, synthesize what to adopt or keep, and continue to Phase 4.5. (If unavailable, skip non-blockingly.)
