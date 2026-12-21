import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { cspPlugin } from './csp.ts';

export default defineConfig({
  base: '/porch/',
  server: { port: 5291, strictPort: true },
  preview: { port: 5292, strictPort: true },
  plugins: [
    react(),
    cspPlugin(),
    VitePWA({
      strategies: 'injectManifest', srcDir: 'src', filename: 'sw.ts', injectRegister: false,
      manifest: {
        name: 'Porch', short_name: 'Porch', start_url: '/porch/', scope: '/porch/', display: 'standalone',
        background_color: '#000000', theme_color: '#000000',
        icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }],
      },
      injectManifest: { globPatterns: ['**/*.{js,css,html,png}'] },
    }),
  ],
});
