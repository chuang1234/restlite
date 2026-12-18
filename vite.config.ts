import { defineConfig } from 'vite'

// Tauri 要求固定端口、关闭清屏，保证 dev server 可被 WebView 加载
export default defineConfig({
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
})
