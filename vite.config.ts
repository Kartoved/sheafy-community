import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig(({ command, mode }) => {
  // Branch previews stay recognisable without changing the production build.
  const isTest = command === 'serve' || mode === 'staging'
    || process.env.VERCEL_ENV === 'preview'
    || process.env.VERCEL_GIT_COMMIT_REF === 'dev';
  const buildId = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || 'local';
  return {
  define: {
    'import.meta.env.VITE_SHEAFY_TEST': JSON.stringify(isTest ? '1' : '0'),
    'import.meta.env.VITE_SHEAFY_BUILD_ID': JSON.stringify(buildId),
  },
  plugins: [
    react(),
    {
      name: 'sheafy-test-html',
      transformIndexHtml(html) {
        if (!isTest) return html;
        return html.replace('<title>Sheafy</title>', '<title>Sheafy Test</title>')
          .replace('name="apple-mobile-web-app-title" content="Sheafy"', 'name="apple-mobile-web-app-title" content="Sheafy Test"')
          .replace('</head>', '<meta name="robots" content="noindex, nofollow">\n</head>');
      },
    },
    VitePWA({
      // 'prompt' (вместо 'autoUpdate') — новый SW ждёт, пока юзер сам не
      // перезагрузит страницу. Иначе на iOS Safari страница может неожиданно
      // перезагрузиться, когда iOS пересоберёт SW после возврата из бэкграунда.
      registerType: 'prompt',
      includeAssets: ['icons/*.svg'],
      manifest: {
        name: isTest ? 'Sheafy Test' : 'Sheafy',
        short_name: isTest ? 'Sheafy Test' : 'Sheafy',
        description: 'Local-first заметки в формате ленты',
        theme_color: '#161c28',
        background_color: '#161c28',
        display: 'standalone',
        orientation: 'portrait-primary',
        scope: '/',
        start_url: '/',
        icons: [
          { src: '/icons/icon-192.svg', sizes: '192x192', type: 'image/svg+xml' },
          { src: '/icons/icon-512.svg', sizes: '512x512', type: 'image/svg+xml' },
          { src: '/icons/icon-512.svg', sizes: '512x512', type: 'image/svg+xml', purpose: 'maskable' },
        ],
      },
      workbox: {
        // OPFS / SharedArrayBuffer требуют особых заголовков —
        // service worker не должен перехватывать навигацию
        navigateFallback: null,
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        // .wasm здесь обязателен. Движок SQLite (~1.7 МБ) — не «ещё один
        // ассет», а условие запуска: без него AppDBProvider падает ещё до
        // первого экрана. Пока он был в globIgnores, каждый холодный старт
        // зависел от сети — отсюда «иногда ошибка БД, лечится обновлением», и
        // офлайн приложение не открывалось вовсе, хотя все данные локальные.
        globPatterns: ['**/*.{js,css,html,ico,svg,woff2,wasm}'],
        // The experimental graph must not add a background download at startup.
        // Cache it only after the user actually opens it (then it works offline).
        globIgnores: ['**/NoteGraph-*'],
        runtimeCaching: [{
          urlPattern: /\/assets\/NoteGraph-[^/]+\.(?:js|css)$/,
          handler: 'CacheFirst',
          options: { cacheName: 'sheafy-note-graph', expiration: { maxEntries: 8 } },
        }],
        // Шрифты теперь self-hosted (public/fonts/*.woff2) и прекэшатся через
        // globPatterns выше — внешний runtimeCaching для Google больше не нужен.
      },
    }),
  ],
  optimizeDeps: {
    exclude: ['@vlcn.io/crsqlite-wasm']
  },
  build: {
    rollupOptions: {
      output: {
        chunkFileNames: chunk => chunk.facadeModuleId?.replaceAll('\\', '/').includes('/src/graph/') ? 'assets/NoteGraph-[name]-[hash].js' : 'assets/[name]-[hash].js',
        assetFileNames: asset => /(?:graph|NoteGraph)\.css$/i.test(asset.name || '') ? 'assets/NoteGraph-[name]-[hash][extname]' : 'assets/[name]-[hash][extname]',
        // Split heavy third-party deps into their own chunks so the main
        // app bundle stays small and the browser can cache vendors across
        // app deploys.
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('@tiptap') || id.includes('prosemirror')) return 'tiptap';
          if (id.includes('@xenova') || id.includes('onnxruntime')) return 'whisper';
          if (id.includes('react-dom')) return 'react-dom';
          if (/[\\/]node_modules[\\/]react[\\/]/.test(id)) return 'react';
          if (id.includes('lucide-react')) return 'lucide';
          if (id.includes('@noble')) return 'crypto-noble';
          if (id.includes('qrcode')) return 'qrcode';
        },
      },
    },
  },
  worker: {
    format: 'es',
    rollupOptions: { output: { entryFileNames: chunk => chunk.facadeModuleId?.replaceAll('\\', '/').includes('/src/graph/') ? 'assets/NoteGraph-layout-[hash].js' : 'assets/[name]-[hash].js' } },
  },
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    }
  },
  preview: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    }
  }
  };
})
