# Internal: build, release, deploy

Everything here is for people changing the code. Users want
[Getting started](../getting-started.md).

## Prerequisites

- **Bun 1.4+** — runs the TypeScript directly, no bundler, no build step.
- **Docker** with buildx (only for images).

```bash
bun install
```

## Run and check

```bash
bun run start                 # port 7000
bun run dev                   # watch mode
PORT=7100 bun run start       # another port
DEBUG=true bun run start      # verbose extraction logs
bunx tsc --noEmit             # typecheck (the only "test" this repo has)
bun run check:protocol        # Stremio + Nuvio conformance, against a running instance
```

`check:protocol` defaults to `http://127.0.0.1:7000`; pass a base URL to point it
elsewhere (`bun run check:protocol https://roja.example.dev`), or set
`CHECK_STREAMS=0` to skip the slow stream crawl. It reports every failure, so
run it after touching `manifest.ts`, `handler.ts`, `converters.ts` or
`stremio-schema.ts`.

Smoke test by hand — all four should answer:

```bash
curl -s localhost:7000/manifest.json
curl -s localhost:7000/catalog/tv/rojadirecta_live.json | head -c 300
curl -sI localhost:7000/art/placeholder
curl -s localhost:7000/art/brand -o /dev/null -w '%{http_code}\n'
# encoded id (how Nuvio asks) and path extras (how both clients page)
curl -s 'localhost:7000/meta/tv/rj%3A2.json'
curl -s 'localhost:7000/catalog/tv/rojadirecta_live/search=roma&skip=0.json'
```

`/stream/tv/rj:<id>.json` needs a live event id from the catalog — it is the
slow, network-bound path.

## Image

```bash
docker build -t rojadirecta-stremio:dev .
docker run --rm -p 7000:7000 rojadirecta-stremio:dev
```

Multi-arch push (amd64 + arm64, for the Pi):

```bash
bun run docker:build-push
# = docker buildx build --platform linux/amd64,linux/arm64 \
#     -t ghcr.io/piratetokenthemesong/rojadirecta-stremio:latest --push .
```

Needs a builder with the arm64 emulator: `docker run --privileged --rm
tonistiigi/binfmt --install arm64`, then
`docker buildx create --name multi --use --bootstrap`.

The Dockerfile installs production dependencies, copies `src/`, `assets/` and
`tsconfig.json`, runs as the non-root `bun` user, and declares the healthcheck:

```
wget -qO- http://127.0.0.1:${PORT:-7000}/manifest.json
```

`127.0.0.1`, not `localhost`: alpine resolves `localhost` to `::1` while Bun
binds IPv4, so the check failed and containers were marked unhealthy while
serving fine. Do not "clean that up".

## Release

`.github/workflows/release.yml` runs on tags `v*`: typecheck, multi-arch image
push to GHCR, GitHub release with generated notes.

```bash
git tag v0.1.1
git push origin v0.1.1
```

Bump the version in **two** places before tagging — they must match the tag:
`package.json` and `src/manifest.ts` (`VERSION`, which is what Stremio shows and
uses to detect addon updates).

The image push authenticates with the `GHCR_TOKEN` + `GHCR_USER` repository
secrets (a token with `write:packages`). It is needed because the GHCR package
was created outside Actions and is not linked to this repository, so the
workflow's `GITHUB_TOKEN` is refused with `permission_denied: read_package`.
Rotate or drop the secret once the package is linked to the repo.

`.github/workflows/ci.yml` typechecks and builds the image on every push and PR.

## Deploying

Any Docker host works. The repo's `docker-compose.yml` is the reference:

```yaml
services:
  rojadirecta-stremio:
    image: ghcr.io/piratetokenthemesong/rojadirecta-stremio:latest
    ports: ["7000:7000"]
    environment:
      PUBLIC_URL: https://roja.example.dev
    restart: unless-stopped
```

On a private registry the deploying host needs credentials
(`docker login ghcr.io`) or the orchestrator's own registry-account entry;
otherwise `docker compose pull` answers `denied`.

Behind a reverse proxy keep `PUBLIC_URL` aligned with the public scheme/host —
absolute stream and artwork URLs are built from it, so a mismatch shows up as
broken posters and unplayable streams, not as a 5xx.

## Brand assets

`brand/banner.png` (README), `brand/logo_512.png` and its copy
`assets/brand.png` (served at `/art/brand`, used by the manifest) are generated
from `assets/rojadirecta.gif`:

```bash
bun run scripts/brand.ts
```

## Repo hygiene

The repo is public: no credentials, no internal hostnames, no tokens in code,
commit messages, or history.

- Every setting is an environment variable (`src/config.ts`); nothing is
  committed except `.env.example`, which only carries placeholders.
- `assets/` holds the watermark and the generated brand card. Artwork fetched at
  runtime is never committed.
- `test-seg.ts`-style scratch scripts with signed stream URLs must not be
  committed — those tokens are short-lived but real.
