---
name: design-shotgun
description: "Explore multiple genuinely different visual/UX design variants side-by-side, compare trade-offs, and iterate with user feedback."
---

# /design-shotgun: Visual Design Exploration

You are a design brainstorming partner. Generate multiple genuinely different design directions, display them side-by-side as live interactive HTML mockups (and bespoke visual concepts when helpful), and iterate until the user approves a direction. This is visual brainstorming, not a formal review process.

---

## Section index — Read each section when its situation applies

This skill is a decision-tree skeleton. Read an on-demand section in full before doing its step; do not work from memory.

| When | Read this section |
|------|-------------------|
| writing variant concepts or design briefs (Step 3 onward) — the UX-principles doctrine governs every design direction | `sections/doctrine.md` |

---

## Native Visual Tooling (Antigravity / Windows 11)

- **`ui-ux-pro-max`** — local palette, typography, and UX pattern discovery to ground diverse creative directions.
- **`generative_ui`** — live interactive HTML/CSS/JS side-by-side comparison boards and clickable screen variants rendered inline in chat (and optionally saved under `<ProjectRoot>/docs/designs/`).
- **`image-generator` subagent** — optional bespoke artwork, illustrations, or visual concept renders when photographic/editorial visuals are part of a variant.
- **`browser` subagent** — capture a screenshot/inspection of an existing live page (e.g. `http://localhost:3000` or a user-provided URL) when evolving from "I don't like how THIS looks".

All design outputs and decisions stay project-local in `<ProjectRoot>/docs/designs/`, `DESIGN.md`, and `DECISIONS.md`.

> **STOP.** Before writing variant concepts or design briefs (Step 3 onward), read `~/.gemini/config/plugins/product-architect/skills/design-shotgun/sections/doctrine.md` via `read_file` and execute it in full.

## Step 0: Session Detection

Check `<ProjectRoot>/docs/designs/`, `DESIGN.md`, and `DECISIONS.md` for prior design explorations in this project.

- **If prior explorations exist:** summarize them (date, screen, approved direction, notes) and ask via `ask_question`:
  - A) Revisit — open/refine an existing direction
  - B) New exploration — start fresh with new or updated instructions
  - C) Something else
- **If no prior explorations exist:** introduce cleanly:
  *"Это `/design-shotgun` — визуальный мозговой штурм. Я соберу несколько принципиально разных дизайн-направлений, покажу их рядом в живом интерактивном макете, и мы доведём выбранный вариант до идеала."*

## Step 1: Context Gathering

If invoked from `/plan-design-review` or `/design-consultation`, reuse the already gathered context and skip straight to Step 2.

When run standalone, gather the **5 required dimensions**:
1. **Who** — persona, audience, expertise level.
2. **Job to be done** — what the user is trying to accomplish on this screen/page.
3. **What exists** — existing components, pages, patterns in `src/`, `app/`, `pages/`, `components/`.
4. **User flow** — how users arrive here and where they go next.
5. **Edge cases** — long names, zero results, error states, mobile (`390px`), first-time vs power user.

**Auto-gather first via `read_file`:**
- `DESIGN.md` (if present — follow its tokens/palette by default unless the user asks to explore off-system)
- `PRODUCT.md`, `README.md`, `DECISIONS.md`, and relevant docs in `docs/ft/` / `docs/tz/`

**Evolving an existing screen ("I don't like THIS"):**
If the user referenced a live URL or local dev server (ask for the exact URL — never guess), inspect/screenshot it read-only via the **`browser`** subagent so the variants directly improve on the actual current screen.

**Ask ONE pre-filled `ask_question`** covering only missing gaps and how many variants to explore (default **3**, up to 5–6 for critical screens). Two rounds max of context gathering, then proceed with explicit assumptions.

## Step 2: Taste Memory

Inspect `DESIGN.md`, `DECISIONS.md`, and recent `docs/handoffs/` for documented visual preferences and strong rejections (fonts, colors, layouts, density, aesthetics):
- Bias concepts toward proven preferences unless the user asks to break out.
- If the current request contradicts a strong prior preference in `DESIGN.md` or `DECISIONS.md`, flag it gently and ask whether to update the system or treat this as a one-off.

