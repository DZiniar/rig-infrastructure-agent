import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  // Defaults to `/admin` because the API serves the build there. The Docker
  // admin service is standalone, so its image builds with `VITE_BASE=/`.
  base: process.env.VITE_BASE ?? '/admin/',
  plugins: [react()],
  server: {
    port: 5174,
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
