import { defineConfig } from 'vite';
import path from 'node:path';

// Separate renderer entry for the splash window (three.js is bundled locally).
// root is splash/, so point outDir back at the project's .vite/renderer folder.
export default defineConfig({
  root: path.resolve(__dirname, 'splash'),
  build: {
    outDir: path.resolve(__dirname, '.vite/renderer/splash_window'),
  },
});
