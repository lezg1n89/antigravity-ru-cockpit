## Phase 2.5: Developer Experience (DX) Review

Run this phase ONLY when developer-facing scope was detected in Phase 0 (CLI, SDK, API, plugin, or AI-agent tooling).

**Override rules:**
- Mode selection: `DX POLISH`
- Persona: infer from `README.md` / `docs/ft/` / `docs/tz/`, pick the most common developer/agent persona (P6)
- Competitive benchmark: run read-only sanitized queries via `search_web` (and `browser` subagent if inspecting public developer docs); fall back to built-in benchmarks if search is unavailable (P1)
- Magical moment: pick the lowest-effort delivery vehicle that hits the target Time-to-Hello-World (TTHW) (P5)
- Getting started friction: optimize aggressively toward fewer steps (< 5 minutes) (P5)
- Error message quality: require actionable, agent-ready errors (what failed, why, exact fix, recovery command, error code, no leaked secrets) (P1)
- API/CLI naming: consistency beats cleverness (P5)
- DX taste decisions (opinionated defaults vs configurability): mark **TASTE DECISION**

**Step 0.5 (Independent DX Cold-Read Voice):**
- Unless `--no-outside` is set, dispatch a fresh read-only subagent with the current `Implementation plan` and summaries from CEO (and Design if run):
  > You are a developer who has never seen this product. Evaluate this plan's developer experience:
  > 1. Time to Hello World (TTHW): how many steps from zero to working? Target is under 5 minutes.
  > 2. Errors: are error messages actionable and agent-ready (what, fix, recovery, code, context, redaction)?
  > 3. API/CLI design: are names guessable? Are defaults sensible and consistent?
  > 4. Docs: can a developer find what they need in under 2 minutes with copy-paste-complete examples?
  > 5. Upgrade path: can developers upgrade safely (migration guides, deprecation warnings, rollback)?
  > Be adversarial. Compare against best-in-class tools. Rate each finding Critical/High/Medium/Low, write `Recommendation: <action> because <reason>`, and end with `VERDICT: CLEAN` or `VERDICT: FINDINGS`.
- If the subagent is unavailable, record `cold_read: unavailable` honestly and proceed with primary DX evaluation.
- Reconcile DX choices: valid developer-empathy disagreement → **TASTE DECISION**; scope changes both voices agree on → **USER CHALLENGE** (never auto-decided).

**Required execution checklist (DX):**

1. **Step 0 (DX Investigation):** Detect product type, define developer persona, write a short first-person developer empathy narrative, run competitive TTHW benchmark (`search_web`), define TTHW target, and trace the 6-stage developer journey (Discover → Install → Configure → First Success → Debug Error → Upgrade).
2. **Step 0.5 (DX Consensus Table):**

```
DX DUAL VOICES — CONSENSUS TABLE:
  Dimension                            Primary  Cold-Read  Consensus
  1. Getting started < 5 min?          —        —          —
  2. API/CLI naming guessable?         —        —          —
  3. Error messages actionable?        —        —          —
  4. Docs findable & complete?         —        —          —
  5. Upgrade path safe?                —        —          —
  6. Dev environment friction-free?    —        —          —
CONFIRMED = both agree; DISAGREE → taste; cold-read unavailable → N/A.
```

3. **8 DX Dimensions (rate each `0–10` before and after auto-fixes):**
   1. Discoverability & First Impression
   2. Installation & Setup Friction (Windows 11 / cross-platform cleanliness)
   3. Time-to-Hello-World (TTHW)
   4. API / CLI Ergonomics & Naming Consistency
   5. Error Messages & Debuggability
   6. Documentation & Copy-Paste Examples
   7. Testing, Local Dev Loop & Observability
   8. Versioning, Upgrades & Backward Compatibility
   Auto-decide each issue via the 6 principles, log in `## Decision Audit Trail`, and append DX tasks to `## Implementation Tasks`.

**Mandatory outputs from Phase 2.5:**
- 6-stage Developer Journey Map
- First-person Developer Empathy Narrative
- DX Scorecard with all 8 dimension scores (`before → after`)
- DX Implementation Checklist & TTHW assessment (`current → target`)

**Close this phase:**

> **STOP.** Before advancing to Phase 3 (Eng), read `~/.gemini/config/plugins/product-architect/skills/autoplan/sections/phase-close.md` via `read_file` and execute it in full for phase `dx`.
