import fs from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const isStatic = process.env.VITE_STATIC === 'true'
// Project Pages live at https://<user>.github.io/<repo>/ — set VITE_BASE to
// '/<repo>/' when building for GitHub Pages. Local dev stays at '/'.
const base = process.env.VITE_BASE || '/'

// GitHub Pages serves 404.html for unknown paths. Copying the SPA entry there
// makes deep links like /watch/ABC123 load the app (wouter then routes them).
function staticFallback() {
  return {
    name: 'swimplan-static-fallback',
    apply: 'build',
    closeBundle() {
      if (!isStatic) return
      const dist = path.resolve('dist')
      const index = path.join(dist, 'index.html')
      if (!fs.existsSync(index)) return
      fs.copyFileSync(index, path.join(dist, '404.html'))
      fs.writeFileSync(path.join(dist, '.nojekyll'), '')
    },
  }
}

export default defineConfig({
  base,
  plugins: [react(), staticFallback()],
  define: {
    'import.meta.env.VITE_STATIC': JSON.stringify(isStatic ? 'true' : 'false'),
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': 'http://localhost:5000'
    }
  },
  build: { outDir: 'dist' }
})
