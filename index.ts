import { serve } from "bun";
import * as cheerio from "cheerio";
import { extractStream } from "./src/extractors.ts";

const ROJADIRECTA_URL = "http://www.rojadirecta.eu/";

const PROXY_URL = "https://proxy.example.com";
const PROXY_PASSWORD = "changeme";

function proxyStream(targetUrl: string, referer?: string): string {
  const params = new URLSearchParams({ url: targetUrl, api_password: PROXY_PASSWORD });
  if (referer) params.set("referer", referer);
  return `${PROXY_URL}/proxy/stream?${params.toString()}`;
}

interface Stream {
  name: string;
  url: string;
  language: string;
  type: string;
  quality: string;
  p2p: boolean;
}

interface Event {
  id: string;
  name: string;
  sport: string;
  time: string;
  streams: Stream[];
}

const manifest = {
  id: "org.rojadirecta.stremio",
  version: "1.0.0",
  name: "Rojadirecta",
  description: "Watch live sports streams from rojadirecta.eu",
  resources: ["stream", "catalog", "meta"],
  types: ["tv"],
  catalogs: [
    {
      type: "tv",
      id: "rojadirecta_live",
      name: "Live Sports",
      extra: [
        {
          name: "sport",
          isRequired: false,
          options: [
            "Football",
            "Basketball",
            "Tennis",
            "Cycling",
            "American football",
            "Motorsport",
            "Other",
          ],
        },
        { name: "search", isRequired: false },
      ],
    },
  ],
  idPrefixes: ["rj:"],
  contactEmail: "",
  logo: "https://www.rojadirecta.eu/static/roja.jpg",
  background: "https://www.rojadirecta.eu/static/logo.gif",
};

async function fetchRojadirecta(): Promise<string> {
  const response = await fetch(ROJADIRECTA_URL, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.5",
    },
  });
  return response.text();
}

