import { defineConfig } from 'vite';
import tailwind from '@tailwindcss/vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';

const backend = 'http://127.0.0.1:' + (process.env.PORT || 3000);
const pdfDirectories = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];

export default defineConfig({
  publicDir: false,
  plugins: [
    tailwind(),
    viteStaticCopy({ targets: pdfDirectories.map((directory) => ({
      src: 'node_modules/pdfjs-dist/' + directory,
      dest: 'pdf-resources',
      rename: { stripBase: 2 },
    })) }),
  ],
  server: { proxy: { '/api': backend } },
});
