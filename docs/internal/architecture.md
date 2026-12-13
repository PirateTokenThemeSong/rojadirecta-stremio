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
| `src/handler.ts` | Routing (per-segment id decoding, extras querystring), landing page, catalog/meta/stream handlers, CORS, `Cache-Control` |
| `src/manifest.ts` | Manifest + addon version, built per request for absolute artwork URLs |
| `src/rojadirecta.ts` | Listing fetch, charset sniffing, `parseEvents`, football filter, 5 min cache |
| `src/converters.ts` | `Event` → Stremio meta/streams, kick-off label, proxy selection |
| `src/extractors.ts` | Crawl to a playable URL, decode player configs, liveness probe |
| `src/proxy.ts` | External relay URL builder (EasyProxy contract) |
| `src/localProxy.ts` | `/proxy/local`: playlist rewriting, UA/Referer/Range forwarding |
| `src/posters.ts` | Team/competition/sport → artwork path in the logo repo |
| `src/artwork.ts` | `/art/*` renderer: 1280×720 JPEG, watermark, 300-entry cache |
| `src/stremio-schema.ts` | The Stremio ∩ Nuvio field set; every item is sanitized and re-checked against `@stremio-addon/zod` |
| `src/logger.ts` | CORS headers, leveled logs, request log line |
| `scripts/check-protocol.ts` | Live protocol-conformance check for both clients (`bun run check:protocol`) |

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
table: an id from a stale catalog is simply not found — `/stream` answers
`{ streams: [] }` and `/meta` answers 404. That is a known trade-off, not a bug
to "fix" casually — stable ids would need a hash of name + kick-off and a
re-lookup heuristic.

## Stream pipeline

1. `extractStream(sourceUrl)` crawls up to 3 levels deep (embed → player → api)
   inside a 15 s budget, following JS redirects, decoding base64/escaped iframes,
   and assembling playlists the player builds at runtime from the query string
   (`const src = '/' + s + '/index.m3u8'`), and collects `m3u8`/`mpd`/`mp4`
   candidates. A page that 403s the desktop Chrome UA is retried once as macOS —
   some WAFs behind these embeds only gate on that one string.
2. `isStreamLive(url, referer, userAgent)` fetches the candidate (6 s timeout) and
   keeps only playlists that actually answer — expired tokens are dropped here,
   not in the player. It probes with the UA the page was fetched with, because
   CDNs like the `:8443` HLS hosts mint a token bound to it.
3. Proxy choice, per candidate: the external relay is fetched once with a 6 s
   timeout. If it answers, the player gets the relay URL (better for geo-blocks);
   otherwise the URL is wrapped in `/proxy/local`, which fetches from the
   client's address with the page as `Referer`. That UA is carried through as the
   `ua` parameter and reused for every child playlist and segment — those tokens
   are UA-bound, so a hop that switched UA would 403 mid-playback.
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

## Protocol compatibility

The same endpoints answer **Stremio** and **Nuvio**, so every response has to be
legal in both protocols at once:

- Stremio — [protocol.md](https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/protocol.md)
  and the canonical zod schemas in `@stremio-addon/zod` (that is what a strict
  Stremio-side validator enforces, and it rejects `meta: null`);
- Nuvio — [addon protocol](https://nuvio.tv/docs/addon-protocol) and its parser
  code (`AddonManifestParser`, `HomeCatalogParser`, `MetaDetailsParser`,
  `StreamParser` in `tapframe/NuvioMobile`).

`src/stremio-schema.ts` therefore describes the **intersection**, and nothing
else ever leaves the addon:

| Area | Rule |
|---|---|
| content type | `tv` only: manifest `types`, catalog items and meta |
| `resources` | plain strings; manifest-level `types` + `idPrefixes` (`rj:`) apply to them |
| catalog extras | objects; only `search` and `skip` are declared (both clients send those), and `skip` is honoured by slicing the listing |
| catalog item / meta | `id`, `type`, `name`, `poster` non-empty; optional `posterShape` (`landscape`), `background`, `logo`, `description`, `releaseInfo`, `genres` — no other keys |
| stream | `url`, `name`, `title` only; one entry per live source, deduped by URL |
| missing event | `/stream` → `{ streams: [] }`, `/catalog` → `{ metas: [] }`, `/meta` → **404** (never `meta: null`) |
| headers | `Access-Control-Allow-Origin: *` on every response including errors and artwork (Nuvio requires it), plus `Cache-Control` (`no-store` for streams, 60 s catalog/meta, 300 s manifest) |
| ids | each path segment is decoded on its own, so Nuvio's `rj%3A123` and Stremio's `rj:123` resolve to the same event; the extras segment is parsed as a query string, so `search=a&skip=100` keeps both keys |

Two deliberate quirks:

- **`logo` is dropped on IP/`localhost` origins.** Stremio's canonical `logo`
  field is `z.httpUrl()`, which requires a hostname and rejects bare IPs and
  `localhost` — exactly what a self-hosted addon is usually reached on. Losing a
  decorative field beats having a strict validator reject the manifest or a
  whole catalog response. `poster` and `background` are plain strings in both
  protocols and are always sent.
- **Streams carry no `notWebReady`/`proxyHeaders` hints.** Playback goes through
  the external relay or `/proxy/local`, which injects UA/`Referer` itself, so no
  client-side header hint is needed.

`bun run check:protocol <base-url>` validates a live instance against all of
this: the canonical Stremio schemas on every response, the Nuvio rules on every
field, CORS everywhere, and the paging / search / encoded-id / 404 cases.
