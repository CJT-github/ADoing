import { defineConfig } from 'vite'
export default defineConfig({
  build: {
    rollupOptions: {
      onwarn(w, defaultHandler) {
        if (w.code === 'MODULE_LEVEL_DIRECTIVE' && w.message.includes('use client')) return
        defaultHandler(w)
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/antd/')) return 'ui'
          if (id.includes('node_modules/')) return 'runtime'
        },
      },
    },
  },
})
