// Builds the release extension zip payload into ../dist/extension: copies the
// unpacked extension without tests/build files and minifies every JavaScript file
// in place. Source files stay readable in the repository.
import { chmod, readdir, readFile, writeFile, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const outRoot = path.resolve(here, '..', 'dist', 'extension');
const EXCLUDED = new Set([
  'test', 'node_modules', 'package.json', 'package-lock.json',
  'build-release.mjs', 'minify-file.mjs', 'obfuscate-android-asset.mjs',
]);
const MINIFY_OPTIONS = {
  minify: true,
  legalComments: 'none',
  sourcemap: false,
  drop: ['debugger'],
  target: ['chrome110', 'firefox121'],
  charset: 'utf8',
};

async function copyTree(srcDir, dstDir, rel = '') {
  const entries = await readdir(srcDir, { withFileTypes: true });
  await mkdir(dstDir, { recursive: true });
  for (const entry of entries) {
    if (rel === '' && EXCLUDED.has(entry.name)) continue;
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc')) continue;
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      await copyTree(src, dst, rel ? path.join(rel, entry.name) : entry.name);
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.js')) {
        const source = await readFile(src, 'utf8');
        const result = await transform(source, MINIFY_OPTIONS);
        await writeFile(dst, result.code, 'utf8');
      } else {
        const data = await readFile(src);
        const info = await stat(src);
        const mode = info.mode & 0o777;
        await writeFile(dst, data, { mode });
        await chmod(dst, mode);
      }
    }
  }
}

await rm(outRoot, { recursive: true, force: true });
await mkdir(path.dirname(outRoot), { recursive: true });
await copyTree(here, outRoot);
const files = [];
async function count(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await count(full);
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
  }
}
await count(outRoot);
const forbidden = [];
async function scan(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await scan(full);
    else if (entry.isFile()) {
      if (/\.(map|ts|tsx)$/.test(entry.name)) forbidden.push(full);
      if (entry.name.endsWith('.js')) {
        const text = await readFile(full, 'utf8');
        if (text.includes('sourceMappingURL')) forbidden.push(full + ' (sourceMappingURL)');
      }
    }
  }
}
await scan(outRoot);
if (forbidden.length > 0) {
  throw new Error(`Release artifact contains source files/maps:\n${forbidden.join('\n')}`);
}
console.log(`Built minified extension into ${outRoot} (${files.length} JS files)`);
