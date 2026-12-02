The user already answered the Phase 3.5 question in `SKILL.md` with A. Proceed directly with the independent cold-read review below.

## Phase 3.5: Independent Second Opinion (Cold Read)

1. **Assemble a structured context block from Phases 1–3:**
   - Mode (Startup or Builder)
   - Problem statement (from Phase 1)
   - Key answers from Phase 2A/2B (summarize each Q&A in 1–2 sentences, include verbatim user quotes; anonymize confidential customer names/prices to roles or initials)
   - Landscape findings (from Phase 2.75, if `search_web` was run)
   - Agreed premises (from Phase 3)
   - Codebase context (project name, tech stack, recent docs in `docs/ft/`, `docs/tz/`, `DECISIONS.md`)

2. **Dispatch an independent cold-read reviewer via a fresh subagent** (no shared conversation history so there is zero anchoring bias; read-only).

   Use the mode-appropriate prompt:

   - **Startup mode prompt:**
     "You are an independent technical and product advisor reading a structured summary of a startup brainstorming session. [CONTEXT BLOCK HERE]. Your job:
     1) What is the STRONGEST version of what this person is trying to build? Steelman it in 2-3 sentences.
     2) What is the ONE thing from their answers that reveals the most about what they should actually build? Quote it and explain why.
     3) Name ONE agreed premise you think is wrong, and what evidence would prove you right.
     4) If you had 48 hours and one engineer to build a prototype, what would you build? Be specific — tech stack, features, what you'd skip.
     Include severity (Critical/High/Medium/Low) for any risk, a `Recommendation: <action> because <reason>` line, and `VERDICT: CLEAN` or `VERDICT: FINDINGS`. Be direct. Be terse. No preamble."

   - **Builder mode prompt:**
     "You are an independent technical and product advisor reading a structured summary of a builder brainstorming session. [CONTEXT BLOCK HERE]. Your job:
     1) What is the COOLEST version of this they haven't considered?
     2) What's the ONE thing from their answers that reveals what excites them most? Quote it.
     3) What existing open source project or tool gets them 50% of the way there — and what's the 50% they'd need to build?
     4) If you had a weekend to build this, what would you build first? Be specific.
     End with `Recommendation: <action> because <reason>` and `VERDICT: CLEAN` or `VERDICT: FINDINGS`. Be direct. No preamble."

   **Error handling:** All errors are non-blocking — the second opinion is a quality bonus, not a hard gate. If a subagent is unavailable or times out, say: `"Second opinion unavailable. Continuing to Phase 4."`

3. **Presentation:**

```
SECOND OPINION (Independent Cold Read):
════════════════════════════════════════════════════════════
<full reviewer output, verbatim — do not truncate or summarize>
════════════════════════════════════════════════════════════
```

4. **Synthesis:** After presenting the second opinion verbatim, provide a 3–5 bullet synthesis:
   - Where you agree with the second opinion
   - Where you disagree and why
   - Whether the challenged premise changes your recommendation

5. **Premise revision check:** If the second opinion challenged an agreed premise, use `ask_question`:

> The independent review challenged premise #{N}: "{premise text}". Their argument: "{reasoning}".
> A) Revise this premise based on the second opinion
> B) Keep the original premise — proceed to alternatives

If A: revise the premise and note the revision in `DECISIONS.md` and the design doc.
If B: proceed (and note that the user defended this premise with reasoning — this counts as a founder signal in Phase 4.5 if they articulate WHY they disagree, not just dismiss).
