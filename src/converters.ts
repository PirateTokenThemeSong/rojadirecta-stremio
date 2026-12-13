import { proxyStream } from "./proxy.ts";
import { buildLocalProxyUrl } from "./localProxy.ts";
import { resolveArtwork } from "./posters.ts";
import { extractStream, isStreamLive, type ExtractedStream } from "./extractors.ts";
import { sanitizeStreams, type ValidatedStream } from "./stremio-schema.ts";
import { CONTENT_TYPE } from "./manifest.ts";
import { error, info } from "./logger.ts";
import { PUBLIC_URL } from "./config.ts";
import type { Event, Stream } from "./types.ts";

// Resolve the origin the *player* should use to reach our local proxy.
//  - PUBLIC_URL (explicit, e.g. https://tunnel.example.dev) wins — use this
//    when Stremio runs on another device (phone/TV) so the stream URLs point
//    at a host that device can actually reach, over HTTPS.
//  - Otherwise mirror the scheme/host the addon request arrived on (this is the
//    host Stremio already proved it can talk to for manifest/catalog).
export function proxyOrigin(reqOrigin: string): string {
  if (PUBLIC_URL) return PUBLIC_URL.replace(/\/+$/, "");
  return reqOrigin;
}

interface RawStream {
  url: string;
  title: string;
  name: string;
}

function romeTime(d: Date): string {
  return new Intl.DateTimeFormat("it-IT", {
    timeZone: "Europe/Rome",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

// rojadirecta's startDate has no timezone and is already Central European
// wall time (Spain/Italy share CET), so it is shown as-is. Only an explicit
// offset (Z/+02:00) needs converting to Europe/Rome.
export function kickoffLabel(time: string): string | undefined {
  if (!time) return undefined;
  const m =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?(Z|[+-]\d{2}:?\d{2})?$/.exec(
      time,
    );
  if (m) {
    if (!m[6]) return `${m[4]}:${m[5]}`;
    const d = new Date(time);
    return Number.isNaN(d.getTime()) ? `${m[4]}:${m[5]}` : romeTime(d);
  }
  const d = new Date(time);
  return Number.isNaN(d.getTime()) ? undefined : romeTime(d);
}

// One shape for both the catalog item and the meta: Stremio's Meta Preview is
// a subset of its Meta Object and Nuvio reads the same keys in both parser
// paths, so the grid and the details page stay identical. `stremio-schema.ts`
// prunes anything outside the Stremio ∩ Nuvio intersection.
export async function createMeta(event: Event, origin: string) {
  // Artwork: match poster / team logo / competition logo, re-rendered and
  // watermarked by our own /art endpoint (see artwork.ts + posters.ts).
  const art = await resolveArtwork(event);
  const poster = art.posterPath
    ? `${origin}/art/poster/${art.posterPath}`
    : `${origin}/art/placeholder`;
  const kickoff = kickoffLabel(event.time);
  return {
    id: event.id,
    type: CONTENT_TYPE,
    name: event.name,
    poster,
    // Our posters are 1280x720, i.e. 1:1.77 — `landscape` in both protocols.
    posterShape: "landscape" as const,
    background: poster,
    logo: art.logoPath ? `${origin}/art/logo/${art.logoPath}` : undefined,
    description: [event.sport, event.name, kickoff].filter(Boolean).join(" - "),
    releaseInfo: kickoff,
    genres: [event.sport],
  };
}

function streamTitle(stream: Stream): string {
  const q = (stream.quality || "").trim();
  const flag = langShortcodeToFlag(stream.language);
  return q ? `${flag} (${q}kbps)` : flag;
}

function streamName(stream: Stream): string {
  const n = (stream.name || "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .trim()
    .slice(0, 100);
  return n || "Rojadirecta";
}

function langShortcodeToFlag(lang: string): string {
  const langMap = {
    it: "🇮🇹",
    en: "🇬🇧",
    es: "🇪🇸",
    fr: "🇫🇷",
    de: "🇩🇪",
    pt: "🇵🇹",
    ru: "🇷🇺",
    pl: "🇵🇱",
    nl: "🇳🇱",
    hu: "🇭🇺",
    tr: "🇹🇷",
    ar: "🇸🇦",
    ja: "🇯🇵",
    zh: "🇨🇳",
  };
  return langMap[lang as keyof typeof langMap] || "🏳️‍🌈";
}

const PROXY_CHECK_TIMEOUT = 6000;

// Some upstream CDNs block the proxy's egress IP or only listen on
// non-standard ports (e.g. :8443) the proxy can't reach. For those we must
// hand the raw URL to the client so its own player fetches it directly.
async function proxiedReachable(proxiedUrl: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROXY_CHECK_TIMEOUT);
  try {
    const res = await fetch(proxiedUrl, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
    });
    return res.status < 400;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function extractDirectStream(
  event: Event,
  stream: Stream,
  origin: string,
): Promise<RawStream[]> {
  const out: RawStream[] = [];
  try {
    const extracted = await extractStream(stream.url);

    const direct = extracted.filter((s: ExtractedStream) => s.isDirect);

    // Return every extracted stream that is actually live, so we surface all
    // available working sources instead of just one. Dead (expired token)
    // playlists are filtered out.
    for (const candidate of direct) {
      const live = await isStreamLive(
        candidate.url,
        candidate.referer,
        candidate.userAgent,
      );
      if (!live) {
        info("stream", `skipped dead stream ${candidate.url}`);
        continue;
      }
      const proxied = proxyStream(candidate.url, candidate.referer);
      let url: string;
      if (await proxiedReachable(proxied)) {
        // External proxy works (injects Referer, may bypass geo blocks).
        url = proxied;
      } else {
        // External proxy can't reach it (non-standard port / IP-blocked, or
        // the CDN rejects its User-Agent). Route through our own local proxy
        // instead, which runs on the client's own IP and sends a browser UA +
        // Referer — exactly what these CDNs require.
        url = buildLocalProxyUrl(
          candidate.url,
          candidate.referer,
          origin,
          candidate.userAgent,
        );
      }
      out.push({
        url,
        title: streamTitle(stream),
        name: streamName(stream),
      });
    }
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    error("stream", `${stream.name} (${stream.url}): ${reason}`);
  }
  return out;
}

export async function createStreamsWithExtractor(
  event: Event,
  origin: string,
): Promise<ValidatedStream[]> {
  const proxyBase = proxyOrigin(origin);
  // Fresh extraction on every request: the upstream sources change
  // constantly, so we never serve a cached/stale result.
  const results = await Promise.allSettled(
    event.streams.map((stream) => extractDirectStream(event, stream, proxyBase)),
  );

  const raw = results
    .filter((r): r is PromiseFulfilledResult<RawStream[]> => r.status === "fulfilled")
    .flatMap((r) => r.value);
  // Enforce the Stremio ∩ Nuvio stream schema here, once: drop anything without
  // a valid http(s) url, prune fields no client reads, drop duplicate URLs.
  // Guarantees `{ streams: [...] }` is always valid for both clients.
  return sanitizeStreams(raw);
}
