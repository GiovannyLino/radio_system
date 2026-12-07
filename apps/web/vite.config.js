import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon.png', 'robots.txt'],
      manifest: {
        name: 'Radar de Sorteios',
        short_name: 'Radar',
        description: 'Avisa quando as rádios de São Paulo anunciam sorteios.',
        lang: 'pt-BR',
        theme_color: '#0b1020',
        background_color: '#0b1020',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      },
      workbox: {
        navigateFallback: '/index.html',
        globIgnores: ['**/hls-*.js'], // player HLS só carrega se alguém tocar um stream HLS
        importScripts: ['/push-sw.js'], // avisos (push) e clique na notificação
        // nada do Supabase nem dos streams vai para o cache
        runtimeCaching: [],
      },
    }),
  ],
});
