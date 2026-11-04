import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@rig/shared'] })],
    resolve: {
      alias: {
        '@rig/shared': resolve('../../packages/shared/src'),
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@rig/shared'] })],
    resolve: {
      alias: {
        '@rig/shared': resolve('../../packages/shared/src'),
      },
    },
  },
  renderer: {
    plugins: [react(), tailwindcss()],
    server: {
      host: '127.0.0.1',
    },
    resolve: {
      alias: {
        '@': resolve('src/renderer/src'),
        '@rig/shared': resolve('../../packages/shared/src'),
      },
    },
  },
})
