# Configuration

Everything is configured with environment variables; all of them are optional
and have defaults in `src/config.ts`. Copy [`.env.example`](../.env.example) to
`.env` when running with compose — compose reads it automatically.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `7000` | HTTP port |
| `ROJADIRECTA_URL` | `http://www.rojadirecta.eu/` | Listing page to scrape |
| `PROXY_URL` | *(empty)* | Base URL of an external relay (EasyProxy-compatible) |
| `PROXY_PASSWORD` | *(empty)* | Shared secret for that relay |
| `PUBLIC_URL` | *(empty)* | Base URL players use to reach this addon |
| `CACHE_TTL` | `300000` | Event listing cache, in milliseconds |
| `DEBUG` | *(off)* | `1`/`true` enables verbose extraction logs |

## `ROJADIRECTA_URL`

Any rojadirecta mirror works, e.g. `http://it.rojadirecta.eu/`. Two caveats:

- the first load after a restart always fetches the listing, so a typo shows up
  as an empty catalog and a scrape error in the logs;
- the Italian mirror labels the sport column in Italian (`CalcioCalcio`). The
  parser only knows the English/Spanish labels, so that mirror can return an
  empty catalog — stick to the default.

## `PROXY_URL` / `PROXY_PASSWORD`

Optional external relay used to fetch the stream when the CDN blocks the server
you run the addon on. The addon calls:

```
GET {PROXY_URL}/proxy/stream?url=<stream>&api_password=<PROXY_PASSWORD>&referer=<page>
```

Leave both empty to disable: every stream then goes straight to Stremio, or to
the built-in `/proxy/local` fallback when the CDN needs a browser `Referer`.
That fallback runs on the *client's* address, which is often what those CDNs
require, and it needs no configuration.

## `PUBLIC_URL`

Set it when the player cannot reach the addon at the address it was installed
with (phone/TV/remote). It is used verbatim for stream URLs, poster/logo URLs
and the manifest artwork; trailing slashes are trimmed.

```
PUBLIC_URL=https://roja.example.dev
```

If it is set to something the client cannot resolve, the catalog still loads and
posters break — check this first when art or playback fails only on one device.

## `CACHE_TTL`

How long the parsed event listing is kept in memory. The site refreshes its
useful content every few minutes; `300000` (5 min) is a good compromise between
freshness and not hammering the listing page.

## Single addon, no per-user config

The addon has no configuration page and no stored user state: the catalog is the
same for everyone and stream extraction is done per request. Run one instance
per network and share it with whoever needs it.
