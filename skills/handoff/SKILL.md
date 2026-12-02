---
name: handoff
description: Use when context is running low, work is pausing, ending the day, or you need to capture session state so a fresh session can continue without re-investigation. Triggers on "do a handoff", "create a handoff", "run handoff", "save session", "save session progress", "session handoff", "running out of context", "wrap up", "wrap up for the day", "done for the day", "end of day", "pausing work", "continue in a fresh session". Do NOT trigger when the user is only discussing, asking about, or editing an existing handoff file — ask first if ambiguous.
user-invocable: true
argument-hint: [optional reason, e.g. "context low", "end of day"]
---

# Session Handoff

Portable, git-native variant. No external issue tracker (beads) or vector-memory
(OV) plugin required — uses git + an in-repo handoff chain + the harness memory
index if one exists.

**Guards:**
- **Not plan mode.** This skill writes files. If in Codex plan mode, exit first.
- **Not shadowing.** NEVER generate handoff-like documents freeform. Freeform summaries look right but lack chain tracking, self-validation, and evidence mining. Only this skill produces handoffs.
- **Not when discussing.** Only run when the user explicitly asks to CREATE a handoff right now. If ambiguous ("what does handoff do", "edit the handoff file"), ask first.

Typical use: ~75% context. You have a lot of conversation to mine — extract maximum value before closing. On 1M context that's ~750K tokens of history.

The user should not need to provide anything — `/handoff` alone is sufficient.

**Arguments:** $ARGUMENTS

---

## Agent Strategy

Parallelize independent research. Launch in one message.

| What | Mode | Why |
|---|---|---|
| Step 1A (git/ls) | **Parallel Bash, never agents** | Cheap commands; agent bootup wastes 15K+ each |
| Step 1B context reads (parent, refs, stale-refs) | Parallel Bash inline; agents only if parent handoff >500 lines | Independent research |
| Step 1C (conversation mining) | Main agent only | Only you have the history |
| Step 6 (memory index write) | Inline Bash/Edit | Single write |

---

## Step 1: Deep Context Gathering

### 1A: External State (parallel Bash — never agents)

**Anchor everything to the git root**, not cwd: `ROOT=$(git rev-parse --show-toplevel 2>/dev/null)`.

**GUARD — non-git directory.** Outside a repo `git rev-parse` fails and leaves `$ROOT` EMPTY.
Check immediately: if `$ROOT` is empty, do NOT proceed blindly — `ls "$ROOT"/...` would collapse
to the filesystem root and `2>/dev/null` hides the error, so you would silently get "no parent,
seq 1" and may write to a broken path. Instead set `ROOT="$(pwd)"` as fallback AND ask the user
where the handoff should live (no in-repo handoffs dir exists). Continue only once `$ROOT` is non-empty.

Run `git` with `-C "$ROOT"`. Run in one message as inline Bash calls:

| Commands | Returns |
|---|---|
| `git -C "$ROOT" log --oneline -20`, `git -C "$ROOT" diff --stat`, `git -C "$ROOT" status -s \| head -30`, `git -C "$ROOT" branch --show-current` | Branch, recent commits, uncommitted changes |
| `git -C "$ROOT" tag --sort=-creatordate \| head -5` | Latest version tags (chain-tag source) |
| `ls "$ROOT"/docs/superpowers/handoffs/ "$ROOT"/plans/handoffs/ "$ROOT"/.Codex/handoffs/ 2>/dev/null` | Existing handoff files |

### 1B: Chain Detection

**Resolve the chain tag** (use first that applies):
1. **Pasted tag** — user started this session by pasting `Read ... (seq N, {tag}) and continue` → use that `{tag}`.
2. **Version tag** — latest `git tag` matching `v*` (e.g. `v4.13`). Strip patch if you're handing off mid-version-line; keep it (`v4.13.1`) if the handoff is about that specific patch.
3. **Version in recent commits** — if no git tags, grep recent commit subjects: `git -C "$ROOT" log --oneline -30 | grep -oiE 'v[0-9]+\.[0-9]+(\.[0-9]+)?' | head -1`.
4. **Branch** — if on a non-default feature branch, use the branch name.
5. **Fallback** — `python3 -c "import secrets; print(secrets.token_hex(4))"` → `standalone-{hex}`.

**GUARD — a detected version is a CANDIDATE, not the tag.** Steps 2 and 3 find the
*latest release version in the repo*, which is NOT necessarily what THIS session worked on.
Before adopting a version tag, confirm this session's work is actually part of that version
line (implementing/fixing/shipping it). Decision:
- **Session work IS that version line** → adopt the version tag.
- **Session work is unrelated** (tooling, docs, a different feature, exploration) → SKIP the version; fall through to Branch (4), else Fallback (5) `standalone-{hex}`.
- **Ambiguous** → ask the user: "This session's work — is it part of `{version}`, or a separate stream? (default: standalone)".

