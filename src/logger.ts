export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  // The addon protocol is GET-only (plus HEAD/OPTIONS preflight).
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Range",
  // Players fetch /proxy/local and artwork cross-origin with Range requests.
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
};

const DEBUG = Bun.env.DEBUG === "1" || Bun.env.DEBUG === "true";

const C = {
  reset: "\x1b[0m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[36m",
  gray: "\x1b[90m",
};

function render(tag: string, color: string, args: unknown[]): string {
  const msg = args
    .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
    .join(" ");
  return `${color}[${tag}]${C.reset} ${msg}`;
}

export function debug(tag: string, ...args: unknown[]): void {
  if (!DEBUG) return;
  console.log(render(tag, C.gray, args));
}

export function info(tag: string, ...args: unknown[]): void {
  console.log(render(tag, C.blue, args));
}

export function ok(tag: string, ...args: unknown[]): void {
  console.log(render(tag, C.green, args));
}

export function warn(tag: string, ...args: unknown[]): void {
  console.warn(render(tag, C.yellow, args));
}

export function error(tag: string, ...args: unknown[]): void {
  console.error(render(tag, C.red, args));
}

export function logRequest(req: Request, startTime: number, status: number) {
  const url = new URL(req.url);
  const ip =
    req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "unknown";
  const userAgent = req.headers.get("user-agent") || "unknown";
  const duration = Date.now() - startTime;

  const color = status >= 500 ? C.red : status >= 400 ? C.yellow : C.green;

  console.log(
    `${color}[${new Date().toISOString()}] ${req.method} ${url.pathname}${url.search} | ${status} | ${duration}ms | ${ip} | ${userAgent.substring(0, 80)}${C.reset}`,
  );
}
