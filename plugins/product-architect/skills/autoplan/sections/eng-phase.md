## Phase 3: Engineering Review (ALWAYS RUNS, ALWAYS LAST)

Engineering review ALWAYS runs last so it audits the final amended plan after all CEO, Design, and DX changes.

**Override rules:**
- Scope challenge: never silently reduce accepted scope (P2)
- Architecture choices: explicit over clever (P5). Valid cold-read disagreement → **TASTE DECISION**. Scope/direction changes both voices agree on → **USER CHALLENGE** (never auto-decided).
- Tests & evals: cover every new codepath, failure path, and edge case (P1)
- Test plan artifact: write the test plan directly into `ACTIVE_PLAN` (or `<ProjectRoot>/docs/tz/test-plan-<feature-slug>.md`)
- `TODOS.md`: collect every prior phase's deferred items cleanly (Eng runs last).

**Step 0.5 (Independent Engineering Cold-Read Voice):**
- Unless `--no-outside` is set, dispatch a fresh read-only subagent with the current `Implementation plan` and concise summaries from prior phases (CEO, Design, DX):
  > Review this plan for architectural issues, missing edge cases, concurrency/ordering bugs, security holes, test gaps, and hidden complexity. Be adversarial. No compliments.
  > Rate each finding Critical/High/Medium/Low, write `Recommendation: <action> because <reason>`, and end with `VERDICT: CLEAN` or `VERDICT: FINDINGS`.
- If the subagent is unavailable, record `cold_read: unavailable` honestly and continue with primary engineering review.

**Required execution checklist (Eng):**

1. **Step 0 (Scope & Code Reality Check):**
   - Read actual code files referenced by the plan via `read_file`. Map each sub-problem to existing helpers/patterns to avoid duplication.
   - Run complexity check and produce `REALITY:` rows with concrete `file:line` receipts (and `PLAN_REALITY` summary line).

2. **Step 0.5 (Eng Consensus Table):**

```
ENG DUAL VOICES — CONSENSUS TABLE:
  Dimension                            Primary  Cold-Read  Consensus
  1. Architecture sound?               —        —          —
  2. Test coverage sufficient?         —        —          —
  3. Perf risks + budget/bench named?  —        —          —
  4. Security threats covered?         —        —          —
  5. Error paths handled?              —        —          —
  6. Deployment risk manageable?       —        —          —
CONFIRMED = both agree; DISAGREE → taste; cold-read unavailable → N/A.
```

3. **Section 1 (Architecture & Security):**
   - Produce an ASCII dependency/architecture diagram showing new components and their boundaries with existing ones.
   - Evaluate coupling, single points of failure, input validation, auth/permission boundaries, secret hygiene, and rollback posture.

4. **Section 2 (Code Quality & Failure Modes):**
   - Identify DRY violations, naming issues, error-handling gaps, and unnecessary abstractions citing concrete `file:line` references.
   - Produce the **Failure Modes Registry** (`CODEPATH | FAILURE MODE | RESCUED? | TEST? | USER SEES? | LOGGED?`) flagging any silent unrescued untested path as **CRITICAL GAP**.

5. **Section 3 (Test Review — NEVER SKIP OR COMPRESS):**
   - Read actual affected files/diffs — never summarize from memory.
   - Build a complete **codepath-to-test diagram**: every new UX flow, data flow, codepath, async/concurrency boundary, and error/rescue branch.
   - Specify test type (Unit / Integration / E2E), happy path, failure path, and edge-case tests (nil, empty, boundary, Windows paths/encoding).
   - Write the concrete test plan into `ACTIVE_PLAN` (or `<ProjectRoot>/docs/tz/test-plan-<feature-slug>.md`).

6. **Section 4 (Performance & Operations):**
   - Evaluate N+1 queries, memory ceilings, I/O bottlenecks, caching, logging/observability, and slow paths; any hot path without a budget or benchmark plan is a finding.

Auto-decide each mechanical/taste finding via the 6 principles, log in `## Decision Audit Trail`, and append engineering tasks to `## Implementation Tasks`.

**Mandatory outputs from Phase 3:**
- `REALITY:` rows with `file:line` receipts + `PLAN_REALITY` summary
- `"NOT in scope"` section
- `"What already exists"` section
- Architecture ASCII diagram (Section 1)
- Codepath-to-test diagram + concrete test plan (Section 3)
- Failure Modes Registry with critical gap flags
- `## Implementation Tasks` (Eng phase tasks)
- Engineering Completion Summary + consolidated `TODOS.md` deferrals

**Close this phase:**

> **STOP.** Before proceeding to Phase 4 (Final Approval Gate), read `~/.gemini/config/plugins/product-architect/skills/autoplan/sections/phase-close.md` via `read_file` and execute it in full for phase `eng`.
