import { buildManifest, CATALOG_ID, CONTENT_TYPE } from "./manifest.ts";
import { getEvents } from "./rojadirecta.ts";
import { createMeta, createStreamsWithExtractor, proxyOrigin } from "./converters.ts";
import { sanitizeCatalogItems, sanitizeMeta } from "./stremio-schema.ts";
import { handleLocalProxy } from "./localProxy.ts";
import { handleArt } from "./artwork.ts";
import { logRequest, info, error, corsHeaders } from "./logger.ts";
import type { Event } from "./types.ts";

// Nuvio only reads the `Cache-Control` header (it ignores `cacheMaxAge` in the
// body) and Stremio obeys the header too. Stream URLs are extracted per request
// and their upstream tokens expire, so those must never be cached.
const CACHE = {
  manifest: "public, max-age=300",
  catalog: "public, max-age=60",
  meta: "public, max-age=60",
  stream: "no-store",
  none: "no-store",
} as const;

// Every response — JSON, images, errors — carries CORS: both protocols require
// `Access-Control-Allow-Origin: *` on all of them.
function jsonResponse(body: unknown, cache: string, status = 200) {
  return Response.json(body, {
    status,
    headers: { ...corsHeaders, "Cache-Control": cache },
  });
}

const REPO_URL = "https://github.com/PirateTokenThemeSong/rojadirecta-stremio";

function htmlResponse(origin: string, addonUrl: string) {
  const html = `
  <!DOCTYPE html>
  <html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Rojadirecta — Stremio &amp; Nuvio addon</title>
    <style>
      :root { color-scheme: dark; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center;
             background: #0e0e10; color: #e8e8ea;
             font: 16px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
      main { max-width: 640px; padding: 40px 24px; }
      img { display: block; width: 100%; max-width: 420px; border-radius: 10px; margin: 0 0 24px; }
      h1 { font-size: 1.5rem; margin: 0 0 4px; }
      p.lead { color: #9a9aa2; margin: 0 0 24px; }
      h2 { font-size: 0.8rem; text-transform: uppercase; letter-spacing: .08em;
           color: #9a9aa2; margin: 28px 0 8px; }
      code, .endpoint { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.85rem; }
      .endpoint { background: #17171a; border: 1px solid #26262b; border-radius: 6px;
                  padding: 8px 10px; margin: 6px 0; }
      a { color: #ff5a5a; }
      .addon { background: #17171a; border: 1px solid #26262b; border-left: 3px solid #d20808;
               border-radius: 6px; padding: 12px 14px; word-break: break-all; }
    </style>
  </head>
  <body>
    <main>
      <img src="${origin}/art/brand" alt="Rojadirecta">
      <h1>Rojadirecta</h1>
      <p class="lead">Live football from rojadirecta.eu, inside Stremio or Nuvio.</p>

      <h2>Add to Stremio or Nuvio</h2>
      <div class="addon"><code>${addonUrl}/manifest.json</code></div>
      <p>Paste that URL in Stremio → Addons → Install from URL, or in Nuvio →
         Settings → Content &amp; Discovery → Addons.</p>

      <h2>Endpoints</h2>
      <div class="endpoint">GET /manifest.json</div>
      <div class="endpoint">GET /catalog/tv/rojadirecta_live.json</div>
      <div class="endpoint">GET /meta/tv/rj:&lt;id&gt;.json</div>
      <div class="endpoint">GET /stream/tv/rj:&lt;id&gt;.json</div>

      <p>Docs and self-hosting: <a href="${REPO_URL}">${REPO_URL.replace("https://", "")}</a></p>
    </main>
  </body>
  </html>
  `;
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", ...corsHeaders },
  });
}

function notFound(req: Request, startTime: number) {
  logRequest(req, startTime, 404);
  return jsonResponse({ err: "not found" }, CACHE.none, 404);
}

interface AddonRequest {
  resource: string;
  type: string;
  id: string;
  extra: Record<string, string>;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    // Malformed percent-encoding: use the raw segment rather than failing.
    return segment;
  }
}

/**
 * Parse `/{resource}/{type}/{id}[/{extra}].json`.
 *
 * Two details matter for compatibility:
 *  - path segments are decoded **individually** (Nuvio sends `rj%3A123`,
 *    Stremio the bare `rj:123`; both must resolve to the same event),
 *  - the extras segment is parsed as a query string, so Nuvio's
 *    `search=night%20of&skip=100` keeps both keys instead of swallowing `skip`.
 *
 * Whatever query string the manifest was installed with is merged underneath
 * the path extras (Nuvio re-appends it to every request).
 */
function parseAddonPath(url: URL): AddonRequest | null {
  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0 || segments.length > 4) return null;

  const lastIndex = segments.length - 1;
  const last = segments[lastIndex]!;
  if (last.endsWith(".json")) {
    segments[lastIndex] = last.slice(0, -".json".length);
    if (segments[lastIndex] === "") segments.pop();
  }

  const decoded = segments.map((segment, index) =>
    // The extras segment stays encoded: URLSearchParams decodes its values, and
    // decoding it first would break values that contain an encoded `&`.
    index === 3 ? segment : safeDecode(segment),
  );

  const extra: Record<string, string> = {};
  for (const [key, value] of url.searchParams) extra[key] = value;
  const extrasSegment = decoded[3];
  if (extrasSegment !== undefined) {
    for (const [key, value] of new URLSearchParams(extrasSegment)) extra[key] = value;
  }

  return {
    resource: decoded[0] ?? "",
    type: decoded[1] ?? "",
    id: decoded[2] ?? "",
    extra,
  };
}

