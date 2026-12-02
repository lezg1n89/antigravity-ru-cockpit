# Prompt patterns by category

Read only the section for the category you classified. Each section says which
blocks dominate and gives an original worked example. (Block list lives in
SKILL.md: identity, subject, wardrobe, setting, lighting, camera, style, text,
framing.) These prompts are **engine-agnostic** — the user runs them on whichever
model they choose.

Contents:
- portrait · restyle · reference recompose · photo restoration
- group · storyboard / multi-frame · stylized assets · scene
- product · e-commerce · typography · infographic · grid
- reframe / local edit · prose vs JSON

General rules across all categories:
- Lead with the **identity lock** only when a reference photo exists.
- Spend your detail budget on **lighting** and **camera/optics** — they move
  perceived quality more than adjectives on the subject.
- End with **framing** (aspect ratio; resolution is a soft hint that varies by engine).
- For anything with words in it, use the **text** block and quote the words.

---

## portrait (one person)
Dominant blocks: subject, wardrobe, lighting, camera, style.

> Worked example (text-to-image):
> A confident woman in her early 30s with short dark curls and freckles, relaxed
> three-quarter pose, faint smile. She wears a tailored charcoal wool blazer over
> a cream silk blouse, thin gold hoop earrings. Neutral seamless studio backdrop in
> warm grey. Soft key light from the upper left with a large softbox, gentle fill,
> subtle rim light separating her from the background. Shot on an 85mm portrait lens,
> shallow depth of field, eyes tack-sharp, creamy background blur. Editorial fashion
> photography, natural skin texture, true-to-life color. 4:5 aspect ratio, 4K.

---

## restyle (transform an uploaded photo, keep identity)
Dominant blocks: IDENTITY LOCK (mandatory), wardrobe, setting, lighting, style.

> Worked example (with reference photo):
> Keep the face and identity exactly consistent with the uploaded reference photo —
> same facial structure, features, and likeness. Reimagine the same man as a 1920s
> jazz bandleader: wearing a pinstripe three-piece suit, silk tie, and a felt fedora,
> holding a brass trumpet. Smoky downtown club, warm tungsten stage lights and haze.
> Dramatic side lighting, deep shadows, vintage film grain, sepia-warm color grade.
> Photorealistic period portrait. 3:4 aspect ratio, 2K.

Note: when restyling, describe the *new* world in detail but always re-assert the
identity lock first, or the face drifts.

---

## reference recompose (tight crop / headshot → wider shot or full body, keep identity)
Dominant blocks: IDENTITY LOCK (mandatory, feature-level), framing change, pose, setting.

Anchor identity to the reference first, then move the camera *distance*: "the same
person as in the reference, **shot now from mid-chest up**" → "**full-length / full-body**".
Lock face scale and forbid distortion — "maintain the same face scale", "minimal
perspective distortion", "no wide-angle warping". The reference may show only a tight
crop or a non-frontal face; identity still holds. Describe the new wider composition
(body, posture, surroundings) **without re-inventing the face**.

> Worked example (with reference photo):
> Use the uploaded close-up as the exact identity reference — same facial structure,
> skin tone, eye color, eyebrows, nose, lips, and jawline, with no idealization. Re-frame
> the same man as a full-length standing shot: relaxed posture, hands at his sides, weight
> on one leg, in a neutral concrete-grey studio. Keep the face scale natural and undistorted
> — no wide-angle warping, minimal perspective distortion. Soft large softbox key from the
> left, gentle fill. 50mm-equivalent feel, eye-level, full body in frame. 3:4 aspect ratio, 2K.

Failure mode: the model "promotes" a headshot to a body by **inventing a new face**.
Re-assert the feature-level identity lock and explicitly cap perspective distortion.

---

## photo restoration (repair / colorize / de-age an old or damaged photo)
Dominant blocks: IDENTITY LOCK (feature-level, mandatory), the repair instruction,
lighting/color of the restored result.

Restoration is **identity-preservation under cleanup**. State exactly what to fix (remove
scratches / dust / creases, colorize B&W, denoise, gently recover detail) AND — more
importantly — what must **not** change: exact facial geometry, eye color, eyebrows, nose,
lips, proportions, natural asymmetries. The defining risk is **idealization** — the model
"beautifies" the subject into a different person. Forbid it: "do not idealize, smooth, slim,
or beautify; this must remain the same person." Ask for realistic skin texture and natural
age detail so it doesn't look plastic. De-aging = **reverse age-progression**: keep the
feature anchors identical, change only apparent age.

