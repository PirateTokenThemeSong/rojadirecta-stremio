import { Jimp } from "jimp";
import { readFile } from "node:fs/promises";
import { corsHeaders, error } from "./logger.ts";

// Images come from https://github.com/qwertyuiop8899/logo. We never hand their
// URLs straight to Stremio: every poster is re-rendered here so we can
//  - stamp the rojadirecta logo in a corner,
//  - turn logo-only sources into a 16:9 card (consistent catalog grid),
//  - keep a working placeholder if the repo/network fails.
const REPO = "https://raw.githubusercontent.com/qwertyuiop8899/logo/main";

const W = 1280;
const H = 720;
const WATERMARK_RATIO = 0.28; // of poster width
const JPEG_QUALITY = 84;

const CACHE_MAX = 300;
const cache = new Map<string, Uint8Array>();
const inFlight = new Map<string, Promise<Uint8Array | null>>();

type Img = Awaited<ReturnType<typeof Jimp.read>>;

let watermarkPromise: Promise<Img | null> | null = null;

function loadWatermark(): Promise<Img | null> {
  if (!watermarkPromise) {
    watermarkPromise = (async () => {
      try {
        const file = await readFile(new URL("../assets/rojadirecta.gif", import.meta.url));
        return await Jimp.read(file);
      } catch (e) {
        error("art", `watermark unavailable: ${e instanceof Error ? e.message : e}`);
        return null;
      }
    })();
  }
  return watermarkPromise;
}

async function fetchImage(path: string): Promise<Img | null> {
  try {
    const res = await fetch(`${REPO}/${path}`, {
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    return decodeImage(new Uint8Array(await res.arrayBuffer()));
  } catch {
    return null;
  }
}

// A few files in the repo are named .png but are actually WebP/AVIF, which
// Jimp cannot decode on its own: fall back to Bun's native decoder.
async function decodeImage(bytes: Uint8Array): Promise<Img | null> {
  try {
    return await Jimp.read(bytes);
  } catch {
    try {
      const NativeImage = (Bun as unknown as { Image?: new (b: Uint8Array) => any })
        .Image;
      if (!NativeImage) return null;
      const png = await new NativeImage(bytes).png().toBuffer();
      return await Jimp.read(new Uint8Array(png));
    } catch {
      return null;
    }
  }
}

function remember(key: string, data: Uint8Array): Uint8Array {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, data);
  return data;
}

// A 16:9 poster from any repo image:
//  - wide artwork fills the frame;
//  - square logos become a card: blurred copy as backdrop, trimmed logo on top.
async function renderPoster(repoPath: string): Promise<Uint8Array | null> {
  const img = await fetchImage(repoPath);
  if (!img) return null;

  const ratio = img.width / img.height;
  let base: Img;

  if (ratio >= 1.35 && ratio <= 2.4) {
    base = cover(img);
  } else {
    base = cover(img.clone());
    blur(base, 34);
    base.composite(new Jimp({ width: W, height: H, color: 0x00000060 }), 0, 0);

    const logo = trim(img);
    const scale = Math.min((W * 0.5) / logo.width, (H * 0.6) / logo.height, 3);
    if (Math.abs(scale - 1) > 0.01) {
      logo.resize({
        w: Math.max(1, Math.round(logo.width * scale)),
        h: Math.max(1, Math.round(logo.height * scale)),
      });
    }
    base.composite(
      logo,
      Math.round((W - logo.width) / 2),
      Math.round((H - logo.height) / 2),
    );
  }

  await stampWatermark(base);
  return toJpeg(base);
}

// Thin wrappers: these plugins exist at runtime but are not all in the types.
type PluginImg = Img & {
  cover(opts: { w: number; h: number }): Img;
  blur(radius: number): Img;
  autocrop(opts?: { tolerance?: number }): Img;
};

function cover(img: Img): Img {
  return (img as PluginImg).cover({ w: W, h: H });
}

function blur(img: Img, radius: number): void {
  (img as PluginImg).blur(radius);
}

function trim(img: Img): Img {
  try {
    return (img as PluginImg).autocrop({ tolerance: 0.06 });
  } catch {
    return img;
  }
}

async function stampWatermark(base: Img): Promise<void> {
  const wm = await loadWatermark();
  if (!wm) return;
  const target = Math.round(base.width * WATERMARK_RATIO);
  if (target < 20 || target > base.width * 0.6) return;
  const stamp = wm.clone().resize({ w: target });
  const margin = Math.round(base.height * 0.028);
  base.composite(stamp, base.width - stamp.width - margin, base.height - stamp.height - margin);
}

async function toJpeg(img: Img): Promise<Uint8Array> {
  return new Uint8Array(await img.getBuffer("image/jpeg", { quality: JPEG_QUALITY }));
}

// Last resort: no team/competition/sport artwork at all.
async function renderPlaceholder(): Promise<Uint8Array> {
  const base = new Jimp({ width: W, height: H, color: 0x121212ff });
  const wm = await loadWatermark();
  if (wm) {
    const logo = wm.clone();
    const scale = Math.min((W * 0.62) / logo.width, (H * 0.5) / logo.height);
    if (scale < 1) {
      logo.resize({ w: Math.round(logo.width * scale), h: Math.round(logo.height * scale) });
    }
    base.composite(logo, Math.round((W - logo.width) / 2), Math.round((H - logo.height) / 2));
  }
  return toJpeg(base);
}

function safeRepoPath(p: string): boolean {
  return (
    p.length > 0 &&
    p.length < 200 &&
    !p.includes("..") &&
    /^[A-Za-z0-9][A-Za-z0-9_.\-/]*$/.test(p)
  );
}

function sniffType(bytes: Uint8Array): string | null {
  const b = bytes;
  if (b[0] === 0x89 && b[1] === 0x50) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x47 && b[1] === 0x49) return "image/gif";
  if (
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45
  )
    return "image/webp";
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    // ISO-BMFF: avif/heic share the ftyp box.
    return "image/avif";
  }
  return null;
}

