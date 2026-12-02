import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MAX_BUNDLE_BYTES = 512 * 1024;
const srcDir = path.join(__dirname, 'src');
const distDir = path.join(__dirname, 'dist');
const outPath = path.join(distDir, 'app.html');

export async function buildCockpitUi() {
  const jsResult = await esbuild.build({
    entryPoints: [path.join(srcDir, 'main.js')],
    bundle: true,
    minify: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    write: false,
    legalComments: 'none',
  });

  const bundledJs = jsResult.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

  const rawCss = fs.readFileSync(path.join(srcDir, 'styles.css'), 'utf8');
  const cssResult = await esbuild.transform(rawCss, {
    loader: 'css',
    minify: true,
  });
  const minifiedCss = cssResult.code.replace(/<\/style/gi, '<\\/style');

  const template = fs.readFileSync(path.join(srcDir, 'template.html'), 'utf8');
  const finalHtml = template
    .replace('/*__INLINE_CSS__*/', () => minifiedCss)
    .replace('/*__INLINE_JS__*/', () => bundledJs);

  const byteSize = Buffer.byteLength(finalHtml, 'utf8');
  if (byteSize > MAX_BUNDLE_BYTES) {
    throw new Error(
      `Размер собранного app.html (${byteSize} байт) превышает лимит ${MAX_BUNDLE_BYTES} байт (512 КБ)!`,
    );
  }

  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(outPath, finalHtml, 'utf8');

  return {
    outPath,
    byteSize,
    kbSize: Number((byteSize / 1024).toFixed(2)),
  };
}

const isDirect =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirect) {
  const info = await buildCockpitUi();
  console.log(`Собран однофайловый MCP App: ${info.outPath} (${info.byteSize} байт / ${info.kbSize} КБ)`);
}
