import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const { BACKEND_URL = '', PORT = '' } = loadEnv(mode, process.cwd(), '');
  const backendUrl = BACKEND_URL.replace(/\/+$/, '');
  const localApiUrl = `http://localhost:${Number(PORT) || 3001}`;

  return {
    plugins: [react()],
    define: {
      __DEV_API_PROXY__: JSON.stringify(mode === 'development'),
      __BACKEND_URL__: JSON.stringify(backendUrl)
    },
    server: {
      proxy: {
        '/api': {
          target: backendUrl || localApiUrl,
          changeOrigin: true
        }
      }
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            'react-vendor': ['react', 'react-dom']
          }
        }
      }
    }
  };
});
