---
name: images
description: Add, replace or optimise photos and graphics on the landing so every one is served as AVIF and WebP (tools/images.mjs converts and fixes the markup). Use when the user adds a photo, logo or screenshot, asks to "dodaj zdjęcie", "podmień zdjęcie", "convert to webp/avif", or when a check says an image has no AVIF/WebP version.
---

# images

Rule: every `<img>` on the pages whose file is JPG, PNG or GIF also has an `.avif` and a `.webp` next to it, inside a `<picture>`:

```html
<picture><source type="image/avif" srcset="img/x.avif"><source type="image/webp" srcset="img/x.webp"><img src="img/x.jpg" alt="…" width="1200" height="800" loading="lazy"></picture>
```

The JPG/PNG stays as the fallback (and for og:image / JSON-LD, which need it). `og.png` and the icons in `src/` are not converted.

## Adding a photo
1. Put the original in `src/img/<folder>/` with a lowercase-hyphen name (`salon-01.jpg`). Too big? Shrink it first so the longest side is at most about 2400 px (`sips -Z 2400 file.jpg` on a Mac); for a smaller slot, make a `-700` copy and use `srcset` like the existing pages do.
2. Write a plain `<img src="…" alt="…" width height>` (real pixel size, `loading="lazy"` below the fold, `fetchpriority="high"` for the main photo at the top). Alt text: what is in the photo, in the page's language; `alt=""` for decoration.
3. Run `node tools/images.mjs`. It makes `.avif` and `.webp`, turns phone photos upright (EXIF), and wraps the `<img>` in `<picture>` (copying `srcset`/`sizes`). Exit code 2 just means "files were made".
4. Look at the page in the preview (375px and desktop): the image is sharp, the right way up, nothing moved. Logos with thin lines can soften in AVIF; if one does, re-encode that one losslessly: `cwebp -lossless x.png -o x.webp` and `avifenc -l x.png x.avif`.
5. `node tools/verify.mjs`, then commit the original and both new files together.

## Replacing a photo
Overwrite the JPG/PNG, **delete its old `.avif` and `.webp`** (otherwise the old picture stays online), run `node tools/images.mjs`.

## Where the checks run
- `tools/check.mjs` (pre-commit, CI): fails on an image with no AVIF/WebP version.
- `tools/verify.mjs` (and the Stop hook) runs `tools/images.mjs` first outside CI, so missing versions are made automatically; that run fails once to say new files need committing.
- Not handled automatically (reported, fix by hand): images in CSS `url()`, a `<picture>` with art-direction `<source media>`, remote images.

## Encoders
`cwebp` and `avifenc` (`brew install webp libavif`), `ffmpeg` as a fallback and for rotated phone photos (`brew install ffmpeg`). `node tools/doctor.mjs` says what is missing.
