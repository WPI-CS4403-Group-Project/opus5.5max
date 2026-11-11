// Bundles the web app with esbuild into dist/client.
//
//   node scripts/build-client.mjs           production build: minified, content-hashed, pre-compressed
//   node scripts/build-client.mjs --watch   development build that rebuilds whenever a file changes

import * as esbuild from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'dist/client');
const publicDir = path.join(root, 'src/client/public');
const htmlTemplate = path.join(root, 'src/client/index.html');
const watch = process.argv.includes('--watch');
const production = !watch;

/** @type {esbuild.BuildOptions} */
const options = {
  absWorkingDir: root,
  entryPoints: { app: 'src/client/main.jsx' },
  bundle: true,
  outdir: 'dist/client/assets',
  publicPath: '/assets',
  entryNames: production ? '[name]-[hash]' : '[name]',
  assetNames: '[name]-[hash]',
  format: 'esm',
  platform: 'browser',
  target: ['es2022', 'chrome111', 'edge111', 'firefox115', 'safari16.4'],
  jsx: 'automatic',
  loader: { '.woff': 'file', '.woff2': 'file', '.svg': 'file', '.png': 'file' },
  define: { 'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development') },
  minify: production,
  sourcemap: production ? false : 'linked',
  legalComments: 'eof',
  metafile: true,
  logLevel: 'info',
};

/** Writes index.html with links to the (hashed) bundle files. */
async function writeHtml(metafile) {
  const outputs = Object.entries(metafile.outputs);
  const [jsPath, jsInfo] = outputs.find(([, info]) => info.entryPoint === 'src/client/main.jsx') ?? [];
  if (!jsPath) throw new Error('Could not find the app bundle in the build output.');
  const toUrl = (file) => `/${path.relative('dist/client', file).split(path.sep).join('/')}`;
  const font = outputs.map(([file]) => file).find((file) => /poppins-bold-[^/]+\.woff2?$/.test(file));
  const tags = [
    font ? `<link rel="preload" href="${toUrl(font)}" as="font" type="font/woff" crossorigin />` : '',
    jsInfo.cssBundle ? `<link rel="stylesheet" href="${toUrl(jsInfo.cssBundle)}" />` : '',
    `<script type="module" src="${toUrl(jsPath)}"></script>`,
  ].filter(Boolean);
  const template = await fs.readFile(htmlTemplate, 'utf8');
  await fs.writeFile(path.join(outDir, 'index.html'), template.replace('<!-- app:head -->', tags.join('\n    ')));
}

async function copyPublic() {
  await fs.mkdir(outDir, { recursive: true });
  await fs.cp(publicDir, outDir, { recursive: true });
}

/** Pre-compresses text assets so the server can send them without compressing on every request. */
async function precompress() {
  const brotli = promisify(zlib.brotliCompress);
  const gzip = promisify(zlib.gzip);
  const files = await fs.readdir(outDir, { recursive: true });
  await Promise.all(
    files
      .filter((file) => /\.(js|css|html|svg|webmanifest|txt|json)$/.test(file))
      .map(async (file) => {
        const full = path.join(outDir, file);
        const data = await fs.readFile(full);
        if (data.length < 1024) return;
        await fs.writeFile(`${full}.br`, await brotli(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }));
        await fs.writeFile(`${full}.gz`, await gzip(data, { level: 9 }));
      }),
  );
}

if (watch) {
  await copyPublic();
  const context = await esbuild.context({
    ...options,
    plugins: [
      {
        name: 'write-html',
        setup(build) {
          build.onEnd(async (result) => {
            if (result.metafile) await writeHtml(result.metafile);
          });
        },
      },
    ],
  });
  await context.watch();
  console.log('Watching the web app for changes. Refresh the browser after edits.');
} else {
  await fs.rm(outDir, { recursive: true, force: true });
  const result = await esbuild.build(options);
  await copyPublic();
  await writeHtml(result.metafile);
  await precompress();
  console.log('Web app built into dist/client');
}
