import { PROXY_URL, PROXY_PASSWORD } from "./config.ts";

export function proxyStream(targetUrl: string, referer?: string): string {
  const params = new URLSearchParams({ url: targetUrl, api_password: PROXY_PASSWORD });
  if (referer) params.set("referer", referer);
  return `${PROXY_URL}/proxy/stream?${params.toString()}`;
}
