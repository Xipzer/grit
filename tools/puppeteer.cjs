// xipzer · GRIT
// Resolve Puppeteer for the browser checks: PUPPETEER_PATH, a local install,
// then a shared install beside this project on the author's machine.
const path = require('node:path');
const candidates = [
  process.env.PUPPETEER_PATH,
  'puppeteer',
  path.join(process.env.HOME || '', 'WebstormProjects/DogeX_Migration/node_modules/puppeteer'),
].filter(Boolean);
for (const candidate of candidates) {
  try { module.exports = require(candidate); return; } catch { /* try the next */ }
}
throw Error('Puppeteer not found: npm i -D puppeteer or set PUPPETEER_PATH');
