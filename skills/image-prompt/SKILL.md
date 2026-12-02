---
name: image-prompt
description: Write high-quality, production-grade prompts for modern AI image-generation and editing models (Nano Banana Pro / Gemini 3 Image, Flux, and similar). Use this whenever the user asks you to write, draft, improve, or "make a good prompt" for generating or editing an image — portraits, identity-preserving restyles, photo restoration, recompose/uncrop, product and e-commerce shots, posters with text, infographics, group/multi-subject scenes, multi-panel collages, or aspect-ratio reframes. Trigger this even when the user only says "write me an image prompt", "make a prompt for a picture of…", "help me prompt nano banana / gemini / flux", or pastes a rough idea or a reference photo and wants it turned into a strong prompt. The prompt it produces is engine-agnostic — the user picks which model to run it on. Do NOT trigger for generating the image itself (this skill only produces prompt text) or for non-image text prompts.
---

# Image Prompt Writer

## What this skill does and what it does NOT do

This skill turns a user's rough idea into a **strong, structured text prompt** for modern image-generation and editing models (Nano Banana Pro / Gemini 3 Image, Flux, and the like). It does not generate images — the user runs the prompt in whatever engine they choose. Your deliverable is always **prompt text**, optionally plus a JSON-structured variant and a one-line settings note.

The prompt is **engine-agnostic by design**: you write one strong, well-structured prompt and the user pastes it into whichever model fits the job (and can A/B the same prompt across engines). So spend your effort on the *content* — the structure below transfers across models.

The quality lever is structure: weak prompts name a subject; strong prompts specify subject, wardrobe, light, camera/optics, composition, style, and rendered text — and lock identity when a reference photo is supplied. This skill encodes that structure so you don't rebuild it each time.

## Workflow

Follow these steps every time:

1. **Read the user's idea and classify it** into one category (see `references/prompt-patterns.md` for the full playbook per category):
   - `portrait` — one person, studio/environmental
   - `restyle` — transform an uploaded photo into something (era, profession, art style) while keeping identity
   - `recompose` — a reference photo with a tight crop / headshot, re-framed to a wider shot or full body while keeping identity
   - `restore` — repair / colorize / de-age a damaged or old photo, identity locked
   - `group` — 2–5 subjects, consistency across them
   - `scene` — environment / landscape / interior, subject optional
   - `product` — object/packaging, commercial look
   - `typography` — poster / infographic / mockup where rendered TEXT is the point
   - `grid` — multi-panel collage (e.g. 2×2), per-panel specs
   - `reframe` — edit an existing image's aspect ratio or do a localized edit (relight, recolor, swap)

2. **Decide if a reference image is involved.** If the user has or implies an uploaded photo, ALWAYS open the prompt with an identity-lock clause (see template). If purely text-to-image, skip it.

3. **Fill the block template** in `assets/prompt-template.md`. Do not leave blocks vague — concrete nouns and adjectives are what separate a good result from a generic one. The creative richness of each block is YOUR job; the structure is fixed.

4. **Assemble with the script** rather than hand-formatting every time:
   ```bash
   python3 scripts/build_prompt.py spec.json
   ```
   Write the filled blocks to a small JSON `spec.json`, run the script, and it emits a clean prose prompt AND a JSON-structured prompt with correct aspect-ratio / resolution phrasing. This keeps formatting deterministic and saves you from re-deriving it. See the script's `--help` and the schema comment at the top of the file.

5. **Pick framing + settings.** Recommend an aspect ratio (this is universal across engines) and, where useful, a resolution / quality hint. State the aspect ratio in plain words at the end of the prompt. Resolution params, seeds, and reference-image limits differ per engine — see `references/model-capabilities.md` for the cross-engine notes, and leave engine-specific params for the user to set when they pick the model.

6. **Deliver**: the prose prompt first (this is what most users paste), then optionally the JSON variant, then a one-line settings note (aspect ratio, suggested resolution, number of reference images). Offer the JSON variant especially for `grid`, `typography`, and multi-constraint requests, where the structure helps the model keep regions separate.

