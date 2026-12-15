import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const cfProxyConfig = (cfApiToken: string) => ({
  '/cf-ai': {
    target: 'https://api.cloudflare.com',
    changeOrigin: true,
    secure: true,
    rewrite: (path: string) => path.replace(/^\/cf-ai/, ''),
    configure: (proxy: {
      on: (
        event: 'proxyReq',
        handler: (proxyReq: {
          setHeader: (name: string, value: string) => void;
        }) => void
      ) => void;
    }) => {
      proxy.on('proxyReq', (proxyReq) => {
        if (cfApiToken) {
          proxyReq.setHeader('Authorization', `Bearer ${cfApiToken}`);
        }
      });
    },
  },
});

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const cfApiToken = (env.VITE_CF_API_TOKEN || '').trim();
  const proxy = cfProxyConfig(cfApiToken);

  return {
    plugins: [react()],
    server: {
      proxy,
    },
    preview: {
      proxy,
    },
  };
});