import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    proxy: {
      '/api/kvv': {
        target: 'https://www.kvv.de',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/kvv/, ''),
      },
    },
  },
});
