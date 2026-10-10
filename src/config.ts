function env(name: string, fallback: string): string {
  const v = process.env[name];
  return v !== undefined && v !== "" ? v : fallback;
}

export const ROJADIRECTA_URL = env("ROJADIRECTA_URL", "http://www.rojadirecta.eu/");

export const PROXY_URL = env("PROXY_URL", "");
export const PROXY_PASSWORD = env("PROXY_PASSWORD", "");

// Public base URL the *player* (Stremio client) will use to reach this addon's
// local proxy. When Stremio runs on a different device (phone/TV) the stream
// URLs must point at a host that device can reach — i.e. your tunnel/public
// URL, preferably HTTPS. Leave empty to derive it from the incoming request.
export const PUBLIC_URL = env("PUBLIC_URL", "");

export const CACHE_TTL = Number(env("CACHE_TTL", String(5 * 60 * 1000)));
