import * as cheerio from "cheerio";
import { ROJADIRECTA_URL, CACHE_TTL } from "./config.ts";
import type { Event, Stream } from "./types.ts";

declare global {
  // eslint-disable-next-line no-var
  var rojadirectaCache: { events: Event[]; timestamp: number } | undefined;
}

async function fetchRojadirecta(): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(ROJADIRECTA_URL, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.5",
      },
      signal: controller.signal,
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    return decodeHtml(bytes, response.headers.get("content-type") ?? "");
  } finally {
    clearTimeout(timer);
  }
}

// rojadirecta serves iso-8859-1 (see <meta charset>) but without a charset in
// the Content-Type header, so `response.text()` would decode the bytes as
// UTF-8 and turn "Atlético" into "Atl�tico". Sniff the charset instead.
function decodeHtml(bytes: Uint8Array, contentType: string): string {
  let charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  if (!charset) {
    // Latin-1 is a byte-preserving view, safe to sniff the <meta> tag with.
    const head = new TextDecoder("windows-1252").decode(bytes.subarray(0, 4096));
    charset = /charset=["']?([\w-]+)/i.exec(head)?.[1];
  }
  try {
    return new TextDecoder((charset ?? "utf-8") as "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}


// rojadirecta mixes encodings in one latin-1 document: event names are
// latin-1 ("Atlético") while menu labels are UTF-8 ("FÃºbtol").
// After decoding the page as windows-1252, re-decode runs that are valid
// UTF-8 so both families come out right.
function repairMojibake(text: string): string {
  if (!text) return text;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0xff) return text;
  }
  if (!/[ÂÃ]/.test(text)) return text;
  try {
    const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return text;
  }
}

function parseEvents(html: string): Event[] {
  const $ = cheerio.load(html);
  const events: Event[] = [];

  $('span[itemtype="http://schema.org/SportsEvent"]').each((_, element) => {
    const $event = $(element);
    const eventId = $event.attr("class") || "";
    const startDate = $event.find('meta[itemprop="startDate"]').attr("content") || "";

    const menutitleText = $event.find(".menutitle").text().trim();
    const sportMatch = menutitleText.match(/^\d{1,2}:\d{2}\s+([^:]+):/);
    let sport = sportMatch
      ? sportMatch[1]?.trim() ?? ""
      : $event.find(".en").first().text().trim() ||
        $event.find(".es").first().text().trim();
    sport = repairMojibake(sport)
      .replace("FútbolFootball", "Football")
      .replace("TenisTennis", "Tennis")
      .replace("Fútbol americanoAmerican football", "American football")
      .replace("VóleibolVolleyball", "Volleyball")
      .replace("BaloncestoBasketball", "Basketball")
      .replace("Artes marciales mixtasMixed martial arts", "Mixed martial arts")
      .replace("BéisbolBaseball", "Baseball")
      .replace("CríquetCricket", "Cricket")
      .replace("AutomovilismoMotor Sport", "Motor Sport");

    const name = repairMojibake($event.find('[itemprop="name"]').text().trim());

    if (!name) return;

    const submenuId = `sub${eventId}`;
    const $submenu = $(`#${submenuId}`);

    const streams: Stream[] = [];
    $submenu.find("table.taboastreams tbody tr").each((_, row) => {
      const $row = $(row);
      const cells = $row.find("td");

      if (cells.length >= 6) {
        const p2p = $(cells[0]).text().trim();
        const streamName = $(cells[1]).text().trim();
        const language = $(cells[2]).text().trim();
        const type = $(cells[3]).text().trim();
        const quality = $(cells[4]).text().trim();
        const url = $(cells[5]).find("a").attr("href") || "";

        if (
          streamName &&
          !streamName.toLowerCase().includes("nombre") &&
          !streamName.toLowerCase().includes("name")
        ) {
          streams.push({
            name: streamName,
            url,
            language,
            type,
            quality,
            p2p: p2p.toUpperCase() === "YES" || p2p.toUpperCase() === "SI",
          });
        }
      }
    });

    if (streams.length > 0) {
      events.push({
        id: `rj:${eventId}`,
        name,
        sport,
        time: startDate,
        streams,
      });
    }
  });

  return events;
}

function getEventsCache(): { events: Event[]; timestamp: number } | null {
  const cached = globalThis.rojadirectaCache;
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return cached;
  }
  return null;
}

function setEventsCache(events: Event[]) {
  globalThis.rojadirectaCache = { events, timestamp: Date.now() };
}

function isFootball(event: Event): boolean {
  const sport = event.sport.toLowerCase();
  return (
    (sport.includes("football") || sport.includes("futbol")) &&
    !sport.includes("american football")
  );
}

export async function getEvents(): Promise<Event[]> {
  const cached = getEventsCache();
  if (cached) return cached.events;

  try {
    const html = await fetchRojadirecta();
    const all = parseEvents(html);
    const events = all.filter(isFootball);
    setEventsCache(events);
    console.log(`Fetched ${events.length} football events (of ${all.length} total)`);
    return events;
  } catch (error) {
    console.error("Error fetching rojadirecta:", error);
    // Fall back to the last known events (even if stale) so the addon
    // keeps working when rojadirecta.eu is slow or unreachable.
    if (globalThis.rojadirectaCache) {
      console.warn("Serving stale events cache due to fetch failure");
      return globalThis.rojadirectaCache.events;
    }
    return [];
  }
}
