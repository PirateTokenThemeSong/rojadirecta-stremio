import { z } from "zod";
import { warn } from "./logger.ts";

// Zod schemas for the Stremio addon protocol:
// https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/api/responses/stream.md

function isHttpUrl(v: string): boolean {
  if (v.length === 0 || v.length > 2048) return false;
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

const cleanString = (max: number) =>
  z
    .string()
    .transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max))
    .refine((s) => s.length > 0, { message: "empty string" });

const httpUrl = z.string().max(2048).refine(isHttpUrl, { message: "not http(s) url" });

const bingeGroup = cleanString(100).transform((s) =>
  s.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/-+/g, "-"),
);

export const BehaviorHintsSchema = z
  .object({
    notWebReady: z.boolean().optional(),
    bingeGroup,
    countryWhitelist: z
      .array(z.string().regex(/^[a-z]{3}$/, "ISO 3166-1 alpha-3 lowercase"))
      .max(50)
      .optional(),
    countryBlacklist: z
      .array(z.string().regex(/^[a-z]{3}$/, "ISO 3166-1 alpha-3 lowercase"))
      .max(50)
      .optional(),
    proxyHeaders: z
      .object({
        request: z.record(z.string(), z.string()).optional(),
        response: z.record(z.string(), z.string()).optional(),
      })
      .strip()
      .optional(),
    videoHash: z.string().max(200).optional(),
    videoSize: z.number().optional(),
    filename: z.string().max(200).optional(),
  })
  .partial()
  .strip();

export const SubtitleSchema = z
  .object({
    id: cleanString(100),
    url: httpUrl,
    lang: cleanString(20),
    label: cleanString(200).optional(),
  })
  .strip();

const ArchiveSourceSchema = z
  .object({
    url: httpUrl,
    bytes: z.number().int().min(0).optional(),
  })
  .strip();

export const StreamSchema = z
  .object({
    url: httpUrl.optional(),
    ytId: z.string().min(1).max(100).optional(),
    infoHash: z
      .string()
      .regex(/^[a-f0-9]{40}$/i, "infoHash must be 40 hex chars")
      .transform((s) => s.toLowerCase())
      .optional(),
    fileIdx: z.number().int().min(0).optional(),
    fileMustInclude: z.string().max(200).optional(),
    nzbUrl: httpUrl.optional(),
    servers: z.array(z.string().max(500)).max(20).optional(),
    rarUrls: z.array(ArchiveSourceSchema).max(20).optional(),
    zipUrls: z.array(ArchiveSourceSchema).max(20).optional(),
    "7zipUrls": z.array(ArchiveSourceSchema).max(20).optional(),
    tgzUrls: z.array(ArchiveSourceSchema).max(20).optional(),
    tarUrls: z.array(ArchiveSourceSchema).max(20).optional(),
    externalUrl: httpUrl.optional(),
    sources: z.array(z.string().max(500)).max(50).optional(),
    name: cleanString(100).optional().default("Rojadirecta"),
    title: cleanString(200).optional(),
    description: cleanString(500).optional(),
    behaviorHints: BehaviorHintsSchema.optional(),
    subtitles: z.array(SubtitleSchema).max(20).optional(),
  })
  .strip()
  .superRefine((s, ctx) => {
    if (
      !s.url &&
      !s.ytId &&
      !s.infoHash &&
      !s.nzbUrl &&
      !s.externalUrl &&
      !s.rarUrls &&
      !s.zipUrls &&
      !s["7zipUrls"] &&
      !s.tgzUrls &&
      !s.tarUrls
    ) {
      ctx.addIssue({
        code: "custom",
        message: "stream needs url, ytId, infoHash, nzbUrl, archive urls or externalUrl",
      });
    }
  })
  .transform((s) => {
    const out = { ...s } as Record<string, unknown>;
    // Omit empty subtitles — some clients reject `"subtitles": []`.
    if (Array.isArray(out.subtitles) && (out.subtitles as unknown[]).length === 0) {
      delete out.subtitles;
    }
    if (!out.title) out.title = out.name;
    return out;
  });

export type ValidatedStream = z.infer<typeof StreamSchema>;

export const StreamsResponseSchema = z.object({
  // Fault-tolerant: each element is validated individually so one bad
  // stream is dropped while the rest are kept. Never use a plain
  // z.array(StreamSchema) here — a single invalid item would fail the
  // whole response and Stremio would get zero streams.
  streams: z
    .array(z.unknown())
    .transform((items) => sanitizeStreams(items)),
});

export const MetaSchema = z
  .object({
    id: cleanString(100),
    type: cleanString(20),
    name: cleanString(200),
    poster: httpUrl.optional(),
    posterShape: z.enum(["square", "landscape", "portrait"]).optional(),
    background: httpUrl.optional(),
    logo: httpUrl.optional(),
    description: cleanString(1000).optional(),
    releaseInfo: cleanString(100).optional(),
    genres: z.array(z.string().max(50)).max(10).optional(),
  })
  .strip();

/** Validate one stream, returning null (and warning) if it must be dropped. */
export function sanitizeStream(input: unknown): ValidatedStream | null {
  const parsed = StreamSchema.safeParse(input);
  if (!parsed.success) {
    warn("schema", `dropping invalid stream: ${parsed.error.issues[0]?.message}`);
    return null;
  }
  return parsed.data as ValidatedStream;
}

/** Filter + dedupe a stream list so the response is always schema-valid. */
export function sanitizeStreams(input: unknown[]): ValidatedStream[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: ValidatedStream[] = [];
  for (const item of input) {
    const s = sanitizeStream(item);
    if (!s) continue;
    const key = (s.url ??
      s.externalUrl ??
      s.ytId ??
      s.infoHash ??
      s.nzbUrl ??
      JSON.stringify(s)) as string | undefined;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

/** Validate one catalog meta, returning null if it must be dropped. */
export function sanitizeMeta(input: unknown): Record<string, unknown> | null {
  const parsed = MetaSchema.safeParse(input);
  if (!parsed.success) {
    warn("schema", `dropping invalid meta: ${parsed.error.issues[0]?.message}`);
    return null;
  }
  return parsed.data as Record<string, unknown>;
}