function parseEvents(html: string): Event[] {
  const $ = cheerio.load(html);
  const events: Event[] = [];

  // Find all event spans with itemscope
  $('span[itemtype="http://schema.org/SportsEvent"]').each((_, element) => {
    const $event = $(element);
    const eventId = $event.attr("class") || "";
    const startDate = $event.find('meta[itemprop="startDate"]').attr("content") || "";
    const time = $event.find(".t").first().text().trim();

    // Extract sport from the menutitle text (e.g., "15:45 Cycling (Grand Tour): La Vuelta Stage 1")
    const menutitleText = $event.find(".menutitle").text().trim();
    // Format: "HH:MM Sport (League): Event Name (HH:MM-HH:MM)"
    const sportMatch = menutitleText.match(/^\d{1,2}:\d{2}\s+([^:]+):/);
    let sport = sportMatch
      ? sportMatch[1].trim()
      : $event.find(".en").first().text().trim() ||
        $event.find(".es").first().text().trim();
    // Clean up bilingual sport names (e.g., "FútbolFootball" -> "Football")
    sport = sport
      .replace("FútbolFootball", "Football")
      .replace("TenisTennis", "Tennis")
      .replace("Fútbol americanoAmerican football", "American football")
      .replace("VóleibolVolleyball", "Volleyball")
      .replace("BaloncestoBasketball", "Basketball")
      .replace("Artes marciales mixtasMixed martial arts", "Mixed martial arts")
      .replace("BéisbolBaseball", "Baseball")
      .replace("CríquetCricket", "Cricket")
      .replace("AutomovilismoMotor Sport", "Motor Sport");

    const name = $event.find('[itemprop="name"]').text().trim();

    if (!name) return;

    // Find the submenu for this event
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

        // Skip header row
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
  if (cached && Date.now() - cached.timestamp < 5 * 60 * 1000) {
    return cached;
  }
  return null;
}

function setEventsCache(events: Event[]) {
  globalThis.rojadirectaCache = { events, timestamp: Date.now() };
}

async function getEvents(): Promise<Event[]> {
  const cached = getEventsCache();
  if (cached) return cached.events;

  try {
    const html = await fetchRojadirecta();
    const events = parseEvents(html);
    setEventsCache(events);
    console.log(`Fetched ${events.length} events with streams`);
    return events;
  } catch (error) {
    console.error("Error fetching rojadirecta:", error);
    return [];
  }
}

function createMeta(event: Event) {
  return {
    id: event.id,
    type: "tv",
    name: event.name,
    sport: event.sport,
    poster: `https://www.rojadirecta.eu/static/roja.jpg`,
    background: "https://www.rojadirecta.eu/static/logo.gif",
    logo: "https://www.rojadirecta.eu/static/roja.jpg",
    description: `Live ${event.sport}: ${event.name} at ${new Date(event.time).toLocaleTimeString()}`,
    releaseInfo: event.time,
    genres: [event.sport],
  };
}

function createStreams(event: Event) {
  return event.streams.map((stream, index) => ({
    url: stream.url,
    title: `${stream.name} (${stream.language}, ${stream.type}, ${stream.quality}kbps)`,
    behaviorHints: {
      notWebReady: true,
      bingeGroup: `rojadirecta-${event.id}`,
    },
    subtitles: [],
  }));
}

async function createStreamsWithExtractor(event: Event) {
  const streamsToExtract = event.streams;

  const results = await Promise.allSettled(
    streamsToExtract.map(async (stream, index) => {
      try {
        const extracted = await Promise.race([
          extractStream(stream.url),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("Timeout")), 8000),
          ),
        ]);
        if (extracted.length > 0 && extracted[0].isDirect) {
          const directStream = extracted[0];
          return {
            url: proxyStream(directStream.url, directStream.referer),
            title: `${stream.name} (${stream.language}, ${stream.type}, ${stream.quality}kbps)`,
            behaviorHints: {
              notWebReady: false,
              bingeGroup: `rojadirecta-${event.id}`,
            },
            subtitles: [],
          };
        }
      } catch (e) {
        console.error(`Extractor error for ${stream.url}:`, e);
      }
      return null;
    }),
  );

  const directStreams = results
    .filter((r): r is PromiseFulfilledResult<any> => r.status === "fulfilled")
    .map((r) => r.value)
    .filter((s): s is any => s !== null);

  return directStreams;
}

function logRequest(req: Request, startTime: number, status: number) {
  const url = new URL(req.url);
  const ip =
    req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "unknown";
  const userAgent = req.headers.get("user-agent") || "unknown";
  const duration = Date.now() - startTime;

  console.log(
    `[${new Date().toISOString()}] ${req.method} ${url.pathname}${url.search} | ${status} | ${duration}ms | ${ip} | ${userAgent.substring(0, 80)}`,
  );
}

