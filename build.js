#!/usr/bin/env node
// build.js — index.html + src/ -> dist/index.html (un solo archivo, todo inline)
// Uso: npm run build
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(root, 'dist');
fs.mkdirSync(out, { recursive: true });

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const js = await build({
  entryPoints: [path.join(root, 'src/main.js')],
  bundle: true,
  format: 'iife',
  minify: true,
  write: false,
  define: { __VERSION__: JSON.stringify(pkg.version) },
});
const css = fs.readFileSync(path.join(root, 'src/styles.css'), 'utf8');
let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

// </script> dentro del bundle cortaría el tag
const code = js.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
html = html
  .replace(/<link rel="stylesheet" href="src\/styles.css">/, () => `<style>\n${css}\n</style>`)
  .replace(/<script type="module" src="src\/main.js"><\/script>/, () => `<script>${code}</script>`);

if (html.includes('src/main.js') || html.includes('src/styles.css')) {
  throw new Error('build: no se pudieron inlinear los assets');
}

fs.writeFileSync(path.join(out, 'index.html'), html);
fs.copyFileSync(path.join(root, 'sw.js'), path.join(out, 'sw.js'));
console.log(`dist/index.html  ${(html.length / 1024).toFixed(1)} KB  v${pkg.version}`);
