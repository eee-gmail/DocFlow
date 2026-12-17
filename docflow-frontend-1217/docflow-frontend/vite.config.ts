import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  // The worker imports this dependency only after the first upload.
  optimizeDeps: { include: ['hash-wasm'] },
  server: {
    port: 4173,
    proxy: {
      '/api': {
        target: loadEnv(mode, '.', 'DOCFLOW_').DOCFLOW_API_TARGET || 'http://127.0.0.1:8080',
        changeOrigin: false,
      },
    },
  },
  worker: { format: 'es' },
}))
