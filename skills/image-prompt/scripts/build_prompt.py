#!/usr/bin/env python3
"""
build_prompt.py — deterministic, engine-agnostic image-prompt assembler.

The creative content (vivid block descriptions) is the model's job. This script's
job is the boring, repeatable part: assemble filled blocks into a clean prose
prompt and a JSON-structured prompt, in the right order, with consistent
aspect-ratio / resolution phrasing, skipping empty blocks. Same input -> same
output, zero tokens spent re-deriving formatting.

SPEC SCHEMA (JSON file passed as the first argument):
{
  "category": "portrait|restyle|recompose|restore|group|scene|product|typography|grid|reframe",
  "identity_lock": false,          # true if a reference photo must be matched
  "subject": "string",             # required
  "wardrobe": "string",
  "setting": "string",
  "lighting": "string",
  "camera": "string",
  "style": "string",
  "text": {"words": "...", "language": "English", "placement": "..."},
  "aspect_ratio": "4:5",
  "resolution": "1K|2K|4K",
  "reference_images": 0            # informational, used for the settings note
}

USAGE:
  python3 build_prompt.py spec.json            # prose + JSON + settings note
  python3 build_prompt.py spec.json --prose    # prose prompt only
  python3 build_prompt.py spec.json --json      # JSON-structured prompt only
"""

import argparse
import json
import sys

# Block order is fixed; identity lock is prepended separately when set.
BLOCK_ORDER = ["subject", "wardrobe", "setting", "lighting", "camera", "style"]

IDENTITY_CLAUSE = (
    "Use the uploaded reference photo as the exact identity source. Keep the face "
    "completely consistent with it: preserve the exact facial structure and geometry, "
    "skin tone and texture, eye color and eye shape, eyebrows, nose, lips, jawline, "
    "hairline, and any natural asymmetries or distinguishing marks. Do NOT idealize, "
    "beautify, smooth, slim, or symmetrize the face — this must read as the same real "
    "person, not a generic or AI-perfected version."
)


def load_spec(path):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            spec = json.load(fh)
    except FileNotFoundError:
        sys.exit(f"Spec file not found: {path}")
    except json.JSONDecodeError as exc:
        sys.exit(f"Spec is not valid JSON: {exc}")
    if not spec.get("subject"):
        sys.exit("Spec is missing the required 'subject' field.")
    return spec


def text_sentence(text):
    """Render the in-image text block into one prose sentence, or '' if absent."""
    if not text or not text.get("words"):
        return ""
    words = text["words"].strip()
    lang = text.get("language", "English")
    placement = text.get("placement", "").strip()
    sentence = f'The image includes the text "{words}" rendered in {lang}'
    if placement:
        sentence += f", {placement}"
    return sentence + "."


def framing_sentence(spec):
    ar = spec.get("aspect_ratio")
    res = spec.get("resolution")
    parts = []
    if ar:
        parts.append(f"{ar} aspect ratio")
    if res:
        parts.append(str(res))
    return (", ".join(parts) + ".") if parts else ""


def _tidy(text):
    """Capitalize the first letter and ensure terminal punctuation."""
    text = text.strip()
    if not text:
        return text
    text = text[0].upper() + text[1:]
    return text if text[-1] in ".!?" else text + "."


def build_prose(spec):
    lines = []
    if spec.get("identity_lock"):
        lines.append(IDENTITY_CLAUSE)
    for key in BLOCK_ORDER:
        val = (spec.get(key) or "").strip()
        if val:
            lines.append(_tidy(val))
    t = text_sentence(spec.get("text"))
    if t:
        lines.append(t)
    fr = framing_sentence(spec)
    if fr:
        lines.append(fr)
    return " ".join(lines)


def build_json_prompt(spec):
    out = {"category": spec.get("category", "portrait")}
    if spec.get("identity_lock"):
        out["identity_lock"] = IDENTITY_CLAUSE
    for key in BLOCK_ORDER:
        val = (spec.get(key) or "").strip()
        if val:
            out[key] = val
    if spec.get("text") and spec["text"].get("words"):
        out["text"] = spec["text"]
    framing = {}
    if spec.get("aspect_ratio"):
        framing["aspect_ratio"] = spec["aspect_ratio"]
    if spec.get("resolution"):
        framing["resolution"] = spec["resolution"]
    if framing:
        out["framing"] = framing
    return out


def settings_note(spec):
    ar = spec.get("aspect_ratio", "—")
    res = spec.get("resolution", "—")
    refs = spec.get("reference_images", 0)
    note = f"Settings: aspect_ratio={ar}, resolution={res} (resolution is a hint; exact param varies by engine)"
    if refs:
        note += f", reference_images={refs}"
    return note


def main():
    ap = argparse.ArgumentParser(description="Assemble an engine-agnostic image prompt from a spec JSON.")
    ap.add_argument("spec", help="Path to spec JSON file")
    grp = ap.add_mutually_exclusive_group()
    grp.add_argument("--prose", action="store_true", help="Output prose prompt only")
    grp.add_argument("--json", action="store_true", help="Output JSON-structured prompt only")
    args = ap.parse_args()

    spec = load_spec(args.spec)

    if args.prose:
        print(build_prose(spec))
        return
    if args.json:
        print(json.dumps(build_json_prompt(spec), ensure_ascii=False, indent=2))
        return

    print("=== PROSE PROMPT (paste this into your image model) ===\n")
    print(build_prose(spec))
    print("\n=== JSON-STRUCTURED PROMPT (use for grids / dense text / many constraints) ===\n")
    print(json.dumps(build_json_prompt(spec), ensure_ascii=False, indent=2))
    print("\n=== " + settings_note(spec) + " ===")


if __name__ == "__main__":
    main()
