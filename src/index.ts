import { serve } from "bun";
import { handleRequest } from "./handler.ts";

const PORT = Number(process.env.PORT ?? 7000);

const server = serve({
  port: PORT,
  hostname: "0.0.0.0",
  fetch: handleRequest,
});

console.log(`🏟️ Rojadirecta Stremio Addon running on http://localhost:${server.port}`);
console.log(`📋 Manifest: http://localhost:${server.port}/manifest.json`);
console.log(`📺 Add to Stremio: http://localhost:${server.port}/manifest.json`);
