import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const webPort = Number(process.env.DOFWD_COMPANY_WEB_PORT || '5190');
const webHost = process.env.DOFWD_COMPANY_WEB_HOST || '127.0.0.1';
const apiPort = Number(process.env.DOFWD_COMPANY_API_PORT || '3200');

export default defineConfig({
  plugins: [react()],
  server: {
    host: webHost,
    port: webPort,
    strictPort: true,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: false,
        ws: true,
      },
    },
  },
});
