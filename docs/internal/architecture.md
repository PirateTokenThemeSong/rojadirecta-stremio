# Internal: architecture

Everything here is for people changing the code. Users want
[Getting started](../getting-started.md).

## The short version

```
Stremio ──► /catalog  ──► scrape listing (cheerio) ──► Event[]
        ──► /meta     ──► resolveArtwork() ──► /art/poster|logo|placeholder
        ──► /stream   ──► crawl event sources ──► probe live ──► proxy pick ──► { streams }
        ──► playback  ──► external relay or /proxy/local ──► CDN
```

One Bun HTTP server (`src/index.ts`), no database, no state on disk. The only
caches are two in-memory maps (listing, artwork).

## Modules

| File | Role |
|---|---|
| `src/index.ts` | Bun server, port, `idleTimeout: 120` (extraction takes 30–60 s) |
| `src/handler.ts` | Routing, landing page, catalog/meta/stream handlers, CORS |
| `src/manifest.ts` | Manifest + addon version, built per request for absolute artwork URLs |
| `src/rojadirecta.ts` | Listing fetch, charset sniffing, `parseEvents`, football filter, 5 min cache |
| `src/converters.ts` | `Event` → Stremio meta/streams, kick-off label, proxy selection |
| `src/extractors.ts` | Crawl to a playable URL, decode player configs, liveness probe |
| `src/proxy.ts` | External relay URL builder (EasyProxy contract) |
| `src/localProxy.ts` | `/proxy/local`: playlist rewriting, UA/Referer/Range forwarding |
| `src/posters.ts` | Team/competition/sport → artwork path in the logo repo |
| `src/artwork.ts` | `/art/*` renderer: 1280×720 JPEG, watermark, 300-entry cache |
| `src/stremio-schema.ts` | Zod schemas; every meta/stream is sanitized before it leaves |
| `src/logger.ts` | CORS headers, leveled logs, request log line |

## Listing scrape

The listing is a table of `<span itemtype="schema.org/SportsEvent">` nodes. From
each: the CSS `class` becomes the event id (`rj:<class>`), `meta[startDate]` the
kick-off, the menu title the sport and competition, and the anchors the source
pages.

Two things are less obvious than they look:

- **Encoding.** The page is latin-1 (per `<meta charset>`) with no charset in the
  response header, and it mixes in UTF-8 menu labels. `decodeHtml()` sniffs the
  charset before decoding, `repairMojibake()` re-decodes double-encoded runs.
  Without both, `Atlético` and `Fútbol` come out broken.
- **Only football survives.** `isFootball()` keeps `football`/`fútbol` and drops
  `american football`. The catalog advertises a single sport because of it.

Event ids are the site's own CSS classes and change whenever it re-renders the
table: an id from a stale catalog is simply not found, and `/stream` answers
`{ streams: [] }`. That is a known trade-off, not a bug to "fix" casually —
stable ids would need a hash of name + kick-off and a re-lookup heuristic.

## Stream pipeline

1. `extractStream(sourceUrl)` crawls up to 3 levels deep (embed → player → api)
   inside a 15 s budget, following JS redirects and decoding base64/escaped
   iframes, and collects `m3u8`/`mpd`/`mp4` candidates.
2. `isStreamLive(url)` fetches the candidate (6 s timeout) and keeps only
   playlists that actually answer — expired tokens are dropped here, not in the
   player.
3. Proxy choice, per candidate: the external relay is fetched once with a 6 s
   timeout. If it answers, the player gets the relay URL (better for geo-blocks);
   otherwise the URL is wrapped in `/proxy/local`, which fetches from the
   client's address with a browser UA + the page as `Referer`.
4. `sanitizeStreams()` enforces the Stremio schema and dedupes nothing else —
   each working source is a separate entry, labelled by flag and bitrate.

Extraction runs on **every** stream request; there is no cache. Sources rotate
faster than any TTL worth having.

## Artwork

`resolveArtwork(event)` maps a match name to a path inside
[qwertyuiop8899/logo](https://github.com/qwertyuiop8899/logo): `<Home>_vs_<Away>.png`
for Serie A/B, else a team logo, else a competition logo, else a sport image,
else nothing. Team matching normalises accents/punctuation, strips club words
(`fc`, `cf`, `ssc`, …) and falls back to alias tables.

`/art/poster/<path>` re-renders with Jimp: cover-crop to 1280×720, or blurred
backdrop for square logo-only sources, then the rojadirecta wordmark at 28 % of
the width, bottom-right, JPEG q84. Results are cached by path (max 300, FIFO)
with `Cache-Control: immutable`, and concurrent requests for the same path share
one in-flight promise.

Images are fetched from `raw.githubusercontent.com` — **not** jsDelivr: the repo
is over the 50 MB CDN limit and un-cached files answer 403 there.

## What this addon is not

No scraping bypass, no custom player, no transcoding. If the upstream CDN
refuses both the server and the client IP, the match has no stream. Keep that
honest in the UI instead of adding retry loops.
