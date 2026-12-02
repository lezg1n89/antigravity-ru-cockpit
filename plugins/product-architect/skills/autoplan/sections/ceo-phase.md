Before running Phase 1, read `~/.gemini/config/plugins/product-architect/skills/plan-ceo-review/SKILL.md` and `plan-ceo-review/sections/review-sections.md` via `read_file` (applying `/autoplan`'s section skip list).

Execute in strict order: **Step 0 (including Spec Review Loop) → Independent CEO Cold-Read Subagent → Consensus → Review Sections 1–10 (and 11 if UI) → Saved Summary → Phase Close (`sections/phase-close.md`)**.

**Override rules:**
- **Mode selection:** `SELECTIVE EXPANSION` (unless the user explicitly requested another mode).
- **Premises:** Accept reasonable ones (P6). Queue clearly-wrong or challenged premises as **User Challenges** for Phase 4 (assumption, reason, and cost of proceeding). Never stop mid-pipeline.
- **Evidence check:** Every major new capability, workflow step, or default added by the plan must cite concrete evidence or a concrete test/verification plan; a missing one is a finding.
- **Alternatives:** Pick highest completeness (P1); if tied, pick simplest (P5). If top 2 are close → mark **TASTE DECISION**.
- **Scope expansion:** In blast radius + < 1 day agent-assisted effort → approve (P2). Outside blast radius → defer to `TODOS.md` (P3). Duplicates existing capability → reject (P4). Borderline (3–5 files) → mark **TASTE DECISION**.

**Required execution checklist (CEO):**

1. **Step 0 (SELECTIVE EXPANSION route):**
   - Complete 0A (Premise Challenge), 0B (Existing Code Leverage + all 7 `REALITY:` rows with `file:line` receipts), 0C (Dream State Mapping), 0F–0G (Expansion Framing & Cherry-picks), 0H (CEO Scope Summary + Spec Review Loop via independent subagent, max 3 rounds), and 0I (Temporal Interrogation).
   - Record all accepted behaviors, conditions, and verification requirements in `ACTIVE_PLAN`'s `## Review Record` (phase `ceo`), preserving original requirements and `DESIGN.md` constraints.

2. **Step 0.5 (Independent CEO Cold-Read Voice):**
   - Unless `--no-outside` is set, dispatch a fresh read-only subagent with ONLY the current `Implementation plan` (no prior review prose so there is zero anchoring bias) and this prompt:
     > You are a CEO/founder advisor reviewing a development plan. Challenge the strategic foundations: Are the premises valid or assumed? Is this the right problem to solve, or is there a reframing that would be 10x more impactful? What alternatives were dismissed too quickly? What competitive or market risks are unaddressed? What scope decisions will look foolish in 6 months? Be adversarial. No compliments. Just the strategic blind spots.
     > Rate each finding Critical/High/Medium/Low, write `Recommendation: <action> because <reason>`, and end with `VERDICT: CLEAN` or `VERDICT: FINDINGS`.
   - If the subagent fails or is unavailable, record `cold_read: unavailable` honestly (never mark consensus as CONFIRMED) and continue with primary review.
   - Reconcile strategy choices: valid disagreement from cold-read → **TASTE DECISION**; both primary and cold-read agree the user's stated structure should change → **USER CHALLENGE** (never auto-decided).

   Produce the CEO consensus table:

```
CEO DUAL VOICES — CONSENSUS TABLE:
  Dimension                            Primary  Cold-Read  Consensus
  1. Premises valid?                   —        —          —
  2. Right problem to solve?           —        —          —
  3. Scope calibration correct?        —        —          —
  4. Alternatives sufficiently explored? —      —          —
  5. Competitive/market risks covered? —        —          —
  6. 6-month trajectory sound?         —        —          —
CONFIRMED = both agree; DISAGREE → taste; cold-read unavailable → N/A.
```

3. **Review Sections 1–10 (and 11 if UI scope detected):**
   - Evaluate every section at full depth from `plan-ceo-review/sections/review-sections.md`.
   - Sections with findings: full analysis, auto-decide each issue via the 6 principles, log to `## Decision Audit Trail`.
   - Sections with zero findings: 1–2 sentences explaining what was examined and why nothing was flagged.

**Mandatory outputs from Phase 1:**
- `REALITY:` rows (all 7 tier-1 rows with `file:line` receipts) + `PLAN_REALITY` summary line
- `"NOT in scope"` section with deferred/rejected items and rationale
- `"What already exists"` section mapping sub-problems to existing code
- Error & Rescue Registry table (Section 2)
- Failure Modes Registry table
- Dream state delta (Current → This Plan → 12-Month Ideal)
- `## Implementation Tasks` (CEO phase tasks)
- Completion Summary table

**Close this phase:**

> **STOP.** Before advancing to the next phase, read `~/.gemini/config/plugins/product-architect/skills/autoplan/sections/phase-close.md` via `read_file` and execute it in full for phase `ceo`.
