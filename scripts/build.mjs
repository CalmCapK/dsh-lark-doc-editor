/**
 * esbuild-wasm bundler for the client half.
 *
 * Uses esbuild-wasm because downloaded native esbuild.exe binaries cannot be
 * spawned in this environment. Output is wrapped in the DSH client module
 * envelope: window.__ModuleLoader__.load({ id, factory(require) { ... } }).
 */
import esbuild from 'esbuild-wasm';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(root, 'src', 'client', 'index.jsx');
const outfile = path.join(root, 'lib', 'client.js');

await esbuild.initialize({});

const result = await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: ['es2022'],
  jsx: 'transform',
  jsxFactory: 'React.createElement',
  jsxFragment: 'React.Fragment',
  external: ['react'],
  minify: true,
  legalComments: 'none',
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  logLevel: 'warning',
});

if (result.errors?.length) {
  for (const err of result.errors) console.error(err);
  process.exit(1);
}

const code = result.outputFiles[0].text;
const banner = `/* dsh-lark-doc-editor — client bundle (built by scripts/build.mjs; do not edit lib/client.js by hand) */\nwindow.__ModuleLoader__.load({\n  id: 'dsh-lark-doc-editor',\n  factory(require) {\n    var module = { exports: {} };\n    var exports = module.exports;\n`;
// DSH's ModuleLoader expects the factory to return the plugin object itself.
// esbuild's ESM->CJS interop produces { __esModule, default }, so unwrap it.
const footer = `\n    if (module.exports && module.exports.default && !module.exports.apply) module.exports = module.exports.default;\n    return module.exports;\n  },\n});\n`;

await writeFile(outfile, banner + code + footer, 'utf8');
console.log(`[build] ${path.relative(root, outfile)} written (${((banner.length + code.length + footer.length) / 1024).toFixed(1)} KiB)`);
