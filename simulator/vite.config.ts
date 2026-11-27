import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// relative base so the built files work from any folder (and as a hosted page)
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: 'dist', assetsDir: 'assets' },
})
