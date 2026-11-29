import { isStrictAddonUrl, validateManifest } from "./stremio-schema.ts";

export const VERSION = "0.1.1";

export const ADDON_ID = "org.rojadirecta.stremio";

export const ADDON_NAME = "Rojadirecta";

// Live events are `tv` in both protocols: Stremio treats `tv` as live even
// without `behaviorHints.isLive`, and Nuvio reads it as a live channel. This is
// the only content type the addon advertises — keeping it in sync with the
// football-only listing filter (see rojadirecta.ts) is intentional.
export const CONTENT_TYPE = "tv";

export const CATALOG_ID = "rojadirecta_live";

// Ids are `<prefix><site class>`; clients filter what they send us on it.
const ID_PREFIX = "rj:";

/**
 * Stremio needs absolute URLs for the addon artwork, so the manifest is built
 * per request from the origin the addon was reached on (unless PUBLIC_URL is
 * set — that only affects stream URLs, see converters.ts).
 *
 * Only fields understood by *both* Stremio and Nuvio are present:
 *  - no `behaviorHints.configurable`/`configurationRequired` (nothing to
 *    configure, and both default to false),
 *  - no `catalogs[].pageSize`/`showInHome` (Nuvio-only extensions),
 *  - catalog extras are objects, because both clients require that form, and
 *    only the extras both of them actually send: `search` and `skip`.
 */
export function buildManifest(origin: string) {
  const art = `${origin}/art/brand`;
  const manifest = {
    id: ADDON_ID,
    version: VERSION,
    name: ADDON_NAME,
    description:
      "Live football from rojadirecta.eu in Stremio and Nuvio, with match posters and kick-off times.",
    // Both clients validate `logo` as a URL with a real hostname (Stremio's
    // canonical schema rejects `localhost` and bare IPs), so an addon reached
    // on a LAN address simply ships without it instead of risking the whole
    // manifest being rejected by a strict validator. `background` is a plain
    // string in both protocols and always works.
    logo: isStrictAddonUrl(art) ? art : undefined,
    background: art,
    resources: ["stream", "catalog", "meta"],
    types: [CONTENT_TYPE],
    idPrefixes: [ID_PREFIX],
    catalogs: [
      {
        type: CONTENT_TYPE,
        id: CATALOG_ID,
        name: "Live Football",
        extra: [
          { name: "search", isRequired: false },
          // Declared because we honour it: Nuvio pages by adding `skip=`, and
          // Stremio sends it when a catalog scrolls. Without the declaration
          // Nuvio would show a single page.
          { name: "skip", isRequired: false },
        ],
      },
    ],
  };

  validateManifest(manifest);
  return manifest;
}
