import * as cheerio from "cheerio";

export interface ExtractedStream {
  url: string;
  title: string;
  isDirect: boolean;
  referer?: string;
}

async function fetchHtml(url: string, referer?: string): Promise<string> {
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "Referer": referer || url,
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
    },
    redirect: "follow"
  });
  return res.text();
}

function decodeJsEscapes(s: string): string {
  return s
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, "&")
    .replace(/&#38;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

async function extractFromHtml(html: string, baseUrl: string, depth = 0): Promise<ExtractedStream[]> {
  if (depth > 5) return [];
  
  const $ = cheerio.load(html);
  const streams: ExtractedStream[] = [];
  
  // 1. Direct video sources
  $('video source').each((_, el) => {
    const src = $(el).attr('src');
    if (src) {
      const url = new URL(decodeJsEscapes(src), baseUrl).href;
      if (url.match(/\.(m3u8|mp4|mpd)($|\?)/i)) {
        streams.push({ url, title: "Direct Stream", isDirect: true, referer: baseUrl });
      }
    }
  });
  
  // 2. Look for m3u8/mp4 in scripts
  const scripts = $('script').map((_, el) => $(el).html()).get().join('\n');
  
  const patterns = [
    /https?:\/\/[^"'\s]+\.(m3u8|mp4|mpd)(?:\?[^"'\s]*)?/gi,
    /(?:source|file|stream|hls|dash|playlist|m3u8|playbackURL|videoUrl|streamUrl|hlsUrl)\s*[:=]\s*["']([^"']+\.(?:m3u8|mp4|mpd)(?:\?[^"'\s]*)?)["']/gi,
    /(?:source|file|stream|hls|dash|playlist|playbackURL|videoUrl|streamUrl|hlsUrl)\s*[:=]\s*["']([^"']+)["']/gi,
  ];
  
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(scripts)) !== null) {
      const rawUrl = match[1] || match[0];
      const url = decodeJsEscapes(rawUrl);
      if (url && (url.includes('.m3u8') || url.includes('.mp4') || url.includes('.mpd'))) {
        const fullUrl = new URL(url, baseUrl).href;
        if (!streams.some(s => s.url === fullUrl)) {
          streams.push({ url: fullUrl, title: "Extracted Stream", isDirect: true, referer: baseUrl });
        }
      }
    }
  }
  
  if (streams.length > 0) {
    console.log(`[Extractor] Found direct streams at ${baseUrl}:`, streams.map(s => s.url));
  }
  
  // 3. Follow iframes
  const iframes = $('iframe').map((_, el) => $(el).attr('src')).get().filter(Boolean) as string[];
  for (const iframe of iframes) {
    const fullUrl = new URL(iframe, baseUrl).href;
    const iframeStreams = await extractFromUrl(fullUrl, depth + 1);
    streams.push(...iframeStreams);
  }
  
  return streams;
}

export async function extractFromUrl(url: string, depth = 0): Promise<ExtractedStream[]> {
  if (depth > 5) return [];
  
  try {
    console.log(`[Extractor] Fetching: ${url} (depth ${depth})`);
    const html = await fetchHtml(url);
    const streams = await extractFromHtml(html, url, depth);
    console.log(`[Extractor] Found ${streams.length} streams at ${url}`);
    return streams;
  } catch (e) {
    console.error(`[Extractor] Error for ${url}:`, e);
    return [];
  }
}

// Site-specific extractors for known domains
export async function extractStream(url: string): Promise<ExtractedStream[]> {
  const streams = await extractFromUrl(url);
  if (streams.length > 0) {
    // Deduplicate
    const unique = streams.filter((s, i, arr) => arr.findIndex(x => x.url === s.url) === i);
    return unique;
  }
  
  // Fallback: return the original URL as a web stream
  return [{ url, title: "Web Stream (fallback)", isDirect: false, referer: url }];
}