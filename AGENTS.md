# AGENTS.md

## What this is

`rojadirecta-stremio` — a self-hosted Stremio addon for live football scraped
from rojadirecta.eu. Bun + TypeScript, no build step, one HTTP server, in-memory
caches only. Football is the only sport currently scraped, on purpose.

## Layout

- `src/rojadirecta.ts` — listing fetch, charset repair, parser, 5 min cache.
  Change parsers here, never in the handler.
- `src/extractors.ts` — crawl from an event source to a playable URL. Depth,
  budget and timeouts live at the top; they are tuned, not arbitrary.
- `src/converters.ts` — `Event` → Stremio meta/streams, kick-off labelling,
  proxy selection (external relay first, `/proxy/local` fallback).
- `src/proxy.ts` / `src/localProxy.ts` — the two ways a stream reaches a player.
- `src/posters.ts` / `src/artwork.ts` — artwork resolution and the `/art/*`
  renderer (Jimp). The repo assets are fetched from `raw.githubusercontent.com`,
  not jsDelivr (repo > 50 MB, jsDelivr 403s un-cached files).
- `src/stremio-schema.ts` — Zod schemas. Everything leaving the addon is
  sanitized; do not hand Stremio raw objects.
- `src/manifest.ts` — version and catalog definition, built per request so
  artwork URLs are absolute.
- `assets/` — watermark + generated brand card. `scripts/brand.ts` regenerates
  `brand/` and `assets/brand.png`.
- `docs/` — user manual. `docs/internal/` — architecture and build/release.

## Conventions

- **Secrets stay out of the repo.** Repo is public: no tokens, no proxy
  passwords, no internal hostnames — not in code, not in commit messages, not in
  history. Everything configurable is an environment variable in
  `src/config.ts`, documented in `docs/configuration.md` and `.env.example`
  (placeholders only).
- **Football only.** `isFootball()` filters the listing; the manifest advertises
  a single sport to match. Adding sports means touching both.
- **Fail empty, not loudly.** A missing event or a dead source returns
  `{ streams: [] }`; never throw at the client. Log with the `logger` helpers.
- **Artwork never breaks the catalog.** Unknown paths fall back to competition →
  sport → `/art/placeholder`. Keep that chain.
- **Docs split.** `README.md` is a landing page: no instructions, no build
  commands. `docs/` is the user manual. `docs/internal/` is for contributors.
  Update the matching doc when behaviour changes; don't grow the README.
- **Version bumps in two places.** `package.json` and `src/manifest.ts`
  (`VERSION`) must match the release tag.

## Build & verify

```bash
bun install
bunx tsc --noEmit                  # typecheck
bun run start                      # then curl /manifest.json, /catalog/..., /art/*
bun run check:protocol             # Stremio + Nuvio schema check, live instance
docker build -t rojadirecta-stremio:dev .
```

There are no unit tests: verify against the live site. Extraction and artwork
are network paths — check `/catalog` (parser), a `/stream` for one live event
(extraction + proxy) and `/art/poster/SerieA/inter_vs_genoa.png` (artwork).
`check:protocol` covers the wire format for both clients (Stremio's canonical
zod schemas + Nuvio's parser rules); run it whenever a response shape changes.

## Workflow

After **every** change:

1. typecheck and run the smoke checks above,
2. commit with a short imperative message,
3. push to `origin main`.

Do not batch unrelated work; do not leave the tree dirty when you stop.
