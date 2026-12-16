import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const { BACKEND_URL = '' } = loadEnv(mode, process.cwd(), '');
  const backendUrl = BACKEND_URL.replace(/\/+$/, '');

  return {
    plugins: [react()],
    define: {
      __DEV_API_PROXY__: JSON.stringify(mode === 'development'),
      __BACKEND_URL__: JSON.stringify(backendUrl)
    },
    server: {
      proxy: {
        '/api': {
          target: backendUrl || 'http://localhost:3001',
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
