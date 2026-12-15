import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
export default defineConfig({
  root: 'src/web/client',
  plugins: [tailwindcss()],
  build: { outDir: '../../../dist/web/client', emptyOutDir: true },
});