Symptom you're about to mis-tag: the detected version matches the last *commit* but you can't point to anything THIS session did toward that version. That's the signal to drop to standalone.

**Find prior handoff in this chain** (two tiers, stop at first match):

- **Tier A — Paste Prompt (deterministic).** Did the user start this session by pasting `Read HANDOFF_foo_date.md (seq 2, {tag}) and continue...`? If yes, that file is the parent. Read its header. Continuation — seq = parent's + 1.

- **Tier B — Chain Scan (heuristic, skips auto-handoffs).**
  ```bash
  grep -l "Chain:.*{chain_tag}" "$ROOT"/docs/superpowers/handoffs/HANDOFF_*.md "$ROOT"/plans/handoffs/HANDOFF_*.md 2>/dev/null \
    | xargs grep -L "^\*\*Auto:\*\* true" 2>/dev/null
  ```

  **A shared tag is a CANDIDATE, not proof of continuation.** Before claiming the match as parent:
  1. Read the candidate's `## Where We're Going` section.
  2. Is current session work a direct follow-on of those steps? (Same feature/fix, continuing the named next-actions?)
  3. **Clear continuation** → inherit chain, increment seq, set parent.
  4. **Unclear or unrelated** → treat this as seq 1 (new chain). Add a `## Related Handoffs` section listing the sibling file as reference only, NOT parent. One version line can host many independent work streams (brainstorm → impl → testing) — don't conflate them.
  5. **Any doubt** → ask the user: "Found prior handoff `{file}` on same tag. Is this session a continuation? (default: new chain)"

**Neither tier matches:** seq 1, parent: none.

### 1B-3/4: Context Reads (parallel, inline Bash unless parent is huge)

Once chain tag resolved, gather in parallel:

| Task | Returns |
|---|---|
| Parent Context (if parent exists): **READ FULL PARENT** — extract Goal, Where We Are, Key Decisions, What We Tried, Where We're Going, Open Questions, code identifiers | Parent summary for "Since Last Handoff" + identifier list |
| Project Memory (if available): the harness persistent memory index — in Codex, the `MEMORY.md` already surfaced in your system context. Re-skim it for prior decisions, gotchas, failed approaches on this work stream | Prior context |
| Reference Docs: `ls "$ROOT"/docs/**/*BIBLE* "$ROOT"/AGENTS.md "$ROOT"/.Codex/AGENTS.md 2>/dev/null` and read if found | Project conventions/context |
| Stale Refs (if parent): grep each parent identifier against current codebase | List of identifiers NOT found |

**Parent reading is MANDATORY when a parent exists.** "Since Last Handoff" requires comparing what was planned vs what happened. Skip tasks that don't apply.

### 1C: Conversation Mining

If arguments were provided ($ARGUMENTS), use as a soft hint for framing. Conversation is ground truth.

**Choose mining pass and announce it** (this is not optional):

| Pass | When | Strategy |
|---|---|---|
| **Quick** | <100K context tokens | Single pass with extraction checklist below |
| **Deep** | 100K-500K context tokens, OR 1M context + 20+ tool calls | Two passes — **read `references/mining-deep-chunked.md`** |
| **Chunked** | 500K+ context tokens, OR 1M context + 50+ tool calls or >1hr work | Map-reduce — **read `references/mining-deep-chunked.md`** |

**Write: "Mining with {Quick/Deep/Chunked} pass ({reason})."** before starting. Don't use numeric names — they collide with chain seq numbers.

For Deep or Chunked, read `references/mining-deep-chunked.md` NOW for the multi-pass protocol. Don't do map-reduce from memory.

**Extraction checklist** (apply per pass):

