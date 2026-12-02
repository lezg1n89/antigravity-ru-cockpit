## Implementation Tasks Aggregator

Before rendering the Phase 4 Final Approval Gate brief, aggregate all per-phase `## Implementation Tasks` sections written during this `/autoplan` run (from `ACTIVE_PLAN` and any phase docs in `docs/ft/` / `docs/tz/`):

1. **Collect tasks across all completed phases** in order: `ceo` → `design` → `dx` → `eng`.
2. **Deduplicate exact matches** on `(component, sorted files, title)`:
   - Keep the highest priority (`P1` > `P2` > `P3`).
   - On equal priority, keep the earlier phase's entry and merge any extra verification notes or file paths.
   - Flag near-duplicates briefly so the owner can see cross-phase overlap.
3. **Sort the unified list:**
   - Primary sort: priority (`P1` ship blockers → `P2` same-branch → `P3` follow-up TODOs).
   - Secondary sort: phase order (`ceo` → `design` → `dx` → `eng`), then task number.
4. **Render the unified Markdown list** for the Phase 4 Gate's `### Implementation Tasks (aggregated across phases)` section:

```markdown
- [ ] **T1 (P1, human: ~2h / agent: ~15min) — <component>** — <imperative title>
  - Surfaced by: <phase> — <source finding>
  - Files: <comma-separated paths>
  - Verify: <concrete test command or check>
```

If no actionable tasks were emitted by any phase, render:
`_No actionable implementation tasks emitted from completed review phases._`
