## CEO-only run (`--ceo-only`)

This profile governs the entire run and overrides the multi-phase skeleton. The run reviews the plan from the CEO/founder perspective; it never self-approves the plan.

- **Zero mid-run questions:** Do not call `ask_question` mid-pipeline or pause waiting for replies. Each mechanical/taste decision takes its `(recommended)` option or follows the 6 Decision Principles; destructive or irreversible options take the conservative choice. Log every decision as a row in `## Decision Audit Trail`.
- **Scope:** Run Phase 0, Phase 0.5, and Phase 1 (CEO) only. Announce `"Phases 2, 2.5, 3 and 4 skipped (CEO-only run)"` and record it in `ACTIVE_PLAN`. With `--no-outside`, skip the independent cold-read subagent and record `cold_read_status: disabled (--no-outside)`.
- **Mode:** Determine the review mode via `plan-ceo-review` Step 0E's rule (an explicit mode in the user's request wins; otherwise infer from planned scope) and print verbatim:
  `Mode: <selected mode> (CEO-only); approved decisions: <rows or none>. <Application and rationale>.`
- **Never auto-applied:** User Challenges (keep the user's stated direction and list each challenge clearly in the output).
- **Skipped and recorded as `skipped (ceo-only)`:** `/office-hours` prerequisite offer, Next Steps chaining, and automatic repo promotion.
- **Output:** After Phase 1 closes, save `<ProjectRoot>/docs/ft/ceo-review-<slug>.md` (or update `ACTIVE_PLAN`) containing:
  - `# CEO-only review: <plan title>` + mode, cold-read status, and `Status: Not approved`
  - `## User challenges (direction kept)` (plan says, proposal, why, cost if wrong)
  - `## Scope added`
  - `## Conservative choices`
  - `## Findings` (severity, section, fix, disposition)
  - `## Decision Audit Trail`
- Present the CEO Completion Summary and the saved file path directly in chat.
