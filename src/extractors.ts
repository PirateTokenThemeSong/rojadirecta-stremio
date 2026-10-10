import * as cheerio from "cheerio";
import { debug, info, ok, error } from "./logger.ts";

export interface ExtractedStream {
  url: string;
  title: string;
  isDirect: boolean;
  referer?: string;
}

const FETCH_TIMEOUT = 10000;
const CRAWL_BUDGET = 15000;
const MAX_DEPTH = 3;

async function fetchHtml(
  url: string,
  referer: string | undefined,
  signal: AbortSignal,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
  // Chain with the parent signal so a budget expiry aborts in-flight fetches.
  const onParentAbort = () => controller.abort();
  if (signal.aborted) controller.abort();
  else signal.addEventListener("abort", onParentAbort, { once: true });

  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Referer": referer || url,
        "Accept":
          "text/html,application/xhtml+xml,application/xml;q=0.9,application/vnd.apple.mpegurl;q=0.8,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      redirect: "follow",
      signal: controller.signal,
    });

    const contentType = res.headers.get("content-type") || "";
    if (
      contentType.includes("mpegurl") ||
      contentType.includes("mpd") ||
      contentType.includes("mp4")
    ) {
      return `#DIRECT ${url}`;
    }

    const text = await res.text();
    if (text.startsWith("#EXTM3U")) {
      return `#DIRECT ${url}`;
    }
    return text;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onParentAbort);
  }
}

