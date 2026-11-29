import { z } from "zod";
import {
  manifestSchema,
  metaDetailSchema,
  metaPreviewSchema,
  streamSchema,
} from "@stremio-addon/zod";
import { error, warn } from "./logger.ts";

// Every response has to be valid for *both* clients at once:
//   Stremio  https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/protocol.md
//   Nuvio    https://nuvio.tv/docs/addon-protocol
//
// So the shapes below are the **intersection** of the two protocols: only
// fields both clients read and document, nothing else. On top of that, each
// item is re-checked against `@stremio-addon/zod` (the canonical Stremio
// schemas), which is what a strict Stremio-side validator uses.
//
// Nuvio is the stricter of the two about *required* values: `id`, `type` and
// `name` must be non-empty on every meta/catalog item, `type` must be one of
// movie/series/channel/tv, `meta` must be an object (never `null`) and every
// stream needs a playable `url`. Those rules are encoded here, and whole live
// responses are checked end-to-end by `scripts/check-protocol.ts`.

export {
  catalogResponseSchema,
  manifestSchema,
  metaPreviewSchema,
  metaResponseSchema,
  streamResponseSchema,
} from "@stremio-addon/zod";

const MAX_URL = 2048;

// Both protocols restrict `type` to this enum. Anything else is a bug on our
// side and is dropped instead of being handed to a client.
const CONTENT_TYPES = ["movie", "series", "channel", "tv"] as const;
const POSTER_SHAPES = ["poster", "square", "landscape"] as const;

