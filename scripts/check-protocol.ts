// Protocol conformance check for a *running* addon.
//
//   bun run check:protocol                       # http://127.0.0.1:7000
//   bun run check:protocol http://host:7000
//   CHECK_STREAMS=0 bun run check:protocol       # skip the slow stream crawl
//   CHECK_STREAM_ID=rj:12 bun run check:protocol # check one specific event
//
// Two independent rule sets are enforced on every response:
//
//  1. @stremio-addon/zod — the canonical Stremio schemas, i.e. what a strict
//     Stremio-side validator uses. `meta` must be an object, `type` must be one
//     of movie/series/channel/tv, items need id/type/name.
//  2. Nuvio (https://nuvio.tv/docs/addon-protocol) and its parser code
//     (AddonManifestParser / HomeCatalogParser / MetaDetailsParser /
//     StreamParser): required values must be non-blank strings, catalog extras
//     must be objects, `meta` must never be null, every stream needs a
//     playable url, and every response needs `Access-Control-Allow-Origin: *`.
//
// See docs/internal/architecture.md ("Protocol compatibility").

import {
  catalogResponseSchema,
  manifestSchema,
  metaResponseSchema,
  streamResponseSchema,
} from "@stremio-addon/zod";

const BASE = (process.argv[2] ?? process.env.CHECK_URL ?? "http://127.0.0.1:7000").replace(
  /\/+$/,
  "",
);
const CHECK_STREAMS = process.env.CHECK_STREAMS !== "0";
const TIMEOUT_MS = Number(process.env.CHECK_TIMEOUT ?? "90000");

const CONTENT_TYPES = ["movie", "series", "channel", "tv"];
const POSTER_SHAPES = ["poster", "square", "landscape"];

let failures = 0;
let checks = 0;

const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
const gray = (s: string) => `\x1b[90m${s}\x1b[0m`;

function pass(label: string, detail = "") {
  checks++;
  console.log(`  ${green("ok")}   ${label}${detail ? gray(` — ${detail}`) : ""}`);
}

function fail(label: string, reason: string) {
  checks++;
  failures++;
  console.log(`  ${red("FAIL")} ${label} — ${reason}`);
}

function assert(label: string, ok: boolean, reason: string) {
  if (ok) pass(label);
  else fail(label, reason);
}

function issues(prefix: string, result: { success: boolean; error?: { issues: readonly { path: readonly PropertyKey[]; message: string }[] } }): string[] {
  if (result.success || !result.error) return [];
  return result.error.issues.map((issue) => {
    const path = issue.path.map(String).join(".");
    return `${prefix}${path ? `${path}: ` : ""}${issue.message}`;
  });
}

interface Fetched {
  status: number;
  headers: Headers;
  body: string;
  ms: number;
}

