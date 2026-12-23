import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Ports come from .env (written by `npm run setup`); only VITE_* values reach the browser.
const env = loadEnv('', process.cwd(), ['BACKEND_PORT', 'FRONTEND_PORT']);

export default defineConfig({
    plugins: [react(), tailwindcss()],
    server: {
        port: Number(env.FRONTEND_PORT || 5173),
        strictPort: true,
        open: false,
        proxy: {
            '/api': {
                target: `http://127.0.0.1:${env.BACKEND_PORT || 8000}`,
                changeOrigin: true,
            },
        },
    },
    resolve: {
        alias: {
            '@': '/src',
        },
    },
    build: {
        rollupOptions: {
            output: {
                manualChunks: {
                    'vendor-react': ['react', 'react-dom', 'react-router-dom'],
                    'vendor-flow': ['@xyflow/react', 'dagre'],
                    'vendor-markdown': ['react-markdown', 'remark-gfm', 'rehype-sanitize', 'rehype-raw'],
                    'vendor-charts': ['recharts'],
                },
            },
        },
    },
    test: {
        environment: 'jsdom',
        globals: false,
        clearMocks: true,
        maxWorkers: 2,
    },
});
