#!/usr/bin/env node
// Captures the README screenshots by driving the real game in headless
// Chromium (Playwright). Start a server first, then:
//
//   node scripts/screenshots.mjs [baseURL] [outDir]
//
// Defaults: http://127.0.0.1:8080/ and docs/images/.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const base = (process.argv[2] || 'http://127.0.0.1:8080/').replace(/\/?$/, '/');
const out = resolve(process.argv[3] || 'docs/images');
mkdirSync(out, { recursive: true });

const wait = (p, ms) => p.waitForTimeout(ms);
// JPEG keeps the repository small; the art survives quality 88 well.
const shot = (p, name) => p.screenshot({ path: `${out}/${name}.jpg`, type: 'jpeg', quality: 88 });

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const errors = [];
const watch = (p) => {
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
};
const page = async (url, opts = { viewport: { width: 1600, height: 900 } }) => {
  const ctx = await browser.newContext(opts);
  const p = await ctx.newPage();
  watch(p);
  await p.goto(base + url);
  return { p, ctx };
};

// Title screen with the hero line-up and language flags.
{
  const { p, ctx } = await page('?lang=en');
  await wait(p, 3500);
  await shot(p, 'title');
  await ctx.close();
}

// Variant / difficulty / hero setup.
{
  const { p, ctx } = await page('?lang=en');
  await wait(p, 1500);
  await p.keyboard.press('Enter');
  await wait(p, 1200);
  await shot(p, 'setup');
  await ctx.close();
}

// First level in the arcade hall, 2D.
{
  const { p, ctx } = await page('?lang=en&autostart=1&level=1');
  await wait(p, 5000);
  await shot(p, 'arcade-2d');
  await ctx.close();
}

// 2D gameplay (demo autopilot) on the beach.
{
  const { p, ctx } = await page('?lang=en&demo=1&level=22&variant=arkanoid&hero=hedda&view=2d');
  await wait(p, 9000);
  await shot(p, 'gameplay-2d');
  await ctx.close();
}

// Boss intro and the boss fight in 3D, in Swedish.
{
  const { p, ctx } = await page('?lang=sv&autostart=1&level=10&view=3d');
  await wait(p, 3000);
  await shot(p, 'boss-intro');
  await p.click('text=Hoppa över');
  await wait(p, 3500);
  await p.keyboard.press('Space');
  await wait(p, 5000);
  await shot(p, 'boss-3d');
  await p.keyboard.press('KeyH');
  await wait(p, 800);
  await shot(p, 'help-sv');
  await ctx.close();
}

// Jungle scene in the demo, 3D view.
{
  const { p, ctx } = await page('?lang=en&demo=1&level=33&variant=arkanoid&hero=olle&view=3d');
  await wait(p, 9000);
  await shot(p, 'jungle');
  await ctx.close();
}

// Phone, portrait.
{
  const { p, ctx } = await page('?lang=en&autostart=1&level=21', { ...devices['iPhone 13'] });
  await wait(p, 4000);
  await shot(p, 'phone');
  await ctx.close();
}

await browser.close();
if (errors.length) {
  console.error('console errors:\n' + errors.join('\n'));
  process.exitCode = 1;
}
console.log(`screenshots written to ${out}`);
