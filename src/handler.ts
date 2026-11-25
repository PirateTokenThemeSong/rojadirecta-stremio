import { manifest } from "./manifest.ts";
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

function htmlResponse() {
  const html = `
  <!DOCTYPE html>
  <html>
  <head>
    <title>Rojadirecta Stremio Addon</title>
    <style>
      body { font-family: sans-serif; max-width: 600px; margin: 50px auto; padding: 20px; }
      h1 { color: #D20808; }
      .endpoint { background: #f5f5f5; padding: 10px; margin: 10px 0; border-radius: 4px; font-family: monospace; }
    </style>
  </head>
  <body>
    <h1>Rojadirecta Stremio Addon</h1>
    <p>Addon for watching live sports streams from <a href="http://www.rojadirecta.eu">rojadirecta.eu</a></p>

    <h2>Endpoints</h2>
    <div class="endpoint">GET /manifest.json</div>
    <div class="endpoint">GET /stream/:type/:id</div>
    <div class="endpoint">GET /catalog/:type/:id</div>
    <div class="endpoint">GET /meta/:type/:id</div>

    <h2>Installation</h2>
    <p>Add this URL to Stremio: <code>http://localhost:7000/manifest.json</code></p>
    <p>For remote access, use your public IP or tunnel (ngrok, cloudflare tunnel, etc.)</p>
  </body>
  </html>
  `;
  return new Response(html, {
    headers: { "Content-Type": "text/html", ...corsHeaders },
  });
}

async function handleManifest(req: Request, startTime: number) {
  logRequest(req, startTime, 200);
  return jsonResponse(manifest);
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
    return htmlResponse();
  }

  logRequest(req, startTime, 404);
  return new Response("Not Found", { status: 404, headers: corsHeaders });
}
