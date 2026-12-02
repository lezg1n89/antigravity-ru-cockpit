# /autoplan driver: orchestrating multi-phase reviews from a parent agent

Read this guide alongside `autoplan/SKILL.md` when a parent agent orchestrates a structured `/autoplan` pipeline across independent subagent reviewers (interactive or unattended).

## Phases and scope

Strict order: **ceo → design → dx → eng**.
- **Design** runs only with detected UI scope (rendered UI files, screens, visual states, or `DESIGN.md` changes).
- **DX** runs only with detected developer-facing scope (CLI, SDK, API, plugin, or AI-agent tooling).
- **Eng** ALWAYS runs LAST, auditing the final amended plan after all upstream changes.
- **Docs-only plans:** run CEO + Eng (skip Design and DX).
- **Bug fixes (`--kind fix`):** skip full `/autoplan` unless architecture/scope is changing; require a minimal reproduction or failing test first (TDD).

## Orchestration loop

1. **Prepare phase snapshot:** Read the current `ACTIVE_PLAN` (`docs/tz/` or `docs/ft/`), `DESIGN.md`, and `DECISIONS.md`. Keep the plan under review separate from prior review prose so cold-read subagents evaluate the actual specification without anchoring.
2. **Dispatch independent cold-read subagent(s):**
   - Spawn a fresh read-only subagent for the active phase with the phase prompt and plan text.
   - Require structured findings ending with a `findings` JSONL block (`id`, `severity` in `Critical | High | Medium | Low | Informational`, `title`, `file`, `line`, `fix`, plus optional `changes`, `user_challenge`, `urgent`) and a `VERDICT: CLEAN` or `VERDICT: FINDINGS` line.
   - Await completion before advancing; never drop or fabricate a missing review. If a subagent fails or times out, mark cold-read coverage as `unavailable` (never `clean`) and proceed with the primary review pass.
3. **Reconcile & close phase (`sections/phase-close.md`):**
   - Classify each finding as **Mechanical**, **Taste**, or **User Challenge** using the 6 Decision Principles.
   - Never auto-decide a **User Challenge** (changes contradicting the user's explicit stated direction). Queue it for Phase 4.
   - Apply mechanical & provisional taste amendments to `ACTIVE_PLAN`, append rows to `## Decision Audit Trail`, verify `ACTIVE_PLAN` via `read_file`, and post the concise phase completion announcement.
4. **Final Approval Gate (Phase 4):**
   - Aggregate `## Implementation Tasks` across all completed phases (`sections/tasks-aggregator.md`), deduplicated and ordered `P1 → P2 → P3`.
   - Present the concise one-page owner brief (URGENT items, Plan Summary, User Challenges `uc<n>`, Taste Choices `d<n>`, Review Scores, Cross-Phase Themes, Deferred items, Implementation Tasks).
   - **Never self-approve the gate in unattended mode:** wait for explicit owner confirmation (`rec`, `as-is`, or specific `<id><option>` overrides).
5. **Revisions & rounds:**
   - Apply owner-approved overrides; re-run only affected phases (always ending with Eng). Cap revision loops at 2–3 rounds; escalate persistent High/Critical disagreements explicitly rather than looping indefinitely.
   - On final approval, write the terminal `## PLAN REVIEW REPORT` at EOF of `ACTIVE_PLAN` and record the durable summary in `DECISIONS.md`.

## Lane / Multi-Agent Coordination Rules

- **Isolated worktrees:** Each worker operates strictly in its assigned worktree/branch and never modifies another lane's files or force-pushes.
- **Behavior-change notices:** List any user-visible behavior change outside the plan's original items explicitly under `## Behavior changes` (file, old behavior, new behavior) before review.
- **Decision trail:** Keep accepted and rejected decisions with evidence (`file:line` pointers) in `DECISIONS.md` and `ACTIVE_PLAN`'s `## Decision Audit Trail`.
- **Clean handoff:** Report identifiers first (branch, commit SHA, test verification summary, updated file paths, unresolved items or `None`).
