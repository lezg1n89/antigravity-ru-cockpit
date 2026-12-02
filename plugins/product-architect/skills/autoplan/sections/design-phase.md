Before running Phase 2, read `~/.gemini/config/plugins/product-architect/skills/plan-design-review/SKILL.md` and `plan-design-review/sections/review-sections.md` via `read_file` (applying `/autoplan`'s section skip list).

**Override rules:**
- Focus areas: all 7 design dimensions (P1)
- Structural issues (missing loading/empty/error states, broken visual hierarchy, accessibility gaps): auto-fix (P5)
- Aesthetic/taste issues: mark **TASTE DECISION**
- Design system alignment: auto-fix if `DESIGN.md` exists and fix is unambiguous
- Visual mockups: use Antigravity's **`generative_ui`** (grounded in `DESIGN.md` and `ui-ux-pro-max`, plus `image-generator` if artwork helps) when interactive mockups clarify layout or hierarchy.

**Step 0.5 (Independent Design Cold-Read Voice):**
- Unless `--no-outside` is set, dispatch a fresh read-only subagent with the current `Implementation plan`, `DESIGN.md` (if present), and a concise summary of CEO phase findings:
  > Evaluate this plan's UI/UX design decisions. Does the information hierarchy serve the user or the developer? Are interaction states (loading, empty, error, partial) specified or left to the implementer's imagination? Is the responsive strategy intentional or an afterthought? Are accessibility requirements (keyboard nav, contrast, touch targets) specified or aspirational? Does the plan describe specific UI decisions or generic AI-slop patterns? What design decisions will haunt the implementer if left ambiguous?
  > Apply the 7 Hard Rejection checks and 7 Litmus checks. Rate each finding Critical/High/Medium/Low, write `Recommendation: <action> because <reason>`, and end with `VERDICT: CLEAN` or `VERDICT: FINDINGS`.
- If the subagent is unavailable or fails, record `cold_read: unavailable` honestly and continue with the primary 7-pass review.
- Reconcile design choices: valid UX disagreement → **TASTE DECISION**; scope changes both voices agree on → **USER CHALLENGE** (never auto-decided).

**Required execution checklist (Design):**
1. **Step 0 (Design Scope):** Rate initial design completeness `0–10`. Check `DESIGN.md`. Map existing UI patterns in the codebase.
2. **Step 0.5 (Cold-Read & Litmus Scorecard):** Present cold-read findings and produce the 7-check Design Litmus Scorecard from `plan-design-review`.
3. **Passes 1–7:** Run every pass from `plan-design-review/sections/review-sections.md` (Information Architecture, Interaction States, User Journey & Emotional Arc, AI Slop Risk, Design System Alignment, Responsive & Accessibility, Unresolved Design Decisions). Rate Passes 1–6 before and after auto-fixes (`0–10`), auto-decide each issue via the 6 principles, log every decision in `## Decision Audit Trail`, and append design tasks to `## Implementation Tasks`.

**Mandatory outputs from Phase 2:**
- Scores for all 6 rated passes (`before → after`) + Pass 7 decision register
- Design Litmus Scorecard
- `"NOT in scope"` & `"What already exists"` design notes
- `## Implementation Tasks` (Design phase tasks)
- Design Completion Summary (overall score = lowest of Passes 1–6)

**Close this phase:**

> **STOP.** Before advancing to the next phase, read `~/.gemini/config/plugins/product-architect/skills/autoplan/sections/phase-close.md` via `read_file` and execute it in full for phase `design`.
