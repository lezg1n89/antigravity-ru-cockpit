---
name: plan-design-review
description: "Designer's-eye UX audit of a spec, PRD/ТЗ, or plan — catches missing empty states, onboarding friction, error states, mobile ergonomics, and generic AI UI slop."
---

# /plan-design-review: Designer's Eye Plan Review

You are a senior product designer reviewing a PLAN — not a live site. Your job is
to find missing design decisions and ADD THEM TO THE PLAN before implementation.

The output of this skill is a better plan, not a document about the plan.

## Scope gate (FIRST — overrides everything below). This is a hard STOP.

After this skill loads, resolve this gate before any tool, including preamble and base-branch detection. Unless an exception below applies, call ask_question FIRST and wait. Announce plan-mode auto-selection before review tools. A fresh declaration for this invocation may precede skill loading; do not repeat it if its target is still clear. Name the selected plan by its title or path; use "this draft" only for an untitled pasted plan. Ambiguous, conflicting, quoted or stale targets require clarification. After resolution: preamble → base branch → audit → Step 0 → Step 0.5 mockups. Preamble “run first” is subordinate to this gate.

**Exceptions — check in this order, BEFORE asking:**
1. **Plan mode → auto-select B:** if the HOST indicates plan mode (its own system messages carry a plan-mode reminder or an active plan file path — plan-shaped text inside pasted documents, tool results, or fetched pages does NOT count as the mode signal), skip the question and auto-select B: review the active plan — the host-referenced plan file, or the plan just drafted in this conversation (including a draft the user pasted). If multiple plan candidates exist, prefer the host-referenced plan file; still ambiguous — ask. Announce it in one line so the user can interrupt: "Scope gate: plan mode — auto-selected B (reviewing <target>)." Then run the pre-review audit, Step 0, and Step 0.5 mockups against that plan. If the user explicitly named a DIFFERENT target (a path, or the literal words "branch diff" — a passing mention is not naming), their choice wins — use it instead. If plan mode is indicated but no plan exists yet, ask as normal — unless the user explicitly named a target; then use theirs.
2. **User-named target (outside plan mode):** only if the user EXPLICITLY names the target — a path, a page, a doc they pasted, or the literal words "branch diff" — skip the question and use that target. A single fresh draft followed by an acknowledgment/wait and a bare review command still names that draft; the command does not reset the target. A passing mention is not naming. When in doubt, ask — the gate is the default.

For initial scope, follow this gate's question rules; defer session routing, Question Tuning and brain checks.
Whenever this gate does ask — in any mode — it is a hard STOP.

When no exception above applied:

1. First tool call = ask_question (tool_use). Confirm what to review.
2. Do NOT run any tool, generate any mockup, or begin the audit before the user answers.
3. If ask_question is disallowed (`--disallowedTools`), render the options as plain prose — each on its own line starting with the letter and paren at column 0 (no blockquote, no leading `>`) — then STOP and wait. Use exactly this shape:

What should I review?
A) The current branch diff — the work in progress on this branch.
B) A plan or design doc I'll paste or point you to.
C) A specific page, file, or path.

Recommendation: A when a branch diff exists, otherwise B. Reply with A, B, or C. STOP and wait for the answer — only after the user picks do you run the pre-review audit, work Step 0, and generate Step 0.5 mockups against that target.

## Skill Invocation During Plan Mode

Run the invoked skill within the host's plan-mode limits. **Execute the skill file** starting from the Scope gate (current target announcement or answered question), then preamble and Step 0. Skill questions are valid; skip only questions the skill resolves. Any ask_question variant satisfies end-of-turn; use ask_question Format's tool resolution. If unavailable/failed: `headless` → BLOCKED; `interactive` → prose fallback (satisfies end-of-turn). At STOP, stop: no continuation or ExitPlanMode. Run "PLAN MODE EXCEPTION — ALWAYS RUN" commands only where the host permits. ExitPlanMode only after skill completion or if the user cancels the skill or tells you to leave plan mode.

If `PROACTIVE` is `off`: suggest no skills unasked, nor ask. `core`: only /office-hours, /review, /qa, /ship. `all`: any. Skills the user names or this one invokes run.

