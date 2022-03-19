import * as esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

await esbuild.build({
  entryPoints: [path.resolve(__dirname, '../src/client/main.tsx')],
  bundle: true,
  minify: true,
  format: 'esm',
  target: ['es2020'],
  outfile: path.resolve(__dirname, '../public/bundle.js'),
  define: {
    'process.env.NODE_ENV': '"production"',
  },
});

console.log('[SplitFair] Built public/bundle.js');
