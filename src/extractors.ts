import * as cheerio from "cheerio";
import { debug, info, ok, error } from "./logger.ts";

export interface ExtractedStream {
  url: string;
  title: string;
  isDirect: boolean;
  referer?: string;
  // UA the page was fetched with. Several token-minting CDNs (8z09jo hosts,
  // 4n841w hosts) bind the playlist token to it: the same URL answers 200 to
  // the minting UA and 403 to any other.
  userAgent?: string;
}

const FETCH_TIMEOUT = 10000;
const CRAWL_BUDGET = 15000;
const MAX_DEPTH = 3;

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
// A few embed hosts sit behind a WAF that 403s the Windows Chrome UA string
// but serves the same page to anything else (pandebut.net behind shazysport,
// dynprayer.net): retry once with a macOS UA before giving up.
const FALLBACK_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

async function fetchHtml(
  url: string,
  referer: string | undefined,
  signal: AbortSignal,
): Promise<{ text: string; userAgent: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
  // Chain with the parent signal so a budget expiry aborts in-flight fetches.
  const onParentAbort = () => controller.abort();
  if (signal.aborted) controller.abort();
  else signal.addEventListener("abort", onParentAbort, { once: true });

  const get = (userAgent: string) =>
    fetch(url, {
      headers: {
        "User-Agent": userAgent,
        Referer: referer || url,
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,application/vnd.apple.mpegurl;q=0.8,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      redirect: "follow",
      signal: controller.signal,
    });

  try {
    let userAgent = BROWSER_UA;
    let res = await get(userAgent);
    if (res.status === 403) {
      // Release the rejected body before reusing the connection.
      await res.body?.cancel();
      userAgent = FALLBACK_UA;
      res = await get(userAgent);
    }

    const contentType = res.headers.get("content-type") || "";
    if (
      contentType.includes("mpegurl") ||
      contentType.includes("mpd") ||
      contentType.includes("mp4")
    ) {
      return { text: `#DIRECT ${url}`, userAgent };
    }

    const text = await res.text();
    if (text.startsWith("#EXTM3U")) {
      return { text: `#DIRECT ${url}`, userAgent };
    }
    return { text, userAgent };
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
  const m = html.match(/window\._econfig\s*=\s*["']([A-Za-z0-9+/=_\-]+)["']/);
  if (!m || !m[1]) return null;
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
      let p = parts[i]!;
      p = p.slice(0, 3) + p.slice(4);
      out[perm[i]!] = atob(p);
    }
    const final = atob(out.join(""));
    return JSON.parse(final);
  } catch {
    return null;
  }
}

function decodeJsEscapes(s: string): string {
  return s
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&")
    .replace(/&#38;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

// Some hosts URL-encode the playlist (e.g. sebn's flowplayer config ships
// `%3A%2F%2Fhost%2Fhls%2F116.m3u8%3Ftoken%3D...`). Decode valid %XX runs so
// the m3u8 patterns below can see the real URL. (Whole-string
// decodeURIComponent would throw on stray bare `%` like `width=100%`.)
function decodeUrlEncoding(s: string): string {
  if (!/%[0-9A-Fa-f]{2}/.test(s)) return s;
  return s.replace(/%([0-9A-Fa-f]{2})/g, (_, hex) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
}

// Pages that build their player iframe in JS via a base64 blob, e.g.
// `(function(){ const enc="aHR0cHM6..."; const url=atob(enc); ...
// iframe.src=url; ...})()` (gomstrieam.shop, freesportshd.site).
// Returns decoded http(s) URLs.
function decodeBase64Iframes(html: string): string[] {
  const out: string[] = [];
  const re = /(?:const|let|var)\s+enc\s*=\s*["']([A-Za-z0-9+/=]{20,})["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    try {
      const decoded = atob(m[1] ?? "").trim();
      if (/^(https?:)?\/\//i.test(decoded)) out.push(decoded);
    } catch {
      /* ignore non-base64 */
    }
  }
  return out;
}

// Some players build the playlist from a query parameter instead of shipping
// the literal URL, e.g. dadaplay's player.html?s=streamhd21:
//   let s = new URLSearchParams(location.search).get('s') || 'owner1';
//   const src = '/' + s + '/index.m3u8';
// fetch() never runs that concatenation, so evaluate `+` chains made of string
// literals and query-bound variables ourselves. Values come from the page URL;
// literal-only templates (e.g. `/live/index.m3u8`) resolve too.
function evalConcat(
  expr: string,
  vars: Map<string, string>,
): string | null {
  let out = "";
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (ch === "+" || /\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const end = expr.indexOf(ch, i + 1);
      if (end === -1) return null;
      const inner = expr.slice(i + 1, end);
      // Template literals with interpolation would need real evaluation.
      if (ch === "`" && inner.includes("${")) return null;
      out += inner;
      i = end + 1;
      continue;
    }
    const id = /^[A-Za-z_$][\w$]*/.exec(expr.slice(i))?.[0];
    if (!id || !vars.has(id)) return null;
    out += vars.get(id)!;
    i += id.length;
  }
  return out || null;
}

function decodeUrlTemplates(html: string, pageUrl: string): string[] {
  let search: URLSearchParams;
  try {
    search = new URL(pageUrl).searchParams;
  } catch {
    return [];
  }

  // Bind the locals the player reads out of the query string.
  const vars = new Map<string, string>();
  const binding =
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+URLSearchParams\([^;)]*\)\s*\.get\(\s*['"]([\w.-]+)['"]\s*\)\s*(?:\|\|\s*['"]([^'"]*)['"])?/g;
  for (const m of html.matchAll(binding)) {
    const [, name, param, fallback] = m;
    if (name && param) vars.set(name, search.get(param) ?? fallback ?? "");
  }
  if (vars.size === 0) return [];

  const out: string[] = [];
  for (const m of html.matchAll(
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]+)/g,
  )) {
    const expr = (m[2] ?? "").trim();
    // Only bother with expressions that look like a playlist path.
    if (!/\.(?:m3u8|mp4|mpd)/i.test(expr)) continue;
    const resolved = evalConcat(expr, vars);
    if (!resolved) continue;
    try {
      const url = new URL(resolved, pageUrl).href;
      if (!out.includes(url)) out.push(url);
    } catch {
      /* ignore malformed url */
    }
  }
  return out;
}

// Some hosts bounce through a JS-only domain change instead of an HTTP
// redirect, e.g. `const nuevoDominio = "https://streamtp99a.sbs"; ...
// window.location.replace(nuevoDominio + rutaActual)` (streamtp). fetch()
// never executes it, so resolve the target here.
function resolveJsRedirect(html: string, baseUrl: string): string | null {
  const dom = html.match(
    /(?:const|let|var)\s+nuevoDominio\s*=\s*["'](https?:\/\/[^"']+)["']/,
  );
  if (dom && dom[1] && /window\.location\.replace\s*\(\s*nuevoDominio/.test(html)) {
    try {
      const u = new URL(baseUrl);
      return dom[1].replace(/\/+$/, "") + u.pathname + u.search;
    } catch {
      return null;
    }
  }
  return null;
}

export function extractDirectFromHtml(html: string, baseUrl: string): ExtractedStream[] {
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
  const haystacks = [scripts, html, decodeUrlEncoding(html)];

  const patterns = [
    /(?:https?:)?\/\/[^"'\s)]+\.(?:m3u8|mp4|mpd)(?:\?[^"'\s)]*)?/gi,
    /(?:source|file|stream|hls|dash|playlist|m3u8|playbackURL|videoUrl|streamUrl|hlsUrl)\s*[:=]\s*["']([^"']+\.(?:m3u8|mp4|mpd)(?:\?[^"'\s]*)?)["']/gi,
    /(?:source|file|stream|hls|dash|playlist|playbackURL|videoUrl|streamUrl|hlsUrl)\s*[:=]\s*["']([^"']+)["']/gi,
  ];

  const toAbsolute = (raw: string): string | null => {
    try {
      const url = decodeJsEscapes(raw.trim().replace(/^['"]+|['";,]+$/g, ""));
      // Skip obvious placeholder/example URLs shipped in player boilerplate.
      if (/yourserver|example\.com|localhost|127\.0\.0\.1/i.test(url)) return null;
      const withProto = url.startsWith("//") ? "https:" + url : url;
      return decodeJsEscapes(new URL(withProto, baseUrl).href);
    } catch {
      return null;
    }
  };

  for (const haystack of haystacks) {
    for (const pattern of patterns) {
      let match;
      while ((match = pattern.exec(haystack)) !== null) {
        const rawUrl = match[1] || match[0];
        const fullUrl = toAbsolute(rawUrl);
        if (
          fullUrl &&
          (fullUrl.includes(".m3u8") ||
            fullUrl.includes(".mp4") ||
            fullUrl.includes(".mpd"))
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

  // 4. Playlist assembled from a query parameter at runtime
  //    (dadaplay/frame1227's `'/' + s + '/index.m3u8'`).
  for (const url of decodeUrlTemplates(html, baseUrl)) {
    if (!streams.some((s) => s.url === url)) {
      streams.push({
        url,
        title: "Extracted Stream",
        isDirect: true,
        referer: baseUrl,
      });
    }
  }

  if (streams.length > 0) {
    ok(
      "extract",
      `direct streams @ ${baseUrl}:`,
      streams.map((s) => s.url),
    );
  }

  return streams;
}

function getChildPages(html: string, baseUrl: string): string[] {
  const $ = cheerio.load(html);
  const candidates: string[] = [
    ...($("iframe")
      .map((_, el) => $(el).attr("src"))
      .get()
      .filter(Boolean) as string[]),
    // Player pages linked from JS/anchors (daddyliveplayer premiumtv,
    // streamtp global2.php, nizar ch.php, matchora embed...). Generic http
    // URLs are too noisy to follow, so only follow ones that smell like a
    // player/embed endpoint.
    ...[
      ...html.matchAll(
        /(?:https?:)?\/\/(?!.*(?:google|facebook|histats|cloudfront|jdelivr|acscdn|czernik|avip|[a-z]*cdn[a-z0-9.]*\/)[a-z0-9./_-]*\.(?:js|css|png|jpg|gif|ico|woff2?))[^"'\s<>]*?(?:premiumtv|global2\.php|\/live\/stream|\/ch\.php\?|\/stream\?id=|nexa\.st|matchora\.to\/embed|embedextra|streamtp\d+\.sbs)[^"'\s<>]*/gi,
      ),
    ].map((m) => m[0] as string),
    ...decodeBase64Iframes(html),
    // Same-host player scripts (e.g. shd247's frame1225.js) often hold the
    // playlist config. Only relative/same-host .js, capped below.
    ...[...html.matchAll(/<script[^>]+src=["']([^"']+\.js(?:\?[^"']*)?)["']/gi)]
      .map((m) => m[1] as string)
      .filter((src): src is string => {
        try {
          const u = new URL(src, baseUrl);
          return u.hostname === new URL(baseUrl).hostname;
        } catch {
          return false;
        }
      })
      .slice(0, 3),
  ];
  const result: string[] = [];
  for (const raw of candidates) {
    try {
      const t = raw.trim();
      // Skip non-navigable pseudo-URLs (ad slots use about:blank).
      if (/^(about|javascript|data):/i.test(t)) continue;
      const withProto = t.startsWith("//") ? "https:" + t : t;
      const fullUrl = new URL(withProto, baseUrl).href;
      // Skip embedding the same page we came from to avoid loops.
      if (fullUrl !== baseUrl && !result.includes(fullUrl)) result.push(fullUrl);
    } catch {
      /* ignore invalid urls */
    }
  }
  return result.slice(0, 8);
}

// matchora.to serves its player through a JSON API:
// POST /api/play/{matchId} (Referer: the embed page) -> {url: m3u8}.
// The match id is the last path segment of /embed/match/{id}.
async function extractMatchora(
  html: string,
  pageUrl: string,
  signal: AbortSignal,
): Promise<ExtractedStream[]> {
  const out: ExtractedStream[] = [];
  let u: URL;
  try {
    u = new URL(pageUrl);
  } catch {
    return out;
  }
  if (!u.hostname.includes("matchora.to")) return out;
  const id = u.pathname.match(/\/embed\/match\/(\d+)/)?.[1];
  if (!id) return out;
  void html;
  try {
    const res = await fetch(`${u.origin}/api/play/${id}`, {
      method: "POST",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Referer: pageUrl,
        Origin: u.origin,
        "Content-Type": "application/json",
      },
      body: "{}",
      signal,
    });
    const data = (await res.json()) as { url?: string; ready?: boolean };
    if (data?.url && data.ready !== false && data.url.includes(".m3u8")) {
      const fullUrl = data.url.startsWith("//") ? "https:" + data.url : data.url;
      out.push({
        url: fullUrl,
        title: "Extracted Stream",
        isDirect: true,
        referer: pageUrl,
      });
    }
  } catch {
    /* API unreachable — ignore */
  }
  return out;
}

// nizar.nexa.st loads its player through JSON:
// GET api/player.php?id={ch} (on the same host) -> {url: embed page}.
// The returned embed (e.g. lineagest.click) is crawled normally.
async function extractNizarApi(pageUrl: string, signal: AbortSignal): Promise<string[]> {
  let u: URL;
  try {
    u = new URL(pageUrl);
  } catch {
    return [];
  }
  if (!u.hostname.includes("nexa.st") && !u.hostname.includes("nizar")) return [];
  const id = u.searchParams.get("id");
  if (!id) return [];
  try {
    const res = await fetch(`${u.origin}/api/player.php?id=${encodeURIComponent(id)}`, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Referer: pageUrl,
      },
      signal,
    });
    const data = (await res.json()) as { url?: string };
    if (data?.url) {
      const withProto = data.url.startsWith("//") ? "https:" + data.url : data.url;
      return [new URL(withProto, pageUrl).href];
    }
  } catch {
    /* ignore */
  }
  return [];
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
  let userAgent: string;
  try {
    debug("extract", `fetch ${url} (depth ${depth})`);
    ({ text: html, userAgent } = await fetchHtml(url, referer, signal));
  } catch (e) {
    // Transient connection errors are expected for many free hosts.
    if (!(e instanceof Error) || e.name !== "AbortError") {
      error("extract", `failed ${url}: ${e instanceof Error ? e.message : e}`);
    }
    return;
  }

  const found = extractDirectFromHtml(html, url).map((s) => ({
    ...s,
    userAgent,
  }));
  for (const s of found) {
    if (!collected.some((c) => c.url === s.url)) collected.push(s);
  }

  // Site-specific JSON APIs (matchora, nizar) that fetch() can't discover.
  for (const s of await extractMatchora(html, url, signal)) {
    if (!collected.some((c) => c.url === s.url)) collected.push(s);
  }

  if (depth >= MAX_DEPTH) return;

  // JS-only domain bounce (streamtp): resolve and continue there instead.
  const jsRedirect = resolveJsRedirect(html, url);
  const childPages = getChildPages(html, url);
  if (jsRedirect && jsRedirect !== url && !childPages.includes(jsRedirect)) {
    childPages.unshift(jsRedirect);
  }
  for (const extra of await extractNizarApi(url, signal)) {
    if (extra !== url && !childPages.includes(extra)) childPages.push(extra);
  }
  // Follow child pages in parallel so slow/dead ones don't serialize and eat
  // the whole budget. Each fetch is independently abortable. Pass the
  // current page as the Referer so embedders see the expected origin.
  await Promise.allSettled(
    childPages.map((child) => crawl(child, depth + 1, signal, collected, url)),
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
  userAgent: string = BROWSER_UA,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIVE_TIMEOUT);
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": userAgent,
        Referer: referer || url,
        Accept: "*/*",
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
