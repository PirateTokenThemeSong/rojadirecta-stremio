import { debug } from "./logger.ts";
import type { Event } from "./types.ts";

// Artwork comes from the community repo https://github.com/qwertyuiop8899/logo:
//  - per-team logos            (<League>/<team>.png)
//  - pre-rendered match posters (<League>/<home>_vs_<away>.png)
//  - league / competition / sport logos at the repo root (Soccer.png, NFL.png…)
// This module only *resolves* which repo file to use; artwork.ts fetches it,
// renders it to a 16:9 poster and stamps the rojadirecta watermark.
const REPO = "https://raw.githubusercontent.com/qwertyuiop8899/logo/main";

type League = "SerieA" | "SerieB";

interface TeamRef {
  league: League;
  slug: string;
}

// Every team that has a logo/poster in the repo. Slug == file name (minus .png).
const LEAGUE_TEAMS: Record<League, string[]> = {
  SerieA: [
    "atalanta",
    "bologna",
    "cagliari",
    "como",
    "cremonese",
    "fiorentina",
    "genoa",
    "inter",
    "juventus",
    "lazio",
    "lecce",
    "milan",
    "napoli",
    "parma",
    "pisa",
    "roma",
    "sassuolo",
    "torino",
    "udinese",
    "verona",
  ],
  SerieB: [
    "avellino",
    "bari",
    "carrarese",
    "catanzaro",
    "cesena",
    "empoli",
    "entella",
    "frosinone",
    "juvestabia",
    "mantova",
    "modena",
    "monza",
    "padova",
    "palermo",
    "pescara",
    "reggiana",
    "sampdoria",
    "spezia",
    "sudtirol",
    "venezia",
  ],
};

// Alternative spellings rojadirecta uses (Spanish/English/Italian) → team slug.
const EXTRA_ALIASES: Record<string, string> = {
  // Serie A
  "inter milan": "inter",
  "inter de milan": "inter",
  "internazionale": "inter",
  "internazionale milano": "inter",
  "ac milan": "milan",
  juve: "juventus",
  "as roma": "roma",
  "ss lazio": "lazio",
  "ssc napoli": "napoli",
  napoles: "napoli",
  "acf fiorentina": "fiorentina",
  "hellas verona": "verona",
  "genoa cfc": "genoa",
  bolonia: "bologna",
  genova: "genoa",
  turin: "torino",
  "udinese calcio": "udinese",
  "cagliari calcio": "cagliari",
  "como 1907": "como",
  "us lecce": "lecce",
  "parma calcio": "parma",
  "pisa sc": "pisa",
  "us sassuolo": "sassuolo",
  "us cremonese": "cremonese",
  "atalanta bc": "atalanta",
  // Serie B
  "us avellino": "avellino",
  "as bari": "bari",
  "carrarese calcio": "carrarese",
  "us catanzaro": "catanzaro",
  "cesena fc": "cesena",
  "juve stabia": "juvestabia",
  "virtus entella": "entella",
  "mantova 1911": "mantova",
  "ac monza": "monza",
  "calcio padova": "padova",
  "palermo fc": "palermo",
  "pescara calcio": "pescara",
  "ac reggiana": "reggiana",
  "uc sampdoria": "sampdoria",
  "spezia calcio": "spezia",
  "sud tirol": "sudtirol",
  "venezia fc": "venezia",
  venecia: "venezia",
  "empoli fc": "empoli",
  "frosinone calcio": "frosinone",
};

// League/competition logos that live at the repo root.
const COMPETITIONS: [RegExp, string][] = [
  [/serie\s*a\b|seriea/i, "SerieA/seriea.png"],
  [/serie\s*b\b|serieb/i, "SerieB/serieb.png"],
  [/serie\s*c\b/i, "SerieC.png"],
  [/champions\s*league|\bucl\b/i, "UEFA_Champions_League.png"],
  [/europa\s*league|\bu?el\b/i, "UEFA_Europa_League.png"],
  [/conference\s*league/i, "Conference_League.png"],
  [/coppa\s*italia/i, "Coppa_Italia.png"],
  [/premier\s*league/i, "Premier_League.png"],
  [/bundesliga/i, "Bundesliga.png"],
  [/ligue\s*1\b/i, "Ligue_1.png"],
  [/\bla\s*liga\b/i, "Liga.png"],
  [/\bnfl\b/i, "NFL.png"],
  [/\bnhl\b/i, "NHL.png"],
];

// Generic sport fallbacks when the competition is not one we have a logo for.
// Order matters: "American football" must win over "football".
const SPORTS: [RegExp, string][] = [
  [/american\s*football|\bnfl\b/i, "NFL.png"],
  [/football|\bfutbol\b|\bcalcio\b|soccer/i, "Soccer.png"],
  [/basket/i, "Basket.png"],
  [/tennis/i, "Tennis.png"],
  [/hockey|\bnhl\b/i, "NHL.png"],
  [/baseball/i, "Baseball.png"],
  [/boxing|mixed\s*martial|\bmma\b/i, "Boxing.png"],
  [/formula|\bf1\b/i, "F1.png"],
  [/motogp|motor/i, "MotoGP.png"],
  [/volley|pallavolo/i, "Pallavolo.png"],
  [/darts/i, "Darts.png"],
  [/wrestling/i, "Wrestling.png"],
];

const CONNECTORS = new Set(["de", "del", "della", "di", "do", "da", "of", "the"]);
const CLUB_WORDS = new Set([
  "fc",
  "ac",
  "as",
  "ss",
  "sc",
  "us",
  "ssc",
  "acf",
  "cfc",
  "afc",
  "bc",
  "uc",
  "calcio",
  "club",
  "cf",
  "sv",
  "bk",
  "if",
]);