function isHttpUrl(value: string): boolean {
  if (value.length === 0 || value.length > MAX_URL) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

// Labels come out of scraped HTML: strip control characters, collapse runs of
// whitespace (Stremio renders them raw) and cap the length.
function clean(value: string, max: number): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

const label = (max: number) => z.string().transform((value) => clean(value, max));

const requiredLabel = (max: number) =>
  label(max).refine((value) => value.length > 0, { message: "empty string" });

// An optional string that disappears when it sanitizes down to nothing, so we
// never emit `""` (Nuvio skips blank values, Stremio renders an empty label).
const optionalLabel = (max: number) =>
  z
    .string()
    .nullish()
    .transform((value) => {
      const cleaned = value === null || value === undefined ? "" : clean(value, max);
      return cleaned.length > 0 ? cleaned : undefined;
    });

const httpUrl = z.string().max(MAX_URL).refine(isHttpUrl, { message: "not an http(s) url" });

// Stremio's canonical `logo` field is a `z.httpUrl()`, which is stricter than
// "parses as a URL": the host must look like a hostname, so an IP address or
// `localhost` is rejected. Self-hosted addons are often reached on exactly
// that, and one rejected field would fail a strict validator on the whole
// response — so artwork URLs are *dropped* rather than allowed to invalidate
// the item, while `poster` (a plain string in both protocols) is always kept.
const strictHttpUrl = z.httpUrl();

const optionalHttpUrl = z
  .string()
  .nullish()
  .transform((value) => {
    const trimmed = (value ?? "").trim();
    return isHttpUrl(trimmed) ? trimmed : undefined;
  });

const optionalStrictHttpUrl = optionalHttpUrl.transform((value) =>
  value !== undefined && strictHttpUrl.safeParse(value).success ? value : undefined,
);

/** True when a URL is safe to ship in a field both protocols validate strictly. */
export function isStrictAddonUrl(value: string): boolean {
  return strictHttpUrl.safeParse(value).success;
}

/**
 * A catalog item *and* a meta, on purpose: both clients accept the same field
 * set for the two (Stremio's Meta Preview is a subset of its Meta Object, and
 * Nuvio reads the same keys in both parsers), so one schema keeps the catalog
 * and the details page identical.
 */
export const ItemSchema = z
  .object({
    id: requiredLabel(200),
    type: z.enum(CONTENT_TYPES),
    name: requiredLabel(200),
    // Required for catalog items by the Stremio docs and always set by
    // converters.ts (`/art/placeholder` is the last-resort fallback).
    poster: httpUrl,
    posterShape: z.enum(POSTER_SHAPES).optional(),
    background: optionalHttpUrl,
    logo: optionalStrictHttpUrl,
    description: optionalLabel(1000),
    releaseInfo: optionalLabel(100),
    genres: z
      .array(requiredLabel(50))
      .max(12)
      .transform((genres) => (genres.length > 0 ? genres : undefined))
      .optional(),
  })
  .strip();

/**
 * A stream. This addon only ever hands out `url` (the playable HLS URL), so
 * torrent/nzb/archive/YouTube fields are deliberately absent: they would be
 * dropped by every client anyway, and Nuvio ignores unknown keys silently.
 */
export const StreamSchema = z
  .object({
    url: httpUrl,
    // Short label (both clients show it as the source name).
    name: requiredLabel(100),
    // Detail line; Nuvio falls back to `title` when `description` is missing,
    // and `description` is only Stremio-owned, so `title` is what we send.
    title: optionalLabel(200),
  })
  .strip()
  .transform((stream) => (stream.title ? stream : { ...stream, title: stream.name }));

export type ValidatedItem = z.infer<typeof ItemSchema>;
export type ValidatedStream = z.infer<typeof StreamSchema>;

function firstIssue(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string {
  const issue = issues[0];
  if (!issue) return "unknown error";
  const path = issue.path.map(String).join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}

/**
 * Validate the manifest shape (Stremio's canonical manifest schema) so a typo
 * in manifest.ts can never reach a client. Reported once per request; the
 * manifest is still served, a missing manifest breaks installation entirely.
 */
export function validateManifest(manifest: unknown): boolean {
  const parsed = manifestSchema.safeParse(manifest);
  if (parsed.success) return true;
  error("schema", `manifest does not match the Stremio schema: ${firstIssue(parsed.error.issues)}`);
  return false;
}

/** Validate one catalog item (Stremio's Meta Preview shape). */
function catalogItem(input: unknown): ValidatedItem | null {
  const parsed = ItemSchema.safeParse(input);
  if (!parsed.success) {
    warn("schema", `dropping invalid catalog item: ${firstIssue(parsed.error.issues)}`);
    return null;
  }
  const canonical = metaPreviewSchema.safeParse(parsed.data);
  if (!canonical.success) {
    warn("schema", `dropping catalog item, Stremio disagrees: ${firstIssue(canonical.error.issues)}`);
    return null;
  }
  return parsed.data;
}

/** Sanitize a catalog list: one bad item is dropped, the rest are kept. */
export function sanitizeCatalogItems(input: unknown[]): ValidatedItem[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const items: ValidatedItem[] = [];
  for (const entry of input) {
    const item = catalogItem(entry);
    if (!item) continue;
    // Nuvio de-duplicates catalog items by id anyway; do it once, here.
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }
  return items;
}

/** Validate one meta (Stremio's Meta Object shape, a superset of Meta Preview). */
export function sanitizeMeta(input: unknown): ValidatedItem | null {
  const parsed = ItemSchema.safeParse(input);
  if (!parsed.success) {
    warn("schema", `invalid meta: ${firstIssue(parsed.error.issues)}`);
    return null;
  }
  const canonical = metaDetailSchema.safeParse(parsed.data);
  if (!canonical.success) {
    warn("schema", `meta rejected by the Stremio schema: ${firstIssue(canonical.error.issues)}`);
    return null;
  }
  return parsed.data;
}

/** Validate one stream, returning null (and warning) if it must be dropped. */
export function sanitizeStream(input: unknown): ValidatedStream | null {
  const parsed = StreamSchema.safeParse(input);
  if (!parsed.success) {
    warn("schema", `dropping invalid stream: ${firstIssue(parsed.error.issues)}`);
    return null;
  }
  if (!streamSchema.safeParse(parsed.data).success) {
    warn("schema", "dropping stream, Stremio disagrees with the sanitized shape");
    return null;
  }
  return parsed.data;
}

/** Filter + dedupe a stream list so `{ streams: [...] }` is always valid. */
export function sanitizeStreams(input: unknown[]): ValidatedStream[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const streams: ValidatedStream[] = [];
  for (const entry of input) {
    const stream = sanitizeStream(entry);
    if (!stream) continue;
    if (seen.has(stream.url)) continue;
    seen.add(stream.url);
    streams.push(stream);
  }
  return streams;
}
