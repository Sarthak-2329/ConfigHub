import { defineConfig } from 'vite';
import { listenOptions } from './src/server/options';
export default defineConfig(() => {
  const { host, port } = listenOptions(process.env);
  return {
    root: 'web',
    build: { outDir: '../dist/web', emptyOutDir: true },
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': {
          changeOrigin: false,
          target: `http://${host === '::1' ? '[::1]' : host}:${port}`,
        },
      },
    },
  };
});
