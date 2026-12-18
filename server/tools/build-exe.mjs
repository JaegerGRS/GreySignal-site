// Builds the server engine dist\engine\Grey Signal Engine.exe (one file, runs without Node installed; the Grey Signal app starts it): bundle with esbuild, then inject into a copy of node.exe.
// Run from the project root with Build Apps.cmd, or: node server/tools/build-exe.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = path.resolve(here, '..');
const root = path.resolve(server, '..');
const work = path.join(server, 'build');
const outDir = path.join(root, 'dist', 'engine');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, 'Grey Signal Engine.exe');
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(work, { recursive: true });

await build({
  entryPoints: [path.join(server, 'src', 'index.js')], bundle: true, platform: 'node', format: 'cjs', target: 'node24',
  outfile: path.join(work, 'app.cjs'), logLevel: 'warning', legalComments: 'none',
  // node:sqlite is built in; "import.meta" only matters when running from source
  define: { 'import.meta.url': '"file:///"' },
});

fs.writeFileSync(path.join(work, 'sea-config.json'), JSON.stringify({
  main: path.join(work, 'app.cjs'), output: path.join(work, 'app.blob'), disableExperimentalSEAWarning: true, useCodeCache: false,
}));
execFileSync(process.execPath, ['--experimental-sea-config', path.join(work, 'sea-config.json')], { stdio: 'inherit' });

fs.copyFileSync(process.execPath, out);
// the fuse name differs between Node releases, so read it from this node.exe
const fuse = /NODE_SEA_FUSE_[0-9a-f]{32}/.exec(fs.readFileSync(process.execPath).toString('latin1'))[0];
const postject = path.join(server, 'node_modules', 'postject', 'dist', 'cli.js');
execFileSync(process.execPath, [postject, out, 'NODE_SEA_BLOB', path.join(work, 'app.blob'), '--sentinel-fuse', fuse], { stdio: 'inherit' });
fs.rmSync(work, { recursive: true, force: true });
console.log(`Built: ${out} (${(fs.statSync(out).size / 1048576).toFixed(0)} MB)`);