/** Accent- and case-insensitive key for search/genre matching. */
function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * Catalog extras. Both clients send `search`; Stremio's Discover filters on
 * `genre`, and both page with `skip`. `sport` is still honoured for links
 * handed out before the catalog switched from `sport` to `genre`.
 */
function selectEvents(events: Event[], extra: Record<string, string>): Event[] {
  let selected = events;

  const genre = fold(extra.genre ?? extra.sport ?? "");
  if (genre) selected = selected.filter((event) => fold(event.sport).includes(genre));

  const search = fold(extra.search ?? "");
  if (search) {
    selected = selected.filter((event) => fold(`${event.name} ${event.sport}`).includes(search));
  }

  const parsedSkip = Number(extra.skip);
  if (Number.isFinite(parsedSkip) && parsedSkip > 0) {
    selected = selected.slice(Math.floor(parsedSkip));
  }

  return selected;
}

async function findEvent(id: string): Promise<Event | undefined> {
  const events = await getEvents();
  // Ids are `rj:<site class>`; tolerate a client that stripped the prefix.
  return events.find((event) => event.id === id || event.id === `rj:${id}`);
}

async function handleManifest(req: Request, startTime: number) {
  logRequest(req, startTime, 200);
  return jsonResponse(buildManifest(proxyOrigin(new URL(req.url).origin)), CACHE.manifest);
}

async function handleStream(req: Request, startTime: number, { type, id }: AddonRequest) {
  if (type !== CONTENT_TYPE) {
    logRequest(req, startTime, 200);
    return jsonResponse({ streams: [] }, CACHE.stream);
  }

  const event = await findEvent(id);
  if (!event) {
    // Fail empty, never loudly: a stale id is a normal event, not an error.
    logRequest(req, startTime, 200);
    return jsonResponse({ streams: [] }, CACHE.stream);
  }

  const origin = new URL(req.url).origin;
  const streams = await createStreamsWithExtractor(event, origin);
  info(
    "stream",
    `${event.name} (${event.id}): ${streams.length}/${event.streams.length} direct`,
  );
  logRequest(req, startTime, 200);
  return jsonResponse({ streams }, CACHE.stream);
}

async function handleCatalog(req: Request, startTime: number, { type, id, extra }: AddonRequest) {
  if (type !== CONTENT_TYPE || id !== CATALOG_ID) {
    logRequest(req, startTime, 200);
    return jsonResponse({ metas: [] }, CACHE.catalog);
  }

  const events = await getEvents();
  const selected = selectEvents(events, extra);
  const origin = proxyOrigin(new URL(req.url).origin);
  const results = await Promise.allSettled(selected.map((event) => createMeta(event, origin)));
  const rendered: unknown[] = [];
  for (const result of results) {
    if (result.status === "fulfilled") rendered.push(result.value);
    else error("catalog", `meta failed: ${result.reason}`);
  }
  const metas = sanitizeCatalogItems(rendered);

  logRequest(req, startTime, 200);
  return jsonResponse({ metas }, CACHE.catalog);
}

async function handleMeta(req: Request, startTime: number, { type, id }: AddonRequest) {
  // Nuvio requires `meta` to be an object: a `{ meta: null }` body is a hard
  // failure there and fails a strict Stremio validator too. An id we cannot
  // describe is answered with 404, which every client treats as "no meta from
  // this addon" and nothing else.
  if (type !== CONTENT_TYPE) return notFound(req, startTime);

  const event = await findEvent(id);
  if (!event) return notFound(req, startTime);

  const meta = sanitizeMeta(await createMeta(event, proxyOrigin(new URL(req.url).origin)));
  if (!meta) return notFound(req, startTime);

  logRequest(req, startTime, 200);
  return jsonResponse({ meta }, CACHE.meta);
}

export async function handleRequest(req: Request): Promise<Response> {
  const startTime = Date.now();
  const url = new URL(req.url);

  if (req.method === "OPTIONS") {
    logRequest(req, startTime, 204);
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  // The addon protocol is GET-only; anything else is a client bug.
  if (req.method !== "GET" && req.method !== "HEAD") {
    logRequest(req, startTime, 405);
    return new Response("Method Not Allowed", { status: 405, headers: corsHeaders });
  }

  if (url.pathname.startsWith("/proxy/local")) {
    return handleLocalProxy(req);
  }

  // Artwork paths are repo file paths, not protocol segments: keep them raw and
  // let artwork.ts reject anything unsafe.
  if (url.pathname.startsWith("/art/")) {
    return handleArt(url.pathname);
  }

  if (url.pathname === "/" || url.pathname === "/index.html") {
    logRequest(req, startTime, 200);
    const origin = url.origin;
    return htmlResponse(origin, proxyOrigin(origin));
  }

  const request = parseAddonPath(url);
  if (!request) return notFound(req, startTime);

  switch (request.resource) {
    case "manifest":
      if (request.type || request.id) return notFound(req, startTime);
      return handleManifest(req, startTime);
    case "catalog":
      if (!request.id) return notFound(req, startTime);
      return handleCatalog(req, startTime, request);
    case "meta":
      if (!request.id) return notFound(req, startTime);
      return handleMeta(req, startTime, request);
    case "stream":
      if (!request.id) return notFound(req, startTime);
      return handleStream(req, startTime, request);
    default:
      return notFound(req, startTime);
  }
}