async function imageResponse(data: Uint8Array, contentType: string): Promise<Response> {
  return new Response(data, {
    headers: {
      "Content-Type": contentType,
      // Artwork for a given match path never changes.
      "Cache-Control": "public, max-age=604800, immutable",
      ...corsHeaders,
    },
  });
}

// Artwork misses are part of the protocol too: they need CORS, otherwise a web
// client reports a network error instead of a missing image.
function artNotFound(): Response {
  return new Response("Not Found", {
    status: 404,
    headers: { "Cache-Control": "no-store", ...corsHeaders },
  });
}

/**
 * GET /art/poster/<repo path>   → watermarked 16:9 JPEG poster
 * GET /art/placeholder          → generic watermarked card
 * GET /art/logo/<repo path>     → original PNG (team/competition logo)
 * GET /art/brand                → addon logo/banner (manifest artwork)
 */
export async function handleArt(pathname: string): Promise<Response> {
  const sub = pathname.slice("/art/".length);

  if (sub === "brand") {
    const key = "brand";
    const cached = cache.get(key);
    if (cached) return imageResponse(cached, "image/png");
    try {
      const file = await readFile(new URL("../assets/brand.png", import.meta.url));
      return imageResponse(remember(key, new Uint8Array(file)), "image/png");
    } catch (e) {
      error("art", `brand unavailable: ${e instanceof Error ? e.message : e}`);
      return imageResponse(await remember("placeholder", await renderPlaceholder()), "image/jpeg");
    }
  }

  if (sub === "placeholder") {
    const key = "placeholder";
    const cached = cache.get(key);
    if (cached) return imageResponse(cached, "image/jpeg");
    const data = remember(key, await renderPlaceholder());
    return imageResponse(data, "image/jpeg");
  }

  const slash = sub.indexOf("/");
  const kind = slash === -1 ? sub : sub.slice(0, slash);
  const repoPath = slash === -1 ? "" : sub.slice(slash + 1);
  if (!safeRepoPath(repoPath)) return artNotFound();

  if (kind === "logo") {
    // Small, transparency-preserving passthrough (Stremio overlays it).
    const key = `logo:${repoPath}`;
    const cached = cache.get(key);
    if (cached) return imageResponse(cached, contentTypeFor(cached, repoPath));
    const pending = inFlight.get(key);
    if (pending) {
      const data = await pending;
      if (data) return imageResponse(data, contentTypeFor(data, repoPath));
      return artNotFound();
    }
    const promise = (async () => {
      try {
        const res = await fetch(`${REPO}/${repoPath}`, {
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) return null;
        return remember(key, new Uint8Array(await res.arrayBuffer()));
      } catch {
        return null;
      }
    })().finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
    const data = await promise;
    if (!data) return artNotFound();
    return imageResponse(data, contentTypeFor(data, repoPath));
  }

  if (kind !== "poster") return artNotFound();

  const key = `poster:${repoPath}`;
  const cached = cache.get(key);
  if (cached) return imageResponse(cached, "image/jpeg");

  const pending = inFlight.get(key);
  if (pending) {
    const data = await pending;
    return data
      ? imageResponse(data, "image/jpeg")
      : imageResponse(await remember("placeholder", await renderPlaceholder()), "image/jpeg");
  }

  const promise = (async () => {
    try {
      const poster = await renderPoster(repoPath);
      if (!poster) return null;
      return remember(key, poster);
    } catch (e) {
      error("art", `poster ${repoPath}: ${e instanceof Error ? e.message : e}`);
      return null;
    }
  })().finally(() => inFlight.delete(key));

  inFlight.set(key, promise);
  const data = await promise;
  if (!data) {
    return imageResponse(await remember("placeholder", await renderPlaceholder()), "image/jpeg");
  }
  return imageResponse(data, "image/jpeg");
}

function contentTypeFor(bytes: Uint8Array, path: string): string {
  const sniffed = sniffType(bytes);
  if (sniffed) return sniffed;
  if (/\.png$/i.test(path)) return "image/png";
  if (/\.jpe?g$/i.test(path)) return "image/jpeg";
  if (/\.webp$/i.test(path)) return "image/webp";
  if (/\.gif$/i.test(path)) return "image/gif";
  if (/\.svg$/i.test(path)) return "image/svg+xml";
  return "application/octet-stream";
}

