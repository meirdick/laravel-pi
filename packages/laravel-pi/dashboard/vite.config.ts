import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The laravel-pi crate embeds dist/ and serves it at /vendor/pi/.
// Output names are fixed: dist/app.js and dist/style.css.
//
// `npm run dev` serves index.html at /pi (any path falls back to it) and
// sends /api to the app on port 8000.
export default defineConfig(({ command }) => ({
    base: command === 'build' ? '/vendor/pi/' : '/',
    publicDir: false,
    plugins: [react(), tailwindcss()],
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        cssCodeSplit: false,
        assetsInlineLimit: 100_000,
        rolldownOptions: {
            input: 'src/main.tsx',
            output: {
                entryFileNames: 'app.js',
                assetFileNames: '[name][extname]',
                codeSplitting: false,
            },
        },
    },
    server: {
        open: '/pi',
        proxy: {
            '/api': 'http://localhost:8000',
            '/vendor': 'http://localhost:8000',
        },
    },
}));
