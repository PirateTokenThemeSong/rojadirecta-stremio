// Regenerates the brand images used by the README and by /art/brand.
// Usage: bun run scripts/brand.ts
import { Jimp } from "jimp";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const BG = 0x0e0e10ff;
const ACCENT = 0xd20808ff;

const wm = await Jimp.read(await readFile("assets/rojadirecta.gif"));

function card(width: number, height: number, ratio: number) {
  const base = new Jimp({ width, height, color: BG });
  const mark = wm.clone();
  const scale = Math.min((width * ratio) / mark.width, (height * ratio) / mark.height);
  mark.resize({ w: Math.round(mark.width * scale), h: Math.round(mark.height * scale) });
  base.composite(mark, Math.round((width - mark.width) / 2), Math.round((height - mark.height) / 2));
  const bar = new Jimp({ width, height: Math.round(height * 0.03), color: ACCENT });
  base.composite(bar, 0, height - bar.height);
  return base;
}

await mkdir("brand", { recursive: true });

const logo = card(512, 512, 0.72);
const logoPng = await logo.getBuffer("image/png");
await writeFile("brand/logo_512.png", logoPng);
await writeFile("assets/brand.png", logoPng);

const banner = card(1600, 420, 0.62);
await writeFile("brand/banner.png", await banner.getBuffer("image/png"));

console.log("wrote brand/logo_512.png, brand/banner.png, assets/brand.png");
