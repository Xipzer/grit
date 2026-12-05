// Shared preview base URL for every GRIT harness.
//
// Defaults to the dev convention (vite preview on :4173). verify:all points
// GRIT_URL at its own preview server so the batteries always run against the
// build of the checkout under test, not whatever happens to be on :4173.
//
//   const URL = require('./preview-url.cjs')('?menu=0&fresh=1&seed=123');
const BASE = (process.env.GRIT_URL || 'http://localhost:4173').replace(/\/+$/, '');

module.exports = (query = '') => {
  if (!query) return BASE + '/';
  return BASE + '/' + (query.startsWith('?') ? query : '?' + query);
};
