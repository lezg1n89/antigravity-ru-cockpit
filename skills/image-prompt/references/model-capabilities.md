# Capabilities & cross-engine notes (what to put in the prompt, what to leave to the engine)

The prompt this skill writes is **engine-agnostic**. Most of what follows is universal;
the "varies by engine" flags tell you what NOT to hard-code so the same prompt runs
anywhere. The user picks and configures the actual model.

## Aspect ratio (universal — always state it)
- Common ratios all major engines accept: `1:1`, `2:3`, `3:2`, `4:5`, `5:4`, `3:4`,
  `4:3`, `16:9`, `9:16`, `21:9`.
- State it in plain words at the end of the prompt ("4:5 aspect ratio"). Engines that
  take an `aspect_ratio` param will also honor the worded form.
- **Reframe an existing image:** *"change aspect ratio to `<ratio>` by reducing/extending
  the background; the subject remains exactly locked in its current position."*

## Resolution / quality (varies by engine — keep it as a soft hint)
- Gemini / Nano Banana Pro: outputs at `1K | 2K | 4K` (`image_size` param). 2K general,
  4K print, 1K drafts.
- Flux and others use different size/quality controls and their own megapixel caps.
- So: suggest a resolution in words ("2K", "high resolution, print quality") but treat it
  as a hint, and leave the exact param to the user once they pick the engine.

## Reference / input images (varies by engine)
- Gemini / Nano Banana Pro: up to ~14 reference images, identity held across up to ~5
  people in one request.
- img2img engines (Flux etc.) typically take one primary image to transform plus optional
  extra references; limits differ.
- Universal phrasing that works everywhere: refer to inputs explicitly — "the same woman
  as in reference 1", "blend the product from image 2 into the scene from image 3".

## Text rendering (strong on top engines — exploit it)
- Current leaders render **legible, multilingual text**, from short taglines to paragraphs;
  great for posters, infographics, mockups, slides, packaging, diagrams.
- Always put the exact words in **quotes** and name the language.
- Some engines can **translate text inside an image** while keeping the rest unchanged:
  "translate all English text on the cans into Korean, keep everything else the same."
- Quality is uneven across engines — Gemini / Nano Banana is especially strong; weaker
  engines may garble long strings, so keep critical copy short on those.

## World knowledge / grounding (varies by engine)
- Grounded engines (Gemini) can lay out accurate diagrams, maps, real landmarks, factual
  infographics. For purely aesthetic engines, describe the layout and labels explicitly
  rather than trusting the model to know the facts.

## Local / creative editing (varies by engine)
- Localized edits (change one region), relighting (day→night), focus / depth-of-field
  changes, color grading, camera-angle transforms.
- Phrase as direct edit instructions on the uploaded image. img2img engines are generally
  the most faithful at "change only X, keep the rest identical."

## Identity fidelity — the big cross-engine difference (hard-won)
- **Regenerative engines (Gemini / Nano Banana Pro & 2) re-synthesize the face.** Even with
  a strict feature-level anti-idealization clause, they tend to subtly idealize a real
  person — widen the jaw, plump the lips, symmetrize, restyle the hair. Good for
  *generating* attractive faces from scratch; unreliable for *preserving a specific real
  person*.
- **Faithful img2img engines (e.g. Flux 2 Pro) hold likeness far better** on the **same
  prompt**, because they stay anchored to the source pixels.
- Practical rule: the prompt does not change — the *engine* does. When the task is
  identity-critical (`recompose`, `restore`, `restyle` of a real person), write the strong
  identity-locked prompt AND tell the user: if the face drifts on a Gemini-class engine,
  run the identical prompt on a faithful img2img engine.

## What still does NOT happen
- These models make **still images only** — no video, no 3D meshes.
- No weight / negative-prompt operator syntax like `::` or `--no` on the prose engines;
  describe unwanted elements in natural language ("without … ", "no …") sparingly.

_Engine specifics current as of Nov 2025–2026; treat exact params as subject to change and
let the user confirm them in their tool._