const ALIASES = new Map<string, TeamRef>();

function norm(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " y ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function findBySlug(slug: string): TeamRef | null {
  for (const league of ["SerieA", "SerieB"] as League[]) {
    if (LEAGUE_TEAMS[league].includes(slug)) return { league, slug };
  }
  return null;
}

for (const league of ["SerieA", "SerieB"] as League[]) {
  for (const slug of LEAGUE_TEAMS[league]) {
    const ref: TeamRef = { league, slug };
    ALIASES.set(norm(slug), ref);
    // "juvestabia" is spelled "Juve Stabia" on most listings.
    if (slug === "juvestabia") ALIASES.set("juve stabia", ref);
  }
}
for (const [alias, slug] of Object.entries(EXTRA_ALIASES)) {
  const ref = findBySlug(slug);
  if (ref) ALIASES.set(norm(alias), ref);
}

function lookupTeam(raw: string | undefined): TeamRef | null {
  if (!raw) return null;
  const n = norm(raw);
  if (!n) return null;

  const parts = n.split(" ").filter(Boolean);
  const noConn = parts.filter((p) => !CONNECTORS.has(p));

  const variants = new Set<string>([n]);
  for (const tokens of [parts, noConn]) {
    if (tokens.length === 0) continue;
    variants.add(tokens.join(" "));
    variants.add(tokens.join(""));
    let start = 0;
    while (start < tokens.length - 1 && CLUB_WORDS.has(tokens[start]!)) start++;
    if (start > 0) variants.add(tokens.slice(start).join(" "));
    let end = tokens.length - 1;
    while (end > 0 && CLUB_WORDS.has(tokens[end]!)) end--;
    if (end < tokens.length - 1) variants.add(tokens.slice(0, end + 1).join(" "));
  }

  for (const v of variants) {
    const ref = ALIASES.get(v);
    if (ref) return ref;
  }
  return null;
}

// "Inter - Milan", "Inter vs Milan", "Inter-Milan" → ["Inter", "Milan"]
function splitTeams(name: string): [string, string] | null {
  const clean = name.replace(/\s+/g, " ").trim();
  let parts = clean.split(/\s+(?:-|–|—|vs\.?|v\.?)\s+/i);
  if (parts.length !== 2) parts = clean.split(/\s*[-–—]\s*/);
  if (parts.length !== 2) return null;
  const home = parts[0]?.trim() ?? "";
  const away = parts[1]?.trim() ?? "";
  return home && away ? [home, away] : null;
}

// --- existence checks (a repo pair file is not knowable offline) ------------

const EXIST_TTL = 6 * 60 * 60 * 1000;
const existsCache = new Map<string, { ok: boolean; ts: number }>();
const inFlight = new Map<string, Promise<boolean>>();

async function checkExists(path: string): Promise<boolean> {
  try {
    const res = await fetch(`${REPO}/${path}`, {
      method: "HEAD",
      signal: AbortSignal.timeout(6000),
    });
    existsCache.set(path, { ok: res.ok, ts: Date.now() });
    return res.ok;
  } catch {
    // Network hiccup: keep the artwork URL instead of degrading to a generic
    // logo, and don't cache the failure so the next request retries.
    return true;
  }
}

async function exists(path: string): Promise<boolean> {
  const cached = existsCache.get(path);
  if (cached && Date.now() - cached.ts < EXIST_TTL) return cached.ok;

  // Collapse concurrent checks for the same file (catalog builds fan out).
  const pending = inFlight.get(path);
  if (pending) return pending;

  if (existsCache.size > 5000) existsCache.clear();
  const promise = checkExists(path).finally(() => inFlight.delete(path));
  inFlight.set(path, promise);
  return promise;
}

// Prefer the "<home>_vs_<away>" poster, then the reverse fixture name.
async function findMatchPoster(home: TeamRef, away: TeamRef): Promise<string | null> {
  const dirs = home.league === away.league ? [home.league] : [home.league, away.league];
  const combos: [string, string][] = [
    [home.slug, away.slug],
    [away.slug, home.slug],
  ];
  for (const dir of dirs) {
    for (const [a, b] of combos) {
      const path = `${dir}/${a}_vs_${b}.png`;
      if (await exists(path)) return path;
    }
  }
  return null;
}

function findLogo(table: [RegExp, string][], text: string): string | null {
  for (const [re, file] of table) {
    if (re.test(text)) return file;
  }
  return null;
}

export interface Artwork {
  /** Repo path used as poster source (null → generic placeholder card). */
  posterPath: string | null;
  /** Repo path used for the small logo overlay in Stremio's detail page. */
  logoPath: string | null;
}

export async function resolveArtwork(event: Event): Promise<Artwork> {
  const competition = findLogo(COMPETITIONS, event.sport);
  const sport = findLogo(SPORTS, event.sport);

  let posterPath: string | null = null;
  let logoPath: string | null = null;

  const teams = splitTeams(event.name);
  if (teams) {
    const home = lookupTeam(teams[0]);
    const away = lookupTeam(teams[1]);

    if (home && away) {
      posterPath = await findMatchPoster(home, away);
      logoPath = `${home.league}/${home.slug}.png`;
    } else {
      const team = home ?? away;
      if (team) {
        posterPath = `${team.league}/${team.slug}.png`;
        logoPath = posterPath;
      }
    }
  }

  if (!posterPath) {
    posterPath = competition ?? sport;
    // Only a real competition logo works as the small overlay logo; a generic
    // sport illustration would look wrong there.
    if (competition) logoPath = logoPath ?? competition;
  }

  debug("poster", `${event.name} (${event.sport}): ${posterPath ?? "placeholder"}`);
  return { posterPath, logoPath };
}
