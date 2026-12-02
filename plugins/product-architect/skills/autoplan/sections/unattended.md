## Unattended Profile

When `/autoplan` runs non-interactively (e.g. orchestrated by a coordinator or background workflow):

1. Follow `autoplan/DRIVER.md` and `autoplan/SKILL.md` in strict phase order (`ceo → design (if UI) → dx (if DX) → eng`), reading actual plan and code files via `read_file` rather than summarizing from memory.
2. Auto-decide **Mechanical** and provisional **Taste** items via the 6 Decision Principles and log every decision in `ACTIVE_PLAN`'s `## Decision Audit Trail`.
3. **Never self-approve the Phase 4 Final Approval Gate:** stop cleanly at `gate_pending`, persist the full amended `ACTIVE_PLAN` (in `docs/tz/` or `docs/ft/`), and surface the concise one-page owner brief (including all `uc<n>` User Challenges, `d<n>` Taste choices, and aggregated `## Implementation Tasks`) so the owner can reply explicitly (`rec`, `as-is`, or specific overrides).
4. Once the owner approves, write the terminal `## PLAN REVIEW REPORT` at EOF of `ACTIVE_PLAN`, verify via `read_file`, and record the final decisions in `<ProjectRoot>/DECISIONS.md`.
