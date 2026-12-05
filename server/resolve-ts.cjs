// Node module hooks: let plain Node load the shared src/ TypeScript.
//
// Browser lanes write Vite-style TypeScript: extensionless relative imports
// and types mixed into value imports (`import { Foo, SomeType }`). Node's
// built-in type stripping handles neither, so:
//   - resolve: a failing extensionless relative specifier is retried as .ts
//   - load:    .ts files are compiled with oxc (via rolldown, already a Vite
//              dependency), which elides type-only imports like tsc does
// Register this BEFORE importing anything from src/ (server.mjs and the
// tools require it first).

const nodeModule = require('node:module');
const { transformSync } = require('rolldown/experimental');

if (!globalThis.__gritTsHooks) {
  globalThis.__gritTsHooks = true;
  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context);
      } catch (err) {
        const relative = specifier.startsWith('./') || specifier.startsWith('../');
        if (relative && !/\.[cm]?[jt]s$/.test(specifier)) {
          return nextResolve(specifier + '.ts', context);
        }
        throw err;
      }
    },
    load(url, context, nextLoad) {
      if (!url.startsWith('file:') || !url.endsWith('.ts') || url.includes('/node_modules/')) {
        return nextLoad(url, context);
      }
      const loaded = nextLoad(url, { ...context, format: 'module' });
      const source = typeof loaded.source === 'string'
        ? loaded.source
        : Buffer.from(loaded.source).toString('utf8');
      const out = transformSync(new URL(url).pathname, source, { lang: 'ts', sourcemap: false });
      if (out.errors && out.errors.length) {
        throw new Error(`GRIT ts hook: ${url}: ${out.errors.map((e) => e.message).join('; ')}`);
      }
      return { format: 'module', source: out.code, shortCircuit: true };
    },
  });
}