- [ ] Goals & objectives (user's target, overarching epic/version line)
- [ ] Work completed (every file modified, function changed, with specifics)
- [ ] Approaches tried (chronological, successful and failed)
- [ ] Failed approaches + why (MOST expensive to re-discover)
- [ ] Test results & measurements (raw numbers)
- [ ] Data files created (paths to JSON/CSV/logs)
- [ ] Decisions made + rejected alternatives
- [ ] Discoveries & gotchas
- [ ] Code analysis (signatures, thresholds, constants)
- [ ] User preferences expressed
- [ ] Remaining questions
- [ ] Dependencies on other work

If you're skimming, STOP. Re-read. Details are the value.

---

## Step 2: Choose Output Location

Anchor to git root (`$ROOT`). Use the **first directory that already exists**; if none exist, create the first whose parent exists, else `plans/handoffs/`:
1. `docs/superpowers/handoffs/` (preferred when `docs/superpowers/` exists)
2. `plans/handoffs/`
3. `.Codex/handoffs/`

## Step 3: Generate File Name

- `HANDOFF_{chain_tag}_{slug}_{YYYY-MM-DD}.md` (e.g., `HANDOFF_v1.2_auth-refactor_2025-01-15.md`).
- For `standalone-{hex}`, the tag IS the chain id: `HANDOFF_standalone-a1b2c3d4_{slug}_{date}.md`.
- Slug: 2-4 word kebab-case.
- Collision: append `_2`, `_3`, etc.
- Get the date from the harness context (system reminder), not from `date` — system time is unreliable here. If no date is present in context, ASK the user (or mark it `unknown`) — do NOT invent one; the filename and the `Date:` field depend on it.

## Step 4: Write the Handoff File

**Read `references/output-template.md`** for the full file structure. It defines every section (Goal, Where We Are, What We Tried, Evidence & Data, etc.) with composition rules.

**Пути к файлам — всегда ПОЛНЫЕ АБСОЛЮТНЫЕ** (`/Users/.../repo/file.md`, не `file.md` и не `./rel`). Следующая сессия может стартовать из ДРУГОЙ папки, чем эта — относительный путь там не найдётся. Это касается всех ключевых файлов в Reference Documents / Files Changed / Quick Start (журналы, память, спеки, артефакты, доки).

### Line Budget

Check your system prompt for context window size.

| | Standard (200K) | Extended (1M) |
|---|---|---|
| Target (aim for ceiling) | 300-400 lines | 500-800 lines |
| Hard minimum | 150 lines | 250 lines |
| Light session min | 80 lines | 120 lines |
| Split threshold | 400 lines | 800 lines |

**Target the CEILING.** An 800-line handoff on 1M context is ~0.7% of the window — negligible cost, huge savings. Too-long is cheap; too-short costs hours of re-investigation.

### Two-Phase Write

1. **Phase 1 — Initial Write.** Compose and write everything in ONE Write call. All sections.
   **Phase 1 MUST hit the pass minimum on its own** — Quick: 150+ standard / 250+ extended, Deep: 300+, Chunked: 500+. Phase 1 is not a rough draft; it's the baseline. If you find yourself planning to "flesh it out in Phase 2," stop and expand the current sections before writing.
2. **Phase 2 — Gap Research.** After writing, count lines. Read your file back. Scan conversation for data you didn't capture (tables skipped, mid-session feedback missed, measurements without numbers, approaches mentioned but not detailed). Use Edit to append toward the ceiling.
   **Phase 2 is for gaps, not for baseline.** If Phase 2 needs to add 50+ lines to reach the minimum, Phase 1 was under-mined.

**Phase 2 is MANDATORY for Deep and Chunked passes.** Optional for Quick — but run it if your first pass is below the ceiling by >20%.

**Splitting:** only if final file exceeds threshold. Under threshold = one file.

---

## Step 5: Self-Validation

**Read `references/validation.md`** and run every check. If any fails, expand thin sections before proceeding.

---

## Step 6: Persist Memory Index

Make the handoff discoverable next session. **Append a one-line pointer** to whichever persistent index exists (do both if both exist):

- **Harness memory (Codex):** the project `MEMORY.md` surfaced in your system context. Add a bullet to its index in the same style as existing entries:
  `- [Handoff {chain_tag} seq {N} — {one-line topic}]({relative_path}) — status: {status}; next: {next action}`
- **In-repo fallback (always portable):** maintain `{handoffs_dir}/INDEX.md` — append the same one-line bullet so the chain is browsable from the repo itself.

If neither is writable, skip silently — the chain breadcrumb in the file header is the backstop.

## Step 7: Report

Tell the user concisely:
- File path(s) and line count(s)
- Chain info (tag, seq, new vs continuation)
- Self-check outcome (and what was expanded if first pass failed)
- The Next Action

## Step 8: Ask to Close Session

Ask:

> **Handoff complete.** Ready to close this session?
>
> - **Yes** — I'll commit, mark "session closed", give you a paste prompt for the next session.
> - **No** — We keep working. Say "close session" when done.
>
> *(Defaults to commit — say "close without commit" to skip.)*

Based on the answer, **read `references/close-session.md`** and follow the flow for Yes / No / "close without commit".

---

## Cleanup: Archiving Completed Chains

When a version line / work stream is fully done and shipped:

```bash
ROOT=$(git rev-parse --show-toplevel)
# Find all handoffs for a chain tag
grep -l 'Chain:.*{chain_tag}' "$ROOT"/docs/superpowers/handoffs/HANDOFF_*.md "$ROOT"/plans/handoffs/HANDOFF_*.md 2>/dev/null

# Archive (don't delete — old decisions are useful)
mkdir -p "$ROOT"/docs/superpowers/handoffs/archive/
mv {files} "$ROOT"/docs/superpowers/handoffs/archive/
```
