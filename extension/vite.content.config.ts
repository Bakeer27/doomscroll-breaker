import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    emptyOutDir: false,
    lib: {
      entry: 'src/content/index.ts',
      formats: ['iife'],
      name: 'DoomscrollBreakerContent',
      fileName: () => 'content.js',
    },
  },
});