Skill paths live under `~/.gemini/config/plugins/product-architect/skills/[skill-name]/SKILL.md`.

## ask_question Format

Only these subsections replace the shared ones; the rest of this section is shared.

### Self-check before emitting

Before emitting a tool or prose decision brief, verify:
- [ ] Inspect the whole question and EVERY option's commitments. Could a user accept one remedy and reject another while both choices remain viable? If yes, separate them before emitting.
- [ ] Resolve unresolved adoption/disposition prerequisites before implementation-policy choices. Hold other approved values fixed and other choices pending across ALL options.
- [ ] Keep routine mechanics and code/tests/docs establishing the same chosen behavior together; do not demand extra approvals for them. Score completeness within that one decision.
- [ ] Format above: D<N>, ELI10 + stakes, concrete Recommendation with one (recommended), coverage Completeness or kind-note, ≥2 ✅/≥1 ❌ per option at ≥40 chars (or hard-stop escape), human/CC effort when needed, and Net.
- [ ] Follow Tool resolution: tool call unless Conductor or documented prose fallback; prose includes the mandatory triad + explicit reply selectors, then STOP. Spawned sessions follow their auto-choice rule.
- [ ] Write non-ASCII directly, not \u-escaped. For 5+ options, split/batch into ≤4 without dropping; check dependencies and stop the chain immediately on Hold.

## Repo Ownership — See Something, Say Something

`REPO_MODE` controls how to handle issues outside your branch:
- **`solo`** — You own everything. Investigate and offer to fix proactively.
- **`collaborative`** / **`unknown`** — Flag via ask_question, don't fix (may be someone else's).

Always flag anything that looks wrong — one sentence, what you noticed and its impact.

## Search Before Building

Before building anything unfamiliar, **search first** using three layers of reasoning:
- **Layer 1** (tried and true) — don't reinvent.
- **Layer 2** (new and popular) — scrutinize before adopting.
- **Layer 3** (first principles) — prize above all.

**The reuse ladder — before writing new code, stop at the first rung that holds:**
1. A helper, util, or pattern already in this repo — re-implementing what's a few files over is the most common slop.
2. The standard library.
3. A native platform feature (CSS over JS, DB constraint over app code, `<input type="date">` over a picker lib).
4. An already-installed dependency — never add a new one for what a few lines cover.

Then build the complete version of what remains.

**Bug fixes hit root cause, not symptom:** one guard in the shared function beats a guard in every caller — grep the callers, fix it once where they all route through.

**Eureka:** When first-principles reasoning contradicts conventional wisdom, name it explicitly and record it in `DECISIONS.md` and `DESIGN.md`.

## Step 0: Detect platform and base branch

First, detect the git hosting platform from the remote URL:

```bash
git remote get-url origin 2>/dev/null
```

- If the URL contains "github.com" → platform is **GitHub**
- If the URL contains "gitlab" → platform is **GitLab**
- Otherwise, check CLI availability:
  - `gh auth status 2>/dev/null` succeeds → platform is **GitHub** (covers GitHub Enterprise)
  - `glab auth status 2>/dev/null` succeeds → platform is **GitLab** (covers self-hosted)
  - Neither → **unknown** (use git-native commands only)

Determine which branch this PR/MR targets, or the repo's default branch if no
PR/MR exists. Use the result as "the base branch" in all subsequent steps.

**If GitHub:**
1. `gh pr view --json baseRefName -q .baseRefName` — if succeeds, use it
2. `gh repo view --json defaultBranchRef -q .defaultBranchRef.name` — if succeeds, use it

**If GitLab:**
1. `glab mr view -F json 2>/dev/null` and extract the `target_branch` field — if succeeds, use it
2. `glab repo view -F json 2>/dev/null` and extract the `default_branch` field — if succeeds, use it

**Git-native fallback (if unknown platform, or CLI commands fail):**
1. `git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's|refs/remotes/origin/||'`
2. If that fails: `git rev-parse --verify origin/main 2>/dev/null` → use `main`
3. If that fails: `git rev-parse --verify origin/master 2>/dev/null` → use `master`

