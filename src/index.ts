import { serve } from "bun";
import { handleRequest } from "./handler.ts";

const PORT = Number(process.env.PORT ?? 7000);

const server = serve({
  port: PORT,
  hostname: "0.0.0.0",
  // Stream extraction fans out dozens of upstream crawls and routinely
  // takes 30-60s. Bun's default idleTimeout (10s) kills the connection
  // before slow responses are sent, which Stremio sees as a failed fetch.
  idleTimeout: 120,
  fetch: handleRequest,
});

console.log(`🏟️ Rojadirecta addon running on http://localhost:${server.port}`);
console.log(`📋 Manifest: http://localhost:${server.port}/manifest.json`);
console.log(`📺 Add to Stremio or Nuvio: http://localhost:${server.port}/manifest.json`);
