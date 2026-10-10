import { corsHeaders } from "./logger.ts";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function resolve(u: string, base: string): string {
  try {
    return new URL(u, base).href;
  } catch {
    return u;
  }
}

export function buildLocalProxyUrl(
  target: string,
  referer: string | undefined,
  origin: string,
): string {
  const p = new URLSearchParams({ url: target });
  if (referer) p.set("referer", referer);
  return `${origin}/proxy/local?${p.toString()}`;
}

// Rewrite an HLS playlist so every child playlist / segment / key URL points
// back through our local proxy (preserving the browser UA + Referer the
// upstream CDN requires).
function rewritePlaylist(
  body: string,
  baseUrl: string,
  referer: string | undefined,
  origin: string,
): string {
  return body
    .split(/\r?\n/)
    .map((line) => {
      if (line.startsWith("#")) {
        return line.replace(
          /URI="([^"]*)"/gi,
          (_m, u) => `URI="${buildLocalProxyUrl(resolve(u, baseUrl), referer, origin)}"`,
        );
      }
      const t = line.trim();
      if (!t) return line;
      return buildLocalProxyUrl(resolve(t, baseUrl), referer, origin);
    })
    .join("\n");
}

export async function handleLocalProxy(req: Request): Promise<Response> {
  try {
    const url = new URL(req.url);
    const target = url.searchParams.get("url");
    const referer = url.searchParams.get("referer") || undefined;
    const origin = url.origin;

    if (!target || !/^https?:\/\//i.test(target)) {
      return new Response("missing url", { status: 400, headers: corsHeaders });
    }

    const headers: Record<string, string> = {
      "User-Agent": BROWSER_UA,
      Accept: "*/*",
    };
    if (referer) headers["Referer"] = referer;
    const reqOrigin = req.headers.get("origin");
    if (reqOrigin) headers["Origin"] = reqOrigin;
    const range = req.headers.get("range");
    if (range) headers["Range"] = range;

    const upstream = await fetch(target, {
      headers,
      redirect: "follow",
    });

    const contentType = upstream.headers.get("content-type") || "";
    const isM3u8 =
      /mpegurl|x-mpegurl/i.test(contentType) || target.toLowerCase().includes(".m3u8");

    if (isM3u8) {
      const body = await upstream.text();
      if (body.trimStart().startsWith("#EXTM3U")) {
        const rewritten = rewritePlaylist(body, target, referer, origin);
        return new Response(rewritten, {
          status: 200,
          headers: {
            "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-cache",
          },
        });
      }
    }

    // Non-playlist (segment / key / binary): stream straight through without
    // consuming the body (reading it would lock upstream.body).
    // Note: we intentionally do NOT forward the upstream Content-Length /
    // Content-Encoding. fetch() already decompresses the body, so the encoded
    // length would no longer match the bytes we send, causing the player to
    // stall waiting for bytes that never arrive. Let the runtime recompute it.
    const outHeaders: Record<string, string> = {
      "Content-Type": contentType || "application/octet-stream",
      "Access-Control-Allow-Origin": "*",
    };
    if (upstream.headers.get("accept-ranges"))
      outHeaders["Accept-Ranges"] = upstream.headers.get("accept-ranges")!;
    return new Response(upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.stack || e.message : String(e);
    console.error("[localProxy] error:", msg);
    return new Response("local proxy error: " + msg, {
      status: 500,
      headers: corsHeaders,
    });
  }
}
