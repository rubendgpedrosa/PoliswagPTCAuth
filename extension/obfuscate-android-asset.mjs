// Final obfuscation pass for Android-only injected JS assets. Extension release
// builds stay minification-only (store policy); Android assets can take matching,
// conservative obfuscation with stable unique identifier prefixes to avoid
// collisions when PageScriptBuilder concatenates the files in one closure.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { transform } from 'esbuild';
import JavaScriptObfuscator from 'javascript-obfuscator';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error('usage: node obfuscate-android-asset.mjs <input.js> <output.js>');
  process.exit(2);
}

const source = await readFile(input, 'utf8');
const minified = await transform(source, {
  minify: true,
  legalComments: 'none',
  sourcemap: false,
  drop: ['debugger'],
  target: ['chrome110'],
  charset: 'utf8',
});

let hash = 0;
for (const ch of path.basename(input)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
const prefix = `_pw${hash.toString(16).slice(0, 6)}_`;

const obfuscated = JavaScriptObfuscator.obfuscate(minified.code, {
  compact: true,
  target: 'browser',
  identifierNamesGenerator: 'hexadecimal',
  identifiersPrefix: prefix,
  renameGlobals: false,
  renameProperties: false,
  stringArray: true,
  stringArrayThreshold: 0.65,
  stringArrayEncoding: ['base64'],
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersType: 'variable',
  stringArrayWrappersCount: 1,
  stringArrayWrappersChainedCalls: false,
  splitStrings: false,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.25,
  deadCodeInjection: false,
  selfDefending: false,
  debugProtection: false,
  disableConsoleOutput: false,
  simplify: true,
  sourceMap: false,
  unicodeEscapeSequence: false,
}).getObfuscatedCode();

await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, obfuscated, 'utf8');