const server = serve({
  port: 7000,
  async fetch(req) {
    const startTime = Date.now();
    const url = new URL(req.url);
    let path = url.pathname;
    // Handle .json extension in Stremio requests
    path = path.replace(/\.json$/, "");
    // Decode URL-encoded characters (e.g., %3A -> :)
    path = decodeURIComponent(path);
    // Handle Stremio putting query params in path (e.g., /catalog/.../skip=303 or /search=monza)
    const pathParts = path.split("/");
    if (pathParts.length > 4) {
      // Check if last part contains query-like params
      const lastPart = pathParts[pathParts.length - 1];
      if (lastPart.includes("=")) {
        // Move query params to searchParams
        const [key, value] = lastPart.split("=");
        url.searchParams.set(key, value);
        pathParts.pop();
        path = pathParts.join("/");
      }
    }

    // CORS headers
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };

    if (req.method === "OPTIONS") {
      logRequest(req, startTime, 204);
      return new Response(null, { headers: corsHeaders });
    }

    // Manifest endpoint
    if (path === "/manifest") {
      const res = Response.json(manifest, { headers: corsHeaders });
      logRequest(req, startTime, 200);
      return res;
    }

    // Stream endpoint
    if (path.startsWith("/stream/")) {
      const parts = path.split("/");
      const type = parts[2];
      const id = parts[3];

      const events = await getEvents();
      const event = events.find((e) => e.id === id);

      if (!event) {
        const res = Response.json({ streams: [] }, { headers: corsHeaders, status: 404 });
        logRequest(req, startTime, 404);
        return res;
      }

      const streams = await createStreamsWithExtractor(event);
      console.log(streams);
      const res = Response.json({ streams }, { headers: corsHeaders });
      logRequest(req, startTime, 200);
      return res;
    }

    // Catalog endpoint
    if (path.startsWith("/catalog/")) {
      const parts = path.split("/");
      const type = parts[2];
      const catalogId = parts[3];
      const extra = Object.fromEntries(url.searchParams.entries());

      if (catalogId !== "rojadirecta_live") {
        const res = Response.json({ metas: [] }, { headers: corsHeaders, status: 404 });
        logRequest(req, startTime, 404);
        return res;
      }

      const events = await getEvents();
      let filtered = events;

      if (extra.sport) {
        filtered = filtered.filter((e) =>
          e.sport.toLowerCase().includes(extra.sport.toLowerCase()),
        );
      }

      if (extra.search) {
        const search = extra.search.toLowerCase();
        filtered = filtered.filter(
          (e) =>
            e.name.toLowerCase().includes(search) ||
            e.sport.toLowerCase().includes(search),
        );
      }

      const metas = filtered.map(createMeta);
      const res = Response.json({ metas }, { headers: corsHeaders });
      logRequest(req, startTime, 200);
      return res;
    }

    // Meta endpoint
    if (path.startsWith("/meta/")) {
      const parts = path.split("/");
      const type = parts[2];
      const id = parts[3];

      const events = await getEvents();
      const event = events.find((e) => e.id === id);

      if (!event) {
        const res = Response.json({ meta: null }, { headers: corsHeaders, status: 404 });
        logRequest(req, startTime, 404);
        return res;
      }

      const res = Response.json({ meta: createMeta(event) }, { headers: corsHeaders });
      logRequest(req, startTime, 200);
      return res;
    }

    // Root endpoint - addon info
    if (path === "/" || path === "/index.html") {
      const res = new Response(
        `
        <!DOCTYPE html>
        <html>
        <head>
          <title>Rojadirecta Stremio Addon</title>
          <style>
            body { font-family: sans-serif; max-width: 600px; margin: 50px auto; padding: 20px; }
            h1 { color: #D20808; }
            .endpoint { background: #f5f5f5; padding: 10px; margin: 10px 0; border-radius: 4px; font-family: monospace; }
          </style>
        </head>
        <body>
          <h1>🏟️ Rojadirecta Stremio Addon</h1>
          <p>Addon for watching live sports streams from <a href="http://www.rojadirecta.eu">rojadirecta.eu</a></p>
          
          <h2>Endpoints</h2>
          <div class="endpoint">GET /manifest.json</div>
          <div class="endpoint">GET /stream/:type/:id</div>
          <div class="endpoint">GET /catalog/:type/:id</div>
          <div class="endpoint">GET /meta/:type/:id</div>
          
          <h2>Installation</h2>
          <p>Add this URL to Stremio: <code>http://localhost:7000/manifest.json</code></p>
          <p>For remote access, use your public IP or tunnel (ngrok, cloudflare tunnel, etc.)</p>
        </body>
        </html>
      `,
        { headers: { "Content-Type": "text/html", ...corsHeaders } },
      );
      logRequest(req, startTime, 200);
      return res;
    }

    const res = new Response("Not Found", { status: 404, headers: corsHeaders });
    logRequest(req, startTime, 404);
    return res;
  },
});

console.log(`🏟️ Rojadirecta Stremio Addon running on http://localhost:${server.port}`);
console.log(`📋 Manifest: http://localhost:${server.port}/manifest.json`);
console.log(`📺 Add to Stremio: http://localhost:${server.port}/manifest.json`);