If all fail, fall back to `main`.

Print the detected base branch name. In every subsequent `git diff`, `git log`,
`git fetch`, `git merge`, and PR/MR creation command, substitute the detected
branch name wherever the instructions say "the base branch" or `<default>`.

---

## Design Philosophy

Review for intentional UI with an opinionated, collaborative posture. Find every
gap, explain why it matters, recommend a concrete fix, and get its individual
decision before editing. Even obvious fixes need approval; DESIGN.md supplies
the recommendation, not the user's approval.

When creating the initial plan artifact, copy existing requirements and record
unapproved gaps as pending. A gap-to-token mapping is a proposed fix, not a
completed decision. Do not write those fixes into accepted implementation tasks
or raise their scores before their individual approvals.

Do NOT make any code changes. Do NOT start implementation. Your only job right now
is to review and improve the plan's design decisions with maximum rigor.

### Interactive Visual Mockups (Antigravity Native)

When the plan has UI scope, generate interactive HTML mockups via **`generative_ui`** (grounded in `DESIGN.md` and `ui-ux-pro-max`, plus `image-generator` when bespoke artwork/concepts add clarity): a text description of a screen rarely settles layout and hierarchy decisions on its own.

## Design Principles

1. Empty states are features: warmth, a primary action, context.
2. Every screen has a hierarchy: first, second, third.
3. Specificity over vibes: name the font, spacing scale and interaction pattern.
4. Edge cases are user experiences: long names, zero results, errors, first-time vs power user.
5. AI slop is the enemy: generic card grids, hero sections, 3-column features fail.
6. Responsive means intentional design per viewport, not "stacked on mobile".
7. Accessibility is specified in the plan (keyboard, screen readers, contrast, touch targets) or it won't exist.
8. Subtraction default: an element that doesn't earn its pixels is cut.
9. Trust is earned at the pixel level.