> Worked example (with damaged / old photo):
> Use the uploaded damaged black-and-white photograph as the exact identity reference. Restore
> it: remove scratches, dust, stains, and fold creases, reduce noise, and gently recover fine
> detail; colorize naturally with a warm, true-to-life skin tone. Critically, preserve the exact
> facial structure, eye color and shape, eyebrows, nose, lips, jawline, proportions, and any
> natural asymmetries — do NOT idealize, smooth, slim, or beautify the face. Realistic skin
> texture with visible pores, natural age detail. Soft, even neutral lighting, sharp focus. The
> result must be the same person, undamaged — not a younger or prettier version. 4:5 aspect ratio, 4K.

---

## group (2–5 subjects)
Dominant blocks: identity (per person), subject (each), setting, lighting.

Refer to each person explicitly and tie them to references: "the same two people as in
references 1 and 2", or label them ("Image A is [Character A], Image B is [Character B]").
For seated/positioned groups, give **per-slot identity** ("the passenger: face and hair
100% identical to reference 2"). State spatial arrangement ("left to right", "top / middle /
bottom panel"), **one shared lighting + style** so they read as a single shot, and any
object-level consistency ("same chess-piece size and colors across the board").

### storyboard / multi-frame (one character across several frames)
A grid where the *same person* must persist across shots. Put the identity lock **once,
globally**: "maintain perfect facial consistency across all frames — same facial structure,
skin tone, hairstyle, eye shape, nose, lips; do not change identity." Then enumerate frames
with explicit shot types:
- 6-frame cinematic grid: "1. wide establishing  2. side-profile portrait  3. extreme eye
  close-up  4. silhouette from behind  5. hand detail  6. atmospheric sky".
- split-scene before/after: "left: [state A]. right: the same man, [state B]."
- storyboard sheet: "use the reference images for character identity only; [shot list]".
Cinematic camera handles tie it together: "shot ARRI/Sony-style, 85mm + 35mm, film grain,
HDR, moody color grade".

> Worked example (multi-frame):
> Maintain perfect facial consistency across all frames — same skin tone, hairstyle, eye
> shape. A 6-frame cinematic grid of the same man on a rooftop under a huge moon. Frame 1:
> wide rooftop, deep midnight-blue palette, volumetric fog. Frame 2: side-profile, soft
> moonlight key, warm city-bokeh rim. Frames 3–6: eye close-up / silhouette from behind /
> hand on the railing / atmospheric sky. ARRI-style, 85mm + 35mm, HDR, premium film grain.
> 4:5, high resolution.

### stylized assets (game / concept art)
When the brief is an asset rather than a photo, lead with the **style system** and keep it
consistent: "retro 8-bit pixel art", "3D model-kit / figure on a sprue", "knitted-yarn
texture", "cosmic-energy portrait", "watercolor collage". Then subject, palette, and a clean
or thematic background. Treat the style label as the anchor every other block serves.

---

## scene (environment / landscape / interior)
Dominant blocks: setting, lighting, camera, style. Subject optional.

Spend the budget on **atmosphere + optics**, not object lists. Handles that move scenes:
- **Time / atmosphere:** "golden-hour backlight with a glowing halo", "rain blurs city
  lights into bokeh, raindrops streaking the glass", "warm amber lamp glow", "volumetric
  fog / light smoke / haze for depth".
- **Lens & focus:** wide 24mm deep focus for interiors/architecture; telephoto 85–135mm to
  *compress* and isolate a subject against bokeh; fish-eye to exaggerate speed/chaos; "soft
  natural daylight through large windows" for lifestyle.
- **Palette:** pick an analogous or cinematic set ("camel, tan, cream, medium contrast";
  "midnight blue, silver moonlight, cool cyan + warm city bokeh").
- **Motion:** motion blur on passing scenery against a tack-sharp still subject reads cinematic.

> Worked example (interior):
> A quiet Scandinavian living room at golden hour. Pale oak floors, a linen sofa, a single
> fiddle-leaf fig by tall windows. Low warm sunlight rakes across the room casting long soft
> shadows, dust motes in the light beams. Wide architectural shot, 24mm feel, deep focus,
> gentle natural contrast. Calm editorial interior photography. 16:9, high resolution.

---

## product (object / packaging, commercial)
Dominant blocks: subject (the product), material/finish, setting/surface, lighting, camera, style.

Block order that works: shot type + aspect + photoreal qualifier → the product (material,
color, silhouette, fine details) → surface/prop/environment → lighting → camera/macro →
color grade → (optional) negative-prompt of artifacts.

**Material / finish — name it precisely** (this is what carries product shots): matte crepe,
brushed metal, purple-tinted glass with rose-gold accents, engraved copper with warm metallic
reflections, high-gloss wet-look, premium condensation droplets, crispy baked texture. Vague
"a nice bottle" reads generic; "frosted glass with a sleek matte label and fine condensation"
reads commercial.

**Lighting handles:** high-key even with subtle sculpting shadows; butterfly key 45° + fill
board; directional high-contrast to rake texture; strong rim on edges; **frozen-motion
splash** (a signature look — product sharp center-frame while water/caramel/cream wraps from
behind, paired with bokeh particles).

**Camera:** medium format / 85mm f/1.4 / 85mm macro f/2.8 for surface detail; film emulation
(Kodak Portra, Fuji Pro 400H) for warmth.

**Background & copy space:** clean white seamless, deep black, or smooth gradient with bokeh
particles / marble with gold accents. For ads, reserve **negative space for copy** (top band
for a masthead, a clear side for the tagline).

> Worked example (frozen-motion product):
> A frosted-glass cosmetic tube standing upright, slightly tilted, 3:4. A dynamic water splash
> erupts and wraps around the tube; soft-blurred green foliage behind with floating droplets
> and bokeh. Sharp cinematic lighting, high contrast picking out the matte label and glass
> reflections. 85mm f/1.8, vivid natural color, hyper-real rendering, frozen mid-air motion.
> Clean lower third reserved for copy. 3:4, high resolution.

### e-commerce main image (product WITH a human model / on-body)
Two jobs at once: product accuracy **and** model identity. Front-load the identity lock
(feature-level — see the identity-lock rules above) or use a named JSON `identity_consistency`
block with priority "critical" listing face/body/hair match rules and "same person, not a
generic model." Specify the garment by sub-part (top vs. skirt vs. bag) so the engine doesn't
blend them.

Use the **JSON modular** form (`master_prompt` → `Module_1…N`) when one prompt must emit a
multi-image layout or a variant carousel — each module sets its own subject, material,
background and mood while global settings (resolution, palette, lighting mood) stay shared.
This keeps per-image rules from leaking into each other.

> Worked example (e-commerce, model + product):
> Use the uploaded face as the exact identity reference — preserve facial structure, eye color,
> eyebrows, nose, lips, jawline and natural asymmetries, no idealization. The same woman,
> waist-up, holding a pastel skincare bottle toward the camera in a bright minimalist studio.
> Cream knit top; product label sharp and legible. Soft high-key light, subtle sculpting
> shadows, clean white seamless with space for copy at the top. 85mm, true-to-life color,
> natural skin texture. 4:5, high resolution.
> *(Identity-critical → if the face drifts on a Gemini-class engine, run the same prompt on a faithful img2img engine.)*

---

## typography (poster / mockup — TEXT is the point)
Dominant blocks: text (mandatory, central), style, layout, framing.

Exploit text rendering. **Quote every word exactly**, name the language, set the hierarchy,
and describe type style + placement.

**Hierarchy:** state the size ladder — title (large/bold) → subtitle/bio (medium) → callout
labels (small, often with thin pointer lines). A spatial split helps: "text occupies the
right two-thirds, portrait the left third." A large decorative glyph (an oversized quotation
mark) anchors a quote card.

