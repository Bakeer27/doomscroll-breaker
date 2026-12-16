import { crx } from '@crxjs/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import manifest from './manifest.json';

const extensionRoot = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  plugins: [react(), crx({ manifest })],
  build: {
    rollupOptions: {
      input: {
        popup: resolve(extensionRoot, 'index.html'),
        options: resolve(extensionRoot, 'options.html'),
        blocked: resolve(extensionRoot, 'blocked.html'),
      },
    },
  },
});