// Some embedders (e.g. dollardescent.net used by futbolandres) hide the real
// playlist inside a `window._econfig` blob: base64 -> split into 4 chunks ->
// drop the 4th char of each -> base64 again -> JSON. The decoded object holds
// `stream_url` (P2P) and `stream_url_nop2p` (direct CDN) m3u8 URLs.
function decodeEconfig(html: string): Record<string, any> | null {
  const m = html.match(
    /window\._econfig\s*=\s*["']([A-Za-z0-9+/=_\-]+)["']/,
  );
  if (!m) return null;
  try {
    const input = m[1];
    const s0 = atob(input);
    const chunk = Math.floor(s0.length / 4);
    const parts: string[] = [];
    let pos = 0;
    for (let i = 0; i < 4; i++) {
      parts.push(s0.substring(pos, pos + chunk));
      pos += chunk;
    }
    const perm = [0x2, 0x0, 0x3, 0x1];
    const out: string[] = [];
    for (let i = 0; i < 4; i++) {
      let p = parts[i];
      p = p.slice(0, 3) + p.slice(4);
      out[perm[i]] = atob(p);
    }
    const final = atob(out.join(""));
    return JSON.parse(final);
  } catch {
    return null;
  }
}

function decodeJsEscapes(s: string): string {
  return s
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .replace(/&amp;/g, "&")
    .replace(/&#38;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

export function extractDirectFromHtml(
  html: string,
  baseUrl: string,
): ExtractedStream[] {
  const streams: ExtractedStream[] = [];

  if (html.startsWith("#DIRECT ")) {
    const url = html.slice("#DIRECT ".length);
    streams.push({
      url,
      title: "Direct Stream",
      isDirect: true,
      referer: baseUrl,
    });
    return streams;
  }

  const $ = cheerio.load(html);

  // 1. Direct video sources
  $("video source").each((_, el) => {
    const src = $(el).attr("src");
    if (src) {
      const url = new URL(decodeJsEscapes(src), baseUrl).href;
      if (url.match(/\.(m3u8|mp4|mpd)($|\?)/i)) {
        streams.push({
          url,
          title: "Direct Stream",
          isDirect: true,
          referer: baseUrl,
        });
      }
    }
  });

  // 2. Look for m3u8/mp4 in scripts AND anywhere in the raw HTML (some
  //    hosts embed the playlist URL outside of <script> tags).
  const scripts = $("script")
    .map((_, el) => $(el).html())
    .get()
    .join("\n");
  const haystacks = [scripts, html];

  const patterns = [
    /https?:\/\/[^"'\s)]+\.(m3u8|mp4|mpd)(?:\?[^"'\s)]*)?/gi,
    /(?:source|file|stream|hls|dash|playlist|m3u8|playbackURL|videoUrl|streamUrl|hlsUrl)\s*[:=]\s*["']([^"']+\.(?:m3u8|mp4|mpd)(?:\?[^"'\s]*)?)["']/gi,
    /(?:source|file|stream|hls|dash|playlist|playbackURL|videoUrl|streamUrl|hlsUrl)\s*[:=]\s*["']([^"']+)["']/gi,
  ];

  for (const haystack of haystacks) {
    for (const pattern of patterns) {
      let match;
      while ((match = pattern.exec(haystack)) !== null) {
        const rawUrl = match[1] || match[0];
        const url = decodeJsEscapes(rawUrl);
        if (url && (url.includes(".m3u8") || url.includes(".mp4") || url.includes(".mpd"))) {
          const fullUrl = decodeJsEscapes(new URL(url, baseUrl).href);
          if (!streams.some((s) => s.url === fullUrl)) {
            streams.push({
              url: fullUrl,
              title: "Extracted Stream",
              isDirect: true,
              referer: baseUrl,
            });
          }
        }
      }
    }
  }

  // 3. Obfuscated `window._econfig` blob (dollardescent / futbolandres chain).
  const cfg = decodeEconfig(html);
  if (cfg) {
    const candidates = [cfg.stream_url_nop2p, cfg.stream_url].filter(
      (u): u is string => typeof u === "string" && u.length > 0,
    );
    for (const raw of candidates) {
      try {
        const fullUrl = decodeJsEscapes(new URL(raw, baseUrl).href);
        if (
          fullUrl.includes(".m3u8") ||
          fullUrl.includes(".mp4") ||
          fullUrl.includes(".mpd")
        ) {
          if (!streams.some((s) => s.url === fullUrl)) {
            streams.push({
              url: fullUrl,
              title: "Extracted Stream",
              isDirect: true,
              referer: baseUrl,
            });
          }
        }
      } catch {
        /* ignore malformed url */
      }
    }
  }

  if (streams.length > 0) {
    ok("extract", `direct streams @ ${baseUrl}:`, streams.map((s) => s.url));
  }

  return streams;
}

function getIframes(html: string, baseUrl: string): string[] {
  const $ = cheerio.load(html);
  const iframes = $("iframe")
    .map((_, el) => $(el).attr("src"))
    .get()
    .filter(Boolean) as string[];
  const result: string[] = [];
  for (const iframe of iframes) {
    try {
      const fullUrl = new URL(iframe, baseUrl).href;
      // Skip embedding the same page we came from to avoid loops.
      if (fullUrl !== baseUrl) result.push(fullUrl);
    } catch {
      /* ignore invalid urls */
    }
  }
  return result;
}

// Crawls a page collecting direct streams. Best-effort: any streams found
// before the budget expires are preserved even if later fetches abort.
async function crawl(
  url: string,
  depth: number,
  signal: AbortSignal,
  collected: ExtractedStream[],
  referer?: string,
): Promise<void> {
  if (depth > MAX_DEPTH || signal.aborted) return;

  let html: string;
  try {
    debug("extract", `fetch ${url} (depth ${depth})`);
    html = await fetchHtml(url, referer, signal);
  } catch (e) {
    // Transient connection errors are expected for many free hosts.
    if (!(e instanceof Error) || e.name !== "AbortError") {
      error("extract", `failed ${url}: ${e instanceof Error ? e.message : e}`);
    }
    return;
  }

  const found = extractDirectFromHtml(html, url);
  for (const s of found) {
    if (!collected.some((c) => c.url === s.url)) collected.push(s);
  }

  if (depth >= MAX_DEPTH) return;

  const iframes = getIframes(html, url);
  // Follow iframes in parallel so slow/dead ones don't serialize and eat
  // the whole budget. Each fetch is independently abortable. Pass the
  // current page as the Referer so embedders see the expected origin.
  await Promise.allSettled(
    iframes.map((iframe) => crawl(iframe, depth + 1, signal, collected, url)),
  );
}

export async function extractFromUrl(url: string): Promise<ExtractedStream[]> {
  const collected: ExtractedStream[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CRAWL_BUDGET);
  try {
    await crawl(url, 0, controller.signal, collected);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }

  debug("extract", `found ${collected.length} streams @ ${url}`);
  return collected;
}

// Site-specific extractors for known domains
export async function extractStream(url: string): Promise<ExtractedStream[]> {
  const streams = await extractFromUrl(url);
  if (streams.length > 0) {
    // Deduplicate
    const unique = streams.filter(
      (s, i, arr) => arr.findIndex((x) => x.url === s.url) === i,
    );
    return unique;
  }

  // Fallback: return the original URL as a web stream
  return [{ url, title: "Web Stream (fallback)", isDirect: false, referer: url }];
}

const LIVE_TIMEOUT = 6000;

// Quick check that an extracted playlist is actually reachable and serves a
// real stream (not a dead/expired token returning 404). This keeps dead
// sources out of the results Stremio shows to the user.
export async function isStreamLive(
  url: string,
  referer?: string,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIVE_TIMEOUT);
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Referer": referer || url,
        "Accept": "*/*",
      },
      redirect: "follow",
      signal: controller.signal,
    });
    // Definitive dead signal: the origin rejected the (often token-based)
    // playlist. Everything else (including network errors from this host,
    // which may be transient or geo-restricted to the proxy) is treated as
    // live so we never hide a stream that might actually play.
    if (res.status >= 400) return false;
    const contentType = res.headers.get("content-type") || "";
    if (
      contentType.includes("mpegurl") ||
      contentType.includes("mpd") ||
      contentType.includes("mp4")
    ) {
      return true;
    }
    const text = await res.text();
    return text.startsWith("#EXTM3U");
  } catch {
    return true;
  } finally {
    clearTimeout(timer);
  }
}
