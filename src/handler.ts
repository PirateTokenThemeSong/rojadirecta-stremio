import { buildManifest } from "./manifest.ts";
import { getEvents } from "./rojadirecta.ts";
import { createMeta, createStreamsWithExtractor, proxyOrigin } from "./converters.ts";
import { sanitizeMeta, sanitizeStreams } from "./stremio-schema.ts";
import { handleLocalProxy } from "./localProxy.ts";
import { handleArt } from "./artwork.ts";
import { logRequest, info, corsHeaders } from "./logger.ts";
import type { Event } from "./types.ts";

function normalizePath(req: Request): { path: string; url: URL } {
  const url = new URL(req.url);
  let path = url.pathname;
  path = path.replace(/\.json$/, "");
  path = decodeURIComponent(path);

  const pathParts = path.split("/");
  if (pathParts.length > 4) {
    const lastPart = pathParts[pathParts.length - 1];
    if (lastPart && lastPart.includes("=")) {
      const [key, value] = lastPart.split("=");
      if (key && value !== undefined) {
        url.searchParams.set(key, value);
      }
      pathParts.pop();
      path = pathParts.join("/");
    }
  }

  return { path, url };
}

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return Response.json(body, {
    ...init,
    headers: { ...corsHeaders, ...init.headers },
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
    <title>Rojadirecta — Stremio addon</title>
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
      <p class="lead">Live sport from rojadirecta.eu, inside Stremio.</p>

      <h2>Add to Stremio</h2>
      <div class="addon"><code>${addonUrl}/manifest.json</code></div>
      <p>Paste that URL in Stremio → Addons → Install from URL.</p>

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

async function handleManifest(req: Request, startTime: number) {
  logRequest(req, startTime, 200);
  return jsonResponse(buildManifest(proxyOrigin(new URL(req.url).origin)));
}

async function handleStream(req: Request, startTime: number, id: string) {
  const events = await getEvents();
  const event = events.find((e: Event) => e.id === id);

  if (!event) {
    logRequest(req, startTime, 200);
    return jsonResponse({ streams: [] });
  }

  const origin = new URL(req.url).origin;
  const streams = sanitizeStreams(await createStreamsWithExtractor(event, origin));
  info(
    "stream",
    `${event.name} (${event.id}): ${streams.length}/${event.streams.length} direct`,
  );
  logRequest(req, startTime, 200);
  return jsonResponse({ streams });
}

async function handleCatalog(
  req: Request,
  startTime: number,
  catalogId: string,
  extra: Record<string, string>,
) {
  if (catalogId !== "rojadirecta_live") {
    logRequest(req, startTime, 200);
    return jsonResponse({ metas: [] });
  }

  const events = await getEvents();
  let filtered = events;
  const sport = extra.sport?.toLowerCase();
  if (sport) {
    filtered = filtered.filter((e) => e.sport.toLowerCase().includes(sport));
  }

  const search = extra.search?.toLowerCase();
  if (search) {
    filtered = filtered.filter(
      (e) =>
        e.name.toLowerCase().includes(search) || e.sport.toLowerCase().includes(search),
    );
  }

  logRequest(req, startTime, 200);
  const origin = proxyOrigin(new URL(req.url).origin);
  const metas = (
    await Promise.all(
      filtered.map(async (event) => sanitizeMeta(await createMeta(event, origin))),
    )
  ).filter((m): m is Record<string, unknown> => m !== null);
  return jsonResponse({ metas });
}

async function handleMeta(req: Request, startTime: number, id: string) {
  const events = await getEvents();
  const event = events.find((e: Event) => e.id === id);

  if (!event) {
    logRequest(req, startTime, 200);
    return jsonResponse({ meta: null });
  }

  const meta = sanitizeMeta(
    await createMeta(event, proxyOrigin(new URL(req.url).origin)),
  );
  logRequest(req, startTime, 200);
  return jsonResponse({ meta: meta ?? null });
}

export async function handleRequest(req: Request): Promise<Response> {
  const startTime = Date.now();

  if (req.method === "OPTIONS") {
    logRequest(req, startTime, 204);
    return new Response(null, { headers: corsHeaders });
  }

  if (new URL(req.url).pathname.startsWith("/proxy/local")) {
    return handleLocalProxy(req);
  }

  const { path, url } = normalizePath(req);

  if (path.startsWith("/art/")) {
    return handleArt(path);
  }

  if (path === "/manifest") return handleManifest(req, startTime);

  if (path.startsWith("/stream/")) {
    const id = path.split("/")[3] || "";
    return handleStream(req, startTime, id);
  }

  if (path.startsWith("/catalog/")) {
    const catalogId = path.split("/")[3] || "";
    const extra = Object.fromEntries(url.searchParams.entries());
    return handleCatalog(req, startTime, catalogId, extra);
  }

  if (path.startsWith("/meta/")) {
    const id = path.split("/")[3] || "";
    return handleMeta(req, startTime, id);
  }

  if (path === "/" || path === "/index.html") {
    logRequest(req, startTime, 200);
    const origin = new URL(req.url).origin;
    return htmlResponse(origin, proxyOrigin(origin));
  }

  logRequest(req, startTime, 404);
  return new Response("Not Found", { status: 404, headers: corsHeaders });
}
