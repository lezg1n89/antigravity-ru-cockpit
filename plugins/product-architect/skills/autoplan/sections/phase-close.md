Read this section afresh whenever the current phase's review work finishes (`ceo`, `design`, `dx`, or `eng`).

1. **Verify phase completeness:**
   - Confirm all required sections, registries, diagrams, `## Implementation Tasks`, and cold-read review results for this phase are complete.
   - Never count an unavailable or skipped cold-read as a clean/confirmed voice.

2. **Reconcile accepted requirements in `ACTIVE_PLAN`:**
   - Record every accepted behavior, condition, test requirement, and constraint in this phase's `## Review Record` accepted-obligations block.
   - Keep **Taste** decisions labeled as provisional (`d<n>`) and **User Challenges** (`uc<n>`) queued without altering the user's stated direction until Phase 4 approval.
   - Ensure every auto-decision has a row in `## Decision Audit Trail`.

3. **Full read-back verification (`read_file`):**
   - Read back the updated `ACTIVE_PLAN` via `read_file` to verify that all accepted decisions, source requirements, `DESIGN.md` constraints, and required phase outputs were preserved cleanly with no accidental overwrites or contradictions.
   - Fix any discrepancy before announcing completion.

4. **Publish the concise phase completion announcement in chat:**
   Send this visible progress update (do NOT pause or wait for user confirmation between phases — continue immediately to the next phase):

```markdown
**Phase <N> (<PHASE>) complete.**
[DX only: DX overall: <score>/10. TTHW: <observed> min → <target> min.]
Independent cold-read: <completed: N findings | unavailable | disabled>.
Consensus: <X/Y confirmed; Z disagreements → Phase 4 gate | N/A (cold-read unavailable)>.
Passing to <next applicable phase | Phase 4 Final Approval Gate>.
```

5. **Advance to the next phase** in strict order (`ceo → design (if UI) → dx (if DX) → eng → Phase 4 Final Approval Gate`).
