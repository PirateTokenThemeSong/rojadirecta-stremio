# Troubleshooting

Start with the container logs — most failures are a single line there:

```bash
docker logs -f rojadirecta-stremio
# DEBUG=true for per-stream extraction detail
```

## Stremio or Nuvio says the addon could not be installed

`curl http://<host>:7000/manifest.json` must return JSON. If it does not:

- wrong port — the container listens on `7000` *inside*; the published mapping
  is what you set in compose;
- the reverse proxy strips/mangles the path — the addon needs plain
  `/manifest.json`, `/catalog/...`, `/stream/...`, `/art/...`;
- `PUBLIC_URL` is set to a host the client cannot resolve. Manifest and stream
  URLs are absolute, so a wrong value breaks installation and playback while
  the server itself is fine;
- the client validates the response strictly. `bun run check:protocol
  http://<host>:7000` re-checks a live instance against both protocols
  (Stremio's canonical zod schemas and Nuvio's parser rules) and names the
  field that is wrong.

## The catalog is empty

- **The scrape failed.** The log shows `Error fetching rojadirecta:` — the site
  blocked the IP, changed its markup, or is down. Wait a minute: the listing is
  re-fetched at most once per `CACHE_TTL`.
- **Wrong mirror.** `it.rojadirecta.eu` labels the sport column in Italian and
  the parser does not recognise it, so nothing passes the football filter. Use
  the default `http://www.rojadirecta.eu/`.
- **Nothing on today.** The listing is event-driven: at 4 AM it really is empty.

## A match plays nothing (0 streams)

The addon crawls the event page on every request and probes each source, so an
empty result means the upstream links are dead, expired or geo-blocked:

- event IDs come from the site's CSS classes and change on refresh. A match
  opened from a stale catalog can point at an event that no longer exists —
  reload the catalog and open it again;
- players are iframes with short-lived tokens; a match that worked five minutes
  ago may legitimately have nothing left;
- sources on non-standard ports or behind an IP block fail server-side — add an
  external relay (`PROXY_URL`) or rely on `/proxy/local`, which fetches from the
  client's own address.

## The stream loads but stalls or never starts

- **Plain HTTP from a phone/TV**: many Stremio builds refuse `http://` remote
  streams. Put HTTPS in front and set `PUBLIC_URL`.
- **Seeking broken or immediate stop**: the CDN does not answer `Range`
  requests through the proxy. Try another source.
- **`/proxy/local` in the URL**: that is intentional — the CDN rejected the
  server but accepts the client.

## Posters or logos are missing

Artwork comes from
[qwertyuiop8899/logo](https://github.com/qwertyuiop8899/logo) through
`raw.githubusercontent.com`, then is re-rendered on `/art/poster/<path>`:

- a match with no artwork in the repo falls back to the competition logo, then
  to the sport image, then to `/art/placeholder` — a watermark card, not an
  error;
- `/art/placeholder` returning 404 means the container was built without
  `assets/` (the Dockerfile copies it; a home-made image may not);
- posters are cached in memory (300 entries) and by the client for a week. A
  fixed/renamed artwork path needs a new path or a client cache clear;
- the addon *icon* is missing when the addon is reached on a bare IP or
  `localhost`. Stremio validates `logo` as a hostname URL and rejects those, so
  it is omitted instead of risking the whole manifest — put a domain in front
  and it comes back.

## The container is `unhealthy`

The healthcheck is `wget http://127.0.0.1:$PORT/manifest.json`. If it fails:

- `PORT` differs between the environment and the published port;
- you are running an image built before the healthcheck switched from
  `localhost` to `127.0.0.1` — in alpine `localhost` resolves to `::1` while
  Bun binds IPv4, so the check could never pass.

## Names look garbled (`Atl�tico`, `FÃºtbol`)

The listing mixes encodings: event names are latin-1, some labels are UTF-8, and
the response has no charset header. The parser sniffs `<meta charset>` and
repairs double-decoded runs; if you see this on a different mirror, open an
issue with the page URL — another label/encoding pair is probably in play.

## Everything is slow on the first open

Expected. One match can fan out to dozens of upstream fetches (embed page →
player page → playlist → segment probe) with a 15 s budget and a 6 s proxy
check per source. Subsequent catalog loads hit the 5-minute cache. `DEBUG=true`
shows which sources are being tried.

## I want to start over

```bash
docker compose down
docker compose pull && docker compose up -d
```

There is no state on disk: the only cache is in memory.