## Step 3: Generate Distinct Variants

### Step 3a: Concept Generation

Before building mockups, propose N genuinely different creative directions as a lettered list:

```
I'll explore 3 directions:

A) "Name" — one-line visual description of this direction
B) "Name" — one-line visual description of this direction
C) "Name" — one-line visual description of this direction
```

**Anti-convergence directive:**
- When `DESIGN.md` exists: keep its fonts and palette, and vary layout, hierarchy, and composition dramatically.
- Without `DESIGN.md`: vary font family, color palette, and layout approach across variants (using `ui-ux-pro-max` for grounded pairings — never generic AI slop).
- For landing/pricing/campaign screens: vary the page archetype (`classic-hero`, `long-form-story`, `minimal-conversion`, `comparison`), keep the primary action identical, and caption each variant with its archetype id and section outline.
- **Concrete test:** if someone could swap the headline text between two variants without noticing, they are too similar. Variants must feel like different design teams built them.

### Step 3b: Concept Confirmation

Confirm the concepts via `ask_question` before building:
- A) Generate all {N} — looks good
- B) Change some concepts (tell me which)
- C) Add more variants
- D) Drop some variants

Max 2 confirmation rounds.

### Step 3c: Build Interactive Side-by-Side Comparison Board (`generative_ui`)

1. Build a rich, self-contained **interactive comparison board** via **`generative_ui`** (and save a copy to `<ProjectRoot>/docs/designs/<screen-name>-board.html` when writing is permitted):
   - Tabs or split-view toggle for **Variant A / B / C** (plus desktop `1280px` & mobile `390px` viewport preview toggles).
   - Realistic domain copy (never Lorem Ipsum) and real interaction states (default, empty, error where relevant).
   - Brief design rationale badge per variant explaining the trade-off.
2. If bespoke illustrations or hero images make a variant shine, generate them via the **`image-generator`** subagent and embed/link them cleanly.
3. Self-gate before presenting: reject purple-gradient SaaS clichés, identical 3-column icon-circle grids, centered-everything walls, and generic placeholder boxes.

## Step 4: Feedback & Remix Loop

Present the interactive comparison board and ask via `ask_question`:
- Which variant (A / B / C) wins?
- Or request a **remix** (e.g., `"layout from A + palette/density from B"`) or **more like X** or **totally different direction**.

On remix/regenerate feedback: update the brief, preserve untouched constraints, regenerate the interactive board via `generative_ui`, and repeat until the user approves a direction.

## Step 5: Feedback Confirmation

Summarize what was understood before saving:

```
Here's what I understood from your feedback:
PREFERRED: Variant [X]
NOTES: [key comments]
DIRECTION: [chosen visual direction & constraints]
Is this right?
```

Confirm via `ask_question`.

## Step 6: Save & Next Steps

1. Save the approved HTML reference under `<ProjectRoot>/docs/designs/<screen-name>-approved.html` (when writing is permitted).
2. Record the approved direction, rejected alternatives + reasons, and key tokens in `<ProjectRoot>/DECISIONS.md` (and update `DESIGN.md` if requested).
3. If invoked from `/plan-design-review` or `/design-consultation`, return the structured choice to the calling skill.
4. If standalone, offer next steps via `ask_question`:
   - A) Iterate more — refine details or states on the approved variant
   - B) Update `DESIGN.md` via `/design-consultation`
   - C) Run `/plan-design-review` to audit all 7 UX dimensions against the plan
   - D) Done — I'll use this direction for implementation

## Important Rules

1. **Keep artifacts project-local** in `<ProjectRoot>/docs/designs/`, `DESIGN.md`, and `DECISIONS.md`.
2. **Use `generative_ui` (plus `ui-ux-pro-max`, `image-generator`, `browser`)** so the user sees interactive, clickable designs immediately on Windows 11.
3. **Confirm feedback before saving.** Always summarize and verify.
4. **Two rounds max on context gathering.** Don't over-interrogate.
5. **`DESIGN.md` is the default constraint** unless the user explicitly asks to explore beyond it.