**Type style in one phrase:** "light-gold serif", "bold clean sans-serif", "handwritten
cursive in fountain-pen ink", "condensed 3D lettering". Add print texture for realism:
halftone dots, slight ink misregistration, embossed seal, aged ivory with foxing.

**Multilingual:** quote each language's exact string; a common pattern is a decorative tier
(e.g. Chinese calligraphy / a stamped seal) over a primary label tier (English). Author
attribution goes as a separate smaller line right after a quote.

> Worked example (quote card):
> A wide quote card on a warm brown background. Light-gold serif text reads "The only way to
> do great work is to love what you do", with a smaller line below: "—Steve Jobs." A large
> subtle quotation mark sits behind the text as an anchor. A portrait fades in on the left
> third; text fills the right two-thirds. Editorial magazine style, soft studio light.
> 16:9, high resolution.

Localization: add "render an additional version with all text translated to `<language>`,
keeping layout and colors identical."

### infographic (data / explainer layout)
A typography sub-mode where structured sections matter more than a hero image. Name the
sections explicitly and quote the labels. Common skeletons:
- **Vertical product/design sheet:** title block (top) → hero/left column (full-body model or
  product) → right "articulation / breakdown" panel → center macro callouts → modular styling
  column → accessories grid → color-swatch bar → spec block → a "Style Notes" box.
