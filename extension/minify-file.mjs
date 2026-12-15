// Minifies one UTF-8 JavaScript file with esbuild. Used by the release packaging
// and by the Android release asset task. Falls back to a plain copy if esbuild is
// not installed so debug/source builds never require Node packages.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error('usage: node minify-file.mjs <input.js> <output.js>');
    process.exit(2);
  }
  await mkdir(path.dirname(output), { recursive: true });
  const source = await readFile(input, 'utf8');
  let result;
  try {
    const { transform } = await import(path.join(here, 'node_modules/esbuild/lib/main.js'));
    result = await transform(source, {
      minify: true,
      legalComments: 'none',
      sourcemap: false,
      drop: ['debugger'],
      target: ['chrome110', 'firefox121'],
      charset: 'utf8',
    });
  } catch {
    result = { code: source };
  }
  await writeFile(output, result.code, 'utf8');
}

await main();
