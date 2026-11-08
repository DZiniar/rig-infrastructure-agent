import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  // The user portal lives at the root of its own host. In Docker it is served
  // by a dedicated nginx container, which also proxies `/api` to the API
  // service, so session cookies stay same-origin.
  base: process.env.VITE_BASE ?? '/',
  plugins: [react()],
  server: {
    port: 5175,
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
  },
})
