// xipzer · GRIT
// Resolve Puppeteer for the browser checks: PUPPETEER_PATH, a local install,
// then a shared install in the user's cache folder.
const path = require('node:path');
const candidates = [
  process.env.PUPPETEER_PATH,
  'puppeteer',
  path.join(process.env.HOME || '', '.cache/grit/puppeteer'),
].filter(Boolean);
for (const candidate of candidates) {
  try { module.exports = require(candidate); return; } catch { /* try the next */ }
}
throw Error('Puppeteer not found: npm i -D puppeteer or set PUPPETEER_PATH');