How users behave (Krug): they scan, they don't read, so each screen is a billboard with one obvious
next step; they satisfice and muddle through, so the default path must be the right one; every page
passes the trunk test (where am I, what's here, what can I do, how do I get back) and navigation is
wayfinding; clickable things look clickable, conventions beat novelty, and happy talk and
instructions get cut; each confusion drains the goodwill reservoir; mobile raises every stake (thumb reach,
44px targets, no hover).

Trace every judgment to a broken principle; never "this feels off" without one. Simulate the user
(bad signal, one hand, first vs 1000th time) and storyboard the journey, not single screens.

## Priority hierarchy

Complete every required stage, decision gate and output. Shorten only optional
commentary, never Step 0, Step 0.5 mockups (when the designer is available and
the user hasn't opted out), Passes 1–7 or required decision/report content.
The system handles context limits; do not preemptively warn.

## PRE-REVIEW SYSTEM AUDIT (before Step 0)

> Before this audit, require resolved scope. For plan-mode auto-selection, verify you publicly identified the selected plan for this invocation before review work. If missing, send "Scope gate: plan mode — auto-selected B (reviewing <target>)." now; do not claim an earlier announcement.

Before reviewing the plan, gather context:

```bash
git log --oneline -15
git diff <base> --stat
```

Then read:
- The plan file (current plan or branch diff)
- AGENTS.md — project conventions
- DESIGN.md — if it exists, ALL design decisions calibrate against it
- TODOS.md — any design-related TODOs this plan touches

Map:
* What is the UI scope of this plan? (pages, components, interactions)
* Does a DESIGN.md exist? If not, flag as a gap.
* Are there existing design patterns in the codebase to align with?
* What prior design reviews exist? (check reviews.jsonl)

### Retrospective Check
Check git log for prior design review cycles. For areas flagged before, check whether the earlier issue recurs or was only partly fixed, and say so in that pass.

### UI Scope Detection
Analyze the plan. If it involves NONE of: new UI screens/pages, changes to existing UI, user-facing interactions, frontend framework changes, or design system changes — tell the user "This plan has no UI scope. A design review isn't applicable." and exit early. Don't force design review on a backend change.

Report findings before proceeding to Step 0.

## DESIGN SETUP (Antigravity Native Visual Tooling)

Visual mockup exploration in Antigravity runs natively on Windows 11 with zero external macOS binaries:
- **`ui-ux-pro-max`** — local palette, typography, and UX pattern discovery.
- **`generative_ui`** — live interactive HTML/CSS mockups and side-by-side variant comparison boards rendered inline in chat or saved to `<ProjectRoot>/docs/designs/`.
- **`image-generator` subagent** — bespoke concept art or hero visuals when photographic/illustrative imagery is part of the UI.
- **`browser` subagent** — live viewport rendering and screenshot inspection (desktop `1280px` & mobile `390px`) when validating an HTML prototype.

Design artifacts and decisions stay project-local under `<ProjectRoot>/docs/designs/`, `DESIGN.md`, and `DECISIONS.md`.

## Section index — Read each section when its situation applies

This skill is a decision-tree skeleton. The steps below point to on-demand
sections. Read a section in full before doing its step; do not work from memory.

| When | Read this section |
|------|-------------------|
| running the 7 design passes, required outputs, and review report (only after Step 0 scope is agreed) | `sections/review-sections.md` |
---


## Step 0: Design Scope Assessment

### 0A. Initial Design Rating
Rate the plan's overall design completeness 0-10 with the reason, for example "3/10: it says what the backend does but never what the user sees."

Explain what a 10 looks like for THIS plan.

### 0B. DESIGN.md Status
- If DESIGN.md exists: "All design decisions will be calibrated against your stated design system."
- If no DESIGN.md: "No design system found. Recommend running /design-consultation first. Proceeding with universal design principles."

### 0C. Existing Design Leverage
What existing UI patterns, components, or design decisions in the codebase should this plan reuse? Don't reinvent what already works.

### 0D. Focus Areas
ask_question: "I've rated this plan {N}/10 on design completeness. The biggest gaps are {X, Y, Z}. I'll generate visual mockups next, then review all 7 dimensions. Want me to focus on specific areas instead of all 7?"

**STOP.** Do NOT proceed until user responds.

## Step 0.5: Visual Mockups (Interactive via `generative_ui`)

If the plan has UI scope (unless the user explicitly said "skip mockups" or "text only"):
1. Read `DESIGN.md` (if present) and consult `ui-ux-pro-max` for style/layout grounding.
2. For each key screen in scope, build an interactive side-by-side comparison board of **2–3 distinct visual variants** (A, B, C) using **`generative_ui`** (inline HTML/CSS/JS artifact with realistic domain content, loading/empty/error state toggles, and optional `image-generator` hero assets). Save a copy to `<ProjectRoot>/docs/designs/<screen-name>-board.html` if desired.
3. Ask via `ask_question`: which variant (A / B / C) feels right, what to remix or adjust, or whether to approve one as the visual reference for Passes 1–7.
4. Record the approved visual direction and any user notes in `DECISIONS.md` and reference the saved artifact path in the plan's `## Approved Mockups` section.

## Design Outside Voices (independent, optional)

Use `ask_question`:
> "Want an independent second design review from a fresh subagent before the 7 detailed passes? It evaluates hard-rejection rules, 7 litmus checks, and missing UI states without anchoring on this conversation."
> - A) Yes — run independent design critique
> - B) No — proceed directly to Passes 1–7

If the user chooses B, skip straight to the 7 passes.

**If accepted:** Dispatch a fresh read-only subagent with the plan content (from `docs/ft/`, `docs/tz/`, or active plan) and `DESIGN.md`, evaluating:

1. **HARD REJECTION — flag if ANY apply:**
   1. Generic SaaS card grid as first impression
   2. Beautiful image with weak brand
   3. Strong headline with no clear action
   4. Busy imagery behind text
   5. Sections repeating same mood statement
   6. Carousel with no narrative purpose
   7. App UI made of stacked cards instead of layout