- **Exploded / layered:** a top→bottom axis with each layer labeled and quoted ("Cream",
  "Mango Puree", "Ice", "Glass") connected by thin pointer lines.
- **Bento module grid:** a hero module plus N info modules (benefits, how-to, metrics,
  who-it's-for); state the card treatment ("liquid-glass cards, ~85% transparent, whisper-thin
  borders, subtle drop shadow; background blurred behind the cards").
- **Sidebar / map:** a stat sidebar ("Population 59M · Language Italian · Currency Euro")
  beside a labeled map, with a footer strip of small scenes.
Quote every label verbatim and keep callout strings short so they render cleanly.

---

## grid (multi-panel collage, e.g. 2×2)
Dominant blocks: layout (panel-by-panel), identity lock (if a character recurs), then
subject/wardrobe/setting per panel.

**Declare the grid shape first** as the opening frame: "2×2 grid", "four-panel composition",
"asymmetric Bento, 16:9", or proportional splits ("hero card 28%, info 70%"). Then describe
**each panel separately** in a fixed pattern:
`[Panel position] ([background color]): [outfit/state]. [object held + any text on it].
[eye direction + expression + body lean]. [background elements + verbatim text].`

**Cross-panel consistency is the hard part:**
- If a character recurs, put a **bracketed identity-lock at the very head**, e.g.
  `[Key: retain original face structure; the character must be completely consistent with the
  uploaded reference]`, then repeat "the same woman/man" at each panel start.
- State the shared **camera + lighting once** for the whole grid ("clean makeup, ring light,
  85mm, f/1.8 across all panels") so the panels read as one shoot.
- If panels interact (puzzle pieces, a story), give each a **directional action** that
  converges ("moving it toward the center to connect"), and describe the **final composite**
  ("the four pieces form '2026' in the center").

> Worked example skeleton (identity-locked 2×2):
> [Key: retain original face structure; completely consistent with the uploaded reference]
> A 2×2 fashion-magazine studio grid of the same woman. Top-left (cobalt background): navy
> utility jacket, holds a piece labeled "20" toward center, focused. Top-right (rose): the
> same woman in a silk dress, piece "26", leaning in. Bottom-left (sage): linen, piece "New
> Year", soft smile. Bottom-right (gold): pushes the final piece, completing "2026 Happy New
> Year" in golden light. Shared ring-light, 85mm, f/1.8 across all four. 1:1, high resolution.

---

## reframe / local edit (operate on an existing image)
Dominant blocks: the edit instruction itself.

- Aspect change: "change aspect ratio to 1:1 by reducing background; the subject
  remains exactly locked in its current position."
- Relight: "relight the scene as if at blue-hour dusk, cool ambient light, warm
  practical lamps; keep composition and subject unchanged."
- Local swap/recolor: "change only the car's color to deep British racing green;
  leave everything else identical."

Keep edits surgical — name what changes and explicitly say the rest stays the same.

---

## Prose vs JSON
- **Prose** for most single-shot requests (portrait, scene, product, simple edits).
- **JSON-structured** when there are many independent constraints to keep separate:
  `grid`, dense `typography`, group shots, or any prompt with per-region rules. The
  `build_prompt.py` script can emit both from one spec.
