// Temporary visual-rehearsal config: same app, proxied to the throwaway rehearsal backend
// on 127.0.0.1:8010 (never the habitual stack on :8000). Preview bound to localhost only.
import { defineConfig, mergeConfig } from 'vite';
import baseConfig from './vite.config';

const rehearsalApiPort = process.env.NEXUS_REHEARSAL_API_PORT ?? '8010';

export default mergeConfig(
    baseConfig,
    defineConfig({
        define: {
            'import.meta.env.VITE_REHEARSAL_LOGIN': JSON.stringify('true'),
        },
        server: {
            host: '127.0.0.1',
            port: 5175,
            strictPort: true,
            proxy: {
                '/api': { target: `http://127.0.0.1:${rehearsalApiPort}`, changeOrigin: true },
            },
        },
    })
);
