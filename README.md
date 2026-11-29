<p align="center">
  <img src="brand/banner.png" alt="rojadirecta-stremio">
</p>

<h1 align="center">rojadirecta-stremio</h1>

<p align="center">Live football from rojadirecta, inside Stremio or Nuvio.</p>

A self-hosted addon that turns the [rojadirecta.eu](http://www.rojadirecta.eu/)
live listing into a browsable catalog: today's matches as poster cards, kick-off
times in `Europe/Rome`, and one stream entry per source that actually plays.
Works in Stremio and Nuvio from the same manifest URL. No accounts, no database
— one container, one port.

## What it does

- **Catalog** — every football event on the listing, with team/match posters,
  kick-off time, competition and a search box.
- **Artwork** — posters, team logos and competition logos from
  [qwertyuiop8899/logo](https://github.com/qwertyuiop8899/logo), re-rendered as
  16:9 cards with the rojadirecta wordmark; sport-themed fallback when a match
  has no artwork.
- **Streams** — the event page is crawled to the real `m3u8`, every candidate is
  probed, dead tokens are dropped, so you only see sources that are live.
- **Proxies** — an optional external relay (EasyProxy-style) for geo-blocks,
  plus a built-in `/proxy/local` fallback that rewrites playlists and forwards
  `Referer`/`Range` for CDNs that reject server IPs.
- **Fast repeat loads** — event listing cached for 5 minutes (configurable);
  artwork cached in memory and served `immutable`.

## Get started

```bash
docker compose up -d
```

Then in Stremio: **Addons → Install from URL** →
`http://localhost:7000/manifest.json`. In Nuvio: **Settings → Content &
Discovery → Addons**, same URL.

Self-hosting on a NAS or a Pi? Point Stremio at that host, or set `PUBLIC_URL`
if the client needs to reach the addon from outside your LAN.

→ [Getting started](docs/getting-started.md)

## Documentation

- [Getting started](docs/getting-started.md) — run it, install it, use it
- [Configuration](docs/configuration.md) — every environment variable
- [Troubleshooting](docs/troubleshooting.md) — empty catalog, no streams, posters
- [Internal docs](docs/internal/architecture.md) — pipeline, modules, and
  [build/release](docs/internal/build.md)

## Status

**v0.1.1** — football only, HLS-first, no TLS of its own (put a reverse proxy in
front if it is exposed). Stremio and Nuvio share one protocol-conformant API.
Unofficial: it indexes public links from rojadirecta.eu, hosts no video, and
ships no channels. Artwork belongs to its respective owners (rojadirecta
wordmark, the logo repository); the catalog uses event IDs that the site
regenerates, so a match opened after a refresh can come back empty.
