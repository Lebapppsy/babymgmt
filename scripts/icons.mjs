// Draws the app icons. Run with "node scripts/icons.mjs" after changing the picture.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const out = (n) => fileURLToPath(new URL(`../app/public/${n}.png`, import.meta.url));
const art = (scale) => `<g transform="translate(256 256) scale(${scale}) translate(-256 -256)">
  <path d="M96 246 256 104l160 142v158a22 22 0 0 1-22 22H118a22 22 0 0 1-22-22z" fill="#fff"/>
  <circle cx="256" cy="300" r="74" fill="#F5A93B"/>
  <path d="M256 226c-4-26 24-34 32-18" fill="none" stroke="#F5A93B" stroke-width="13" stroke-linecap="round"/>
  <circle cx="231" cy="294" r="9" fill="#14213D"/><circle cx="281" cy="294" r="9" fill="#14213D"/>
  <path d="M230 322c14 16 38 16 52 0" fill="none" stroke="#14213D" stroke-width="11" stroke-linecap="round"/></g>`;
const badge = `<path d="M60 246 256 70l196 176v196H60z" fill="#fff"/>`;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
for (const [name, size, radius, scale] of [["icon-192", 192, 112, 1], ["icon-512", 512, 112, 1], ["icon-180", 180, 0, 0.95], ["icon-mask", 512, 0, 0.8], ["icon-badge", 96, -1]]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  const inner = radius < 0 ? badge : `<rect width="512" height="512" rx="${radius}" fill="#1B4B9B"/>${art(scale)}`;
  await page.setContent(`<style>body{margin:0}svg{display:block}</style><svg width="${size}" height="${size}" viewBox="0 0 512 512">${inner}</svg>`);
  await page.screenshot({ path: out(name), omitBackground: true });
}
await browser.close();
