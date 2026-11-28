export const VERSION = "0.1.0";

export const ADDON_ID = "org.rojadirecta.stremio";

/**
 * Stremio needs absolute URLs for the addon artwork, so the manifest is built
 * per request from the origin the addon was reached on (unless PUBLIC_URL is
 * set — that only affects stream URLs, see converters.ts).
 */
export function buildManifest(origin: string) {
  return {
    id: ADDON_ID,
    version: VERSION,
    name: "Rojadirecta",
    description:
      "Live sport from rojadirecta.eu in Stremio: football first, with match posters and kick-off times.",
    logo: `${origin}/art/brand`,
    background: `${origin}/art/brand`,
    resources: ["stream", "catalog", "meta"],
    types: ["tv"],
    catalogs: [
      {
        type: "tv",
        id: "rojadirecta_live",
        name: "Live Football",
        extra: [
          { name: "sport", isRequired: false, options: ["Football"] },
          { name: "search", isRequired: false },
        ],
      },
    ],
    idPrefixes: ["rj:"],
    behaviorHints: { configurable: false },
  };
}
