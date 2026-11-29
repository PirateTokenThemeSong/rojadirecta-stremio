# Getting started

You need something to run the addon (Docker, or Bun directly) and Stremio or
Nuvio on the device you watch on.

## Run it

### Docker (recommended)

`docker-compose.yml` in the repo pulls the published multi-arch image:

```bash
git clone https://github.com/PirateTokenThemeSong/rojadirecta-stremio.git
cd rojadirecta-stremio
cp .env.example .env     # optional, only if you need overrides
docker compose up -d
```

Without compose:

```bash
docker run -d --name rojadirecta \
  -p 7000:7000 \
  ghcr.io/piratetokenthemesong/rojadirecta-stremio:latest
```

The container serves on port `7000` and its healthcheck hits `/manifest.json`.

### From source

```bash
bun install
bun run start      # bun run dev for watch mode
```

Requires Bun 1.4+. There is no build step — Bun runs the TypeScript directly.

## Install in Stremio

1. Open Stremio → **Addons**.
2. Paste the manifest URL in **Install from URL**:

   ```
   http://localhost:7000/manifest.json
   ```

3. The **Live Football** catalog appears in the Board/Discover section.

If Stremio runs on another device, replace `localhost` with the address that
device can reach — see below.

## Install in Nuvio

Nuvio reads the same manifest:

1. Open Nuvio → **Settings → Content & Discovery → Addons** (or, on
   [nuvio.tv](https://nuvio.tv), **Account → Addons**).
2. Paste `http://localhost:7000/manifest.json`.
3. **Live Football** appears on Home; the Search screen queries it too, because
   the catalog declares the `search` extra.

## Use it

- **Catalog** — one card per match: poster, kick-off time (Europe/Rome), and a
  description with the sport and the match name. The catalog declares `search`
  (team or sport, accent- and case-insensitive) and `skip` (paging): both
  Stremio and Nuvio use them.
- **Streams** — open a match and pick a source. Each entry is labelled with the
  language flag and the source bitrate when the site advertises one; the
  addon already dropped the ones that did not play at request time.
- **First open is slow.** Streams are extracted on demand (the site rotates the
  player iframes constantly), so a match can take 10–40 s the first time.
  Catalogs are cached for 5 minutes; artwork is cached and served `immutable`.
- **Stale ids.** rojadirecta regenerates event ids on every listing refresh: a
  match opened from an old catalog answers with no streams (streams) or a 404
  (details page). Reload the catalog and open it again.

## From another device (phone, TV, another PC)

Streams and posters must be reachable by the *player*, not just by the addon.
Set `PUBLIC_URL` to the address the client can reach and restart:

```bash
PUBLIC_URL=https://roja.example.dev docker compose up -d
```

That is usually a reverse proxy or a tunnel in front of port 7000 (HTTPS
strongly recommended — Stremio on Android refuses plain-HTTP remote streams in
some builds). Manifest, catalog and stream URLs all use `PUBLIC_URL` when it is
set; otherwise they mirror the host used to reach the addon.

## Updating

```bash
docker compose pull && docker compose up -d
```

Stremio and Nuvio cache manifests and catalogs: reopen the addon, or remove and
reinstall it, if a fresh deploy does not show up.

→ Next: [Configuration](configuration.md)