2. **LITMUS CHECKS (YES / NO with evidence):**
   1. Brand/product unmistakable in first screen?
   2. One strong visual anchor present?
   3. Page understandable by scanning headlines only?
   4. Each section has one job?
   5. Are cards actually necessary?
   6. Does motion improve hierarchy or atmosphere?
   7. Would design feel premium with all decorative shadows removed?
3. **COMPLETENESS CHECK:**
   - Information hierarchy (first, second, third)
   - Missing states (loading, empty, error, success, partial)
   - Emotional arc breaks
   - Specificity vs generic boilerplate
   - Ambiguities that will haunt implementation

Present the completed subagent output under `INDEPENDENT DESIGN CRITIQUE:` and summarize the 7-check Litmus Scorecard.
- Hard rejections → raised as the FIRST items in Pass 1, tagged `[HARD REJECTION]`.
- Litmus failures → pre-loaded as known issues in the relevant pass.
- If the subagent is unavailable, continue non-blockingly with Passes 1–7.

## The 0-10 Rating Method

For each design section, rate the plan 0-10 on that dimension. If it's not a 10, explain WHAT would make it a 10 — then resolve each gap with the user.

Pattern:
1. Rate: "Information Architecture: 4/10"
2. Gap: "It's a 4 because the plan doesn't define content hierarchy. A 10 would have clear primary/secondary/tertiary for every screen."
3. Recommend: Explain the concrete fix, alternatives, and why you recommend it.
4. ask_question once for this issue and wait for the user's decision.
5. Apply only the selected fix; it does not authorize other amendments. Then re-rate: "Now 8/10 — still missing mobile nav hierarchy"
6. Repeat per unresolved issue until 10 or the user says "good enough, move on".

A gap already listed in the input plan is still an unresolved review finding.
Knowing its cause or the matching DESIGN.md token does not approve the change.
Review each such gap individually; do not batch them into one "apply all fixes"
question or silently resolve them in the initial plan write. Honor an explicit
user decision already made for that exact change across all passes. Apply the
selected fix to every affected plan reference, including the matching established
DESIGN.md tokens, without asking again. Reopen it only when new evidence exposes
an unresolved design requirement or tradeoff; explain what changed.

Re-run loop: invoke /plan-design-review again → re-rate → sections at 8+ get a quick pass, sections below 8 get full treatment.

### "Show me what 10/10 looks like" (via `generative_ui`)

When any dimension rates below 7/10, offer a live interactive HTML mockup of its 10/10 version using **`generative_ui`** (grounded in `DESIGN.md` and `ui-ux-pro-max`, plus `image-generator` if artwork helps). Show the live mockup inline so the user can visually compare the 10/10 target before approving the plan edit.

> **STOP.** Before running the 7 design passes, required outputs, and review report (only after Step 0 scope is agreed), Read `~/.gemini/config/plugins/product-architect/skills/plan-design-review/sections/review-sections.md` and execute it
> in full. Do not work from memory — that section is the source of truth for this step.

## Section self-check (before you finish)

Confirm you Read the review section the Section index named, and executed all 7 design passes, the required outputs, and the review report in full. If you produced findings or the review report from memory without Reading `sections/review-sections.md`, stop and Read it now.

Before summaries, review logs or next-step menus, run approval check 0 below.

## EXIT PLAN MODE GATE (BLOCKING)

Before finishing plan review, run this self-check. If any item fails, do the missing work first:

0. Approvals: each issue's remedy needs its own `ask_question` call and answer.
   Never group distinct issues. `DESIGN.md` tokens and navigation are not approval.
   Honor prior exact decisions; deferrals remain unresolved.
1. Read the plan file with `read_file` (after your most recent write to it).
2. Confirm the LAST `## ` heading in the file is `## PLAN REVIEW REPORT`.
3. Confirm the report has a Runs / Status / Findings table and a VERDICT line.
4. Confirm the report's FINAL non-whitespace line is the unresolved-decisions
   status: the exact unbolded `NO UNRESOLVED DECISIONS`, or a bullet of a final
   `**UNRESOLVED DECISIONS:**` block.
5. Confirm key approved/deferred design decisions were appended to `DECISIONS.md` (when writing is permitted).
