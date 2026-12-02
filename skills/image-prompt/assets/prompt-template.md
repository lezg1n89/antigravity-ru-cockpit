# Fill-in template

## Prose skeleton (fill each line; delete blocks that don't apply)

```
[IDENTITY LOCK — only if a reference photo is supplied]
Keep the face and identity exactly consistent with the uploaded reference photo.

[SUBJECT] ...
[WARDROBE & PROPS] ...
[SETTING] ...
[LIGHTING] ...
[CAMERA & OPTICS] ...
[STYLE] ...
[TEXT IN IMAGE] reads "..." in <language>, placed ...
[FRAMING] <aspect ratio>, <resolution>.
```

## Spec JSON (feed this to scripts/build_prompt.py)

Only `category` and `subject` are required; include whatever other blocks apply.

```json
{
  "category": "portrait",
  "identity_lock": false,
  "subject": "",
  "wardrobe": "",
  "setting": "",
  "lighting": "",
  "camera": "",
  "style": "",
  "text": { "words": "", "language": "English", "placement": "" },
  "aspect_ratio": "4:5",
  "resolution": "2K",
  "reference_images": 0
}
```

Run:

```bash
python3 scripts/build_prompt.py spec.json          # prints prose + JSON prompt
python3 scripts/build_prompt.py spec.json --json    # JSON prompt only
python3 scripts/build_prompt.py spec.json --prose   # prose only
```