async function get(path: string): Promise<Fetched> {
  const started = Date.now();
  const res = await fetch(`${BASE}${path}`, {
    headers: { "User-Agent": "rojadirecta-addon-check/1.0" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await res.text();
  return { status: res.status, headers: res.headers, body, ms: Date.now() - started };
}

/** CORS + JSON + 2xx, the three things both clients refuse to work without. */
function checkEnvelope(label: string, res: Fetched, expectedStatus = 200): boolean {
  if (res.status !== expectedStatus) {
    fail(label, `HTTP ${res.status}, expected ${expectedStatus}`);
    return false;
  }
  const cors = res.headers.get("access-control-allow-origin");
  if (cors !== "*") {
    fail(label, `Access-Control-Allow-Origin is ${JSON.stringify(cors)}, expected "*"`);
    return false;
  }
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    fail(label, `content-type is ${JSON.stringify(contentType)}, expected JSON`);
    return false;
  }
  pass(label, `${res.status} in ${res.ms}ms`);
  return true;
}

function parseJson(label: string, body: string): unknown | null {
  try {
    return JSON.parse(body);
  } catch (error) {
    fail(label, `invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

const isNonBlank = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

// ---------------------------------------------------------------- manifest

async function checkManifest(): Promise<{ catalogType: string; catalogId: string } | null> {
  console.log("\nmanifest");
  const res = await get("/manifest.json");
  if (!checkEnvelope("GET /manifest.json", res)) return null;

  const manifest = parseJson("manifest body", res.body) as Record<string, unknown> | null;
  if (!manifest) return null;

  const schemaIssues = issues("", manifestSchema.safeParse(manifest));
  assert("matches @stremio-addon/zod manifestSchema", schemaIssues.length === 0, schemaIssues.join("; "));

  // Nuvio's AddonManifestParser throws on any of these being blank.
  assert(
    "Nuvio: id/name/version are non-blank strings",
    isNonBlank(manifest.id) && isNonBlank(manifest.name) && isNonBlank(manifest.version),
    "id, name and version must all be non-empty strings",
  );

  const types = Array.isArray(manifest.types) ? manifest.types : [];
  assert(
    "Nuvio: top-level types are declared",
    types.length > 0 && types.every(isNonBlank) && types.every((type) => CONTENT_TYPES.includes(type)),
    `types must be a non-empty array of ${CONTENT_TYPES.join("/")}`,
  );

  const resources = Array.isArray(manifest.resources) ? manifest.resources : [];
  const resourceNames = resources.map((resource) =>
    typeof resource === "string" ? resource : (resource as { name?: string })?.name,
  );
  assert(
    "Nuvio: every resource is a string or an object with a name",
    resources.length > 0 && resourceNames.every(isNonBlank),
    "resources must be strings or { name } objects",
  );

  const catalogs = Array.isArray(manifest.catalogs) ? manifest.catalogs : [];
  const catalog = catalogs[0] as Record<string, unknown> | undefined;
  assert(
    "Nuvio: catalog is an object with type/id",
    !!catalog && isNonBlank(catalog.type) && isNonBlank(catalog.id),
    "catalogs[0] needs non-empty type and id",
  );

  const extras = Array.isArray(catalog?.extra) ? (catalog!.extra as unknown[]) : [];
  assert(
    "Nuvio: every catalog extra is an object with a name",
    extras.every(
      (extra) => typeof extra === "object" && extra !== null && isNonBlank((extra as { name?: string }).name),
    ),
    "extras must be objects such as { name: \"search\" }",
  );

  if (!catalog || !isNonBlank(catalog.type) || !isNonBlank(catalog.id)) return null;
  return { catalogType: catalog.type, catalogId: catalog.id };
}

// ---------------------------------------------------------------- catalog

async function checkCatalog(
  catalogType: string,
  catalogId: string,
): Promise<{ ids: string[]; names: string[] } | null> {
  console.log("\ncatalog");
  const path = `/catalog/${catalogType}/${catalogId}.json`;
  const res = await get(path);
  if (!checkEnvelope(`GET ${path}`, res)) return null;

  const body = parseJson("catalog body", res.body) as Record<string, unknown> | null;
  if (!body) return null;

  const schemaIssues = issues("", catalogResponseSchema.safeParse(body));
  assert("matches @stremio-addon/zod catalogResponseSchema", schemaIssues.length === 0, schemaIssues.join("; "));

  const metas = Array.isArray(body.metas) ? (body.metas as Record<string, unknown>[]) : [];
  pass("catalog is { metas: [...] }", `${metas.length} items`);

  const bad = metas.filter((meta) => !isNonBlank(meta.id) || !isNonBlank(meta.type) || !isNonBlank(meta.name));
  assert("Nuvio: every item has id/type/name", bad.length === 0, `${bad.length} item(s) missing a required field`);

  const badShape = metas.filter(
    (meta) => meta.posterShape !== undefined && !POSTER_SHAPES.includes(String(meta.posterShape)),
  );
  assert("posterShape is poster/square/landscape", badShape.length === 0, `${badShape.length} item(s) have an unknown posterShape`);

  const badGenres = metas.filter(
    (meta) => meta.genres !== undefined && (!Array.isArray(meta.genres) || !meta.genres.every(isNonBlank)),
  );
  assert("genres is an array of non-blank strings", badGenres.length === 0, `${badGenres.length} item(s) have invalid genres`);

  return {
    ids: metas.map((meta) => String(meta.id)),
    names: metas.map((meta) => String(meta.name)),
  };
}

// ---------------------------------------------------------------- meta

async function checkMeta(type: string, id: string): Promise<void> {
  console.log("\nmeta");
  // Nuvio percent-encodes the id segment (`rj%3A123`), Stremio sends it raw.
  const encoded = `/meta/${type}/${encodeURIComponent(id)}.json`;
  const encodedRes = await get(encoded);
  if (!checkEnvelope(`GET ${encoded}`, encodedRes)) return;

  const body = parseJson("meta body", encodedRes.body) as { meta?: Record<string, unknown> } | null;
  if (!body) return;

  const schemaIssues = issues("", metaResponseSchema.safeParse(body));
  assert("matches @stremio-addon/zod metaResponseSchema", schemaIssues.length === 0, schemaIssues.join("; "));

  assert("Nuvio: meta is an object, not null", typeof body.meta === "object" && body.meta !== null, "meta must be an object");
  const meta = body.meta ?? {};
  assert(
    "Nuvio: meta has id/type/name",
    isNonBlank(meta.id) && isNonBlank(meta.type) && isNonBlank(meta.name),
    "meta needs id, type and name",
  );
  assert("meta.id matches the requested id", meta.id === id, `got ${JSON.stringify(meta.id)}`);

  const rawRes = await get(`/meta/${type}/${id}.json`);
  assert(
    "encoded and raw ids return the same meta",
    rawRes.status === 200 && rawRes.body === encodedRes.body,
    `raw id answered HTTP ${rawRes.status}`,
  );

  const unknownRes = await get(`/meta/${type}/rj:definitely-not-an-event.json`);
  const cors = unknownRes.headers.get("access-control-allow-origin");
  assert(
    "unknown meta id is a 404 with CORS (never `meta: null`)",
    unknownRes.status === 404 && cors === "*",
    `HTTP ${unknownRes.status}, CORS ${JSON.stringify(cors)}`,
  );
}

// ---------------------------------------------------------------- streams

async function checkStreams(type: string, id: string): Promise<void> {
  console.log("\nstreams");
  const path = `/stream/${type}/${encodeURIComponent(id)}.json`;
  const res = await get(path);
  if (!checkEnvelope(`GET ${path}`, res)) return;

  const body = parseJson("streams body", res.body) as { streams?: Record<string, unknown>[] } | null;
  if (!body) return;

  const schemaIssues = issues("", streamResponseSchema.safeParse(body));
  assert("matches @stremio-addon/zod streamResponseSchema", schemaIssues.length === 0, schemaIssues.join("; "));

  const streams = Array.isArray(body.streams) ? body.streams : [];
  pass("streams is { streams: [...] }", `${streams.length} items, ${res.ms}ms`);

  const playable = streams.filter(
    (stream) =>
      isNonBlank(stream.url) || isNonBlank(stream.infoHash) || isNonBlank(stream.externalUrl),
  );
  assert(
    "Nuvio: every stream has a playable target",
    playable.length === streams.length,
    `${streams.length - playable.length} stream(s) have no url/infoHash/externalUrl`,
  );

  const badUrls = streams.filter((stream) => {
    if (!isNonBlank(stream.url)) return false;
    try {
      const url = new URL(stream.url);
      return url.protocol !== "http:" && url.protocol !== "https:";
    } catch {
      return true;
    }
  });
  assert("every stream url is http(s)", badUrls.length === 0, `${badUrls.length} stream(s) have a non-http url`);

  const unknownRes = await get(`/stream/${type}/rj:definitely-not-an-event.json`);
  const unknown = unknownRes.status === 200 ? parseJson("unknown stream body", unknownRes.body) : null;
  assert(
    "unknown stream id is { streams: [] }",
    unknownRes.status === 200 && Array.isArray((unknown as { streams?: unknown })?.streams) &&
      ((unknown as { streams: unknown[] }).streams.length === 0),
    `HTTP ${unknownRes.status}`,
  );
}

// ---------------------------------------------------------------- extras

async function checkExtras(type: string, catalogId: string, ids: string[], names: string[]): Promise<void> {
  console.log("\nextras");
  const base = `/catalog/${type}/${catalogId}`;

  // Multiple extras in one path segment, the way Nuvio sends them.
  const multi = await get(`${base}/search=${encodeURIComponent("a")}&skip=0.json`);
  if (checkEnvelope("GET /catalog/.../search=a&skip=0.json", multi)) {
    const body = parseJson("search body", multi.body) as { metas?: unknown[] } | null;
    const schemaIssues = issues("", catalogResponseSchema.safeParse(body));
    assert("search+skip parses as two extras", schemaIssues.length === 0 && Array.isArray(body?.metas), schemaIssues.join("; "));
  }

  const unknownCatalog = await get(`/catalog/${type}/not-a-catalog.json`);
  const unknownBody = parseJson("unknown catalog body", unknownCatalog.body) as { metas?: unknown[] } | null;
  assert(
    "unknown catalog id is { metas: [] }",
    unknownCatalog.status === 200 && Array.isArray(unknownBody?.metas) && unknownBody!.metas!.length === 0,
    `HTTP ${unknownCatalog.status}`,
  );

  const wrongType = await get(`/stream/movie/rj:whatever.json`);
  const wrongBody = parseJson("wrong type body", wrongType.body) as { streams?: unknown[] } | null;
  assert(
    "a type we do not serve is { streams: [] }",
    wrongType.status === 200 && Array.isArray(wrongBody?.streams),
    `HTTP ${wrongType.status}`,
  );

  if (ids.length === 0) {
    console.log(`  ${gray("skip")} catalog is empty: paging and search checks need at least one item`);
    return;
  }

  // Nuvio paginates by re-asking with skip = items already shown.
  const page = await get(`${base}/skip=1.json`);
  const pageBody = parseJson("skip body", page.body) as { metas?: { id?: string }[] } | null;
  const pageIds = (pageBody?.metas ?? []).map((meta) => String(meta.id));
  assert(
    "skip=1 drops exactly the first item",
    JSON.stringify(pageIds) === JSON.stringify(ids.slice(1)),
    `got ${pageIds.length} items, expected ${ids.length - 1} (did the listing change mid-check?)`,
  );

  const beyond = await get(`${base}/skip=${ids.length + 50}.json`);
  const beyondBody = parseJson("skip body", beyond.body) as { metas?: unknown[] } | null;
  assert(
    "skip past the end is an empty page",
    beyond.status === 200 && Array.isArray(beyondBody?.metas) && beyondBody!.metas!.length === 0,
    `HTTP ${beyond.status}, got ${beyondBody?.metas?.length ?? "no"} item(s)`,
  );

  // A search for the first event's own name must include it.
  const query = names[0]!.split(" ")[0] ?? names[0]!;
  const search = await get(`${base}/search=${encodeURIComponent(query)}.json`);
  const searchBody = parseJson("search body", search.body) as { metas?: { id?: string }[] } | null;
  const searchIds = (searchBody?.metas ?? []).map((meta) => String(meta.id));
  assert(
    `search=${JSON.stringify(query)} finds the item`,
    searchIds.includes(ids[0]!),
    `search returned ${searchIds.length} item(s), none matching`,
  );
}

// ---------------------------------------------------------------- artwork

async function checkArtwork(): Promise<void> {
  console.log("\nartwork");
  const res = await get("/art/placeholder");
  const cors = res.headers.get("access-control-allow-origin");
  const contentType = res.headers.get("content-type") ?? "";
  assert(
    "GET /art/placeholder is an image with CORS",
    res.status === 200 && cors === "*" && contentType.startsWith("image/"),
    `HTTP ${res.status}, CORS ${JSON.stringify(cors)}, type ${JSON.stringify(contentType)}`,
  );

  const missing = await get("/art/poster/does/not/exist.png");
  assert(
    "artwork misses answer with CORS",
    missing.headers.get("access-control-allow-origin") === "*",
    "missing Access-Control-Allow-Origin on the 404",
  );
}

// ---------------------------------------------------------------- run

async function main() {
  console.log(`Protocol check against ${BASE}`);
  const catalog = await checkManifest().catch((error) => {
    fail("manifest", error instanceof Error ? error.message : String(error));
    return null;
  });

  if (catalog) {
    const items = await checkCatalog(catalog.catalogType, catalog.catalogId).catch((error) => {
      fail("catalog", error instanceof Error ? error.message : String(error));
      return null;
    });

    if (items) {
      await checkExtras(catalog.catalogType, catalog.catalogId, items.ids, items.names).catch((error) => {
        fail("extras", error instanceof Error ? error.message : String(error));
      });

      if (items.ids.length > 0) {
        const id = process.env.CHECK_STREAM_ID?.trim() || items.ids[0]!;
        await checkMeta(catalog.catalogType, id).catch((error) => {
          fail("meta", error instanceof Error ? error.message : String(error));
        });
        if (CHECK_STREAMS) {
          await checkStreams(catalog.catalogType, id).catch((error) => {
            fail("streams", error instanceof Error ? error.message : String(error));
          });
        } else {
          console.log(`\n${gray("skip")} streams (CHECK_STREAMS=0)`);
        }
      } else {
        console.log(`\n${gray("skip")} meta/streams: the catalog has no live events right now`);
      }
    }
  }

  await checkArtwork().catch((error) => {
    fail("artwork", error instanceof Error ? error.message : String(error));
  });

  console.log();
  if (failures === 0) {
    console.log(green(`all ${checks} protocol checks passed`));
    return;
  }
  console.log(red(`${failures} of ${checks} protocol checks failed`));
  process.exit(1);
}

await main();