## The block anatomy (memorize this)

A complete image prompt has, in order:

1. **Identity lock** (only if a reference photo exists) — keep the face/subject consistent with the uploaded image.
2. **Subject** — who/what, physical features, pose, expression, action.
3. **Wardrobe & props** — clothing, materials, accessories, objects held.
4. **Setting** — location, background, time of day, atmosphere.
5. **Lighting** — direction, quality, color, mood (this single block moves quality a lot).
6. **Camera & optics** — shot type, lens/focal feel, depth of field, angle.
7. **Style** — photoreal / editorial / cinematic / illustration; reference aesthetics in words, not artist names.
8. **Rendered text** — exact words in quotes, language, placement, typographic style (only if text appears in the image; legible text rendering is a strength of current top engines — use it).
9. **Framing** — aspect ratio and resolution.

Not every block applies to every category. `references/prompt-patterns.md` says which blocks dominate per category and gives original worked examples.

## Key guidance

- **Describe positively.** Modern image models respond to rich natural-language description, not weight syntax (`::`, `--no` style) or keyword soup. Say what you want; use "without/no …" sparingly for a specific unwanted element.
- **Exploit text rendering.** If the image needs words, spell them in quotes and specify language — today's top engines render long, multilingual, legible text well. Don't waste this. (Quality varies by engine; Gemini/Nano Banana is especially strong here.)
- **Use world knowledge** where the engine supports it — real places, brands, diagrams, factual infographics. Stronger on grounded engines; for purely aesthetic engines, describe the layout explicitly rather than relying on facts.
- **Reference images & multi-subject:** most engines take several reference inputs and hold identity across a few people. State "the same person/people as in the reference(s)" explicitly. Exact input limits vary by engine — see `references/model-capabilities.md`.
- **Identity lock is feature-level and anti-idealization.** Don't just say "keep the face" — name the specific features (facial structure, eye color, eyebrows, nose, lips, jawline, hairline, natural asymmetries) AND explicitly forbid beautifying / smoothing / slimming / symmetrizing. Models default to idealizing faces, and that idealization is exactly what destroys likeness. This matters most for `restyle`, `recompose`, `restore`, and per-panel `grid`/`group` shots.
- **Engine choice is part of the job (the prompt doesn't fix everything).** Identity fidelity varies *a lot* by engine: regenerative models (Gemini / Nano Banana Pro & 2) tend to re-synthesize and subtly idealize a real person's face even with a hard anti-idealization clause, while a faithful img2img model (e.g. Flux 2 Pro) holds likeness much better on the *same* prompt. The prompt stays the same — if the face drifts, the user should switch engines, not rewrite the prompt. Surface this whenever the task is identity-critical (`recompose`, `restore`, `restyle` of a real person).
- **Reframing existing images:** the reliable phrasing is "change aspect ratio to X by reducing/extending background; the subject remains exactly locked in position." For an uncrop, frame it as an outpaint: "keep all existing pixels unchanged, generate only the missing area."

## Reference files

- `references/prompt-patterns.md` — per-category playbooks + worked example prompts (incl. deep dives for product/e-commerce, typography/infographic/grid, scene/group/storyboard). Read the section for the category you classified in step 1.
- `references/model-capabilities.md` — universal capabilities (aspect ratios, text rendering, reference images, local edits) + cross-engine notes on where engines differ (resolution params, identity fidelity). Consult before recommending settings.
- `assets/prompt-template.md` — the fill-in block skeleton (prose + JSON).
- `scripts/build_prompt.py` — deterministic assembler (spec JSON → prose + JSON prompt).

## Attribution

Pattern set distilled from the community library
`github.com/YouMind-OpenLab/awesome-nano-banana-pro-prompts` (CC BY 4.0). The
examples in this skill are original and written to teach the structure, not
copied entries.
