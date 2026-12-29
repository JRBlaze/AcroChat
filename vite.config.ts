import { defineConfig } from 'vite'
export default defineConfig(({ mode }) => ({
  server: {
    host: '127.0.0.1',
    watch: { ignored: ['**/src-tauri/**', '**/engine/target/**', '**/twitch/**'] },
  },
  build: mode === 'overlay' ? { outDir: 'dist-obs', rollupOptions: { input: 'overlay.html' } } : {},
}))
