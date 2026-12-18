import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'url'
import { dirname, resolve, join } from 'path'
import fs from 'fs'
import crypto from 'crypto'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

function tixarOfflinePrecachePlugin() {
  return {
    name: 'tixar-offline-precache',
    apply: 'build',
    writeBundle(outputOptions) {
      const outDir = outputOptions.dir || resolve(__dirname, 'dist');
      const swPath = join(outDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const assetsDir = join(outDir, 'assets');
      const precacheList = [
        '/',
        '/index.html',
        '/manifest.json',
        '/tixar-logo.webp',
        '/tixar-logo.png',
      ];

      if (fs.existsSync(assetsDir)) {
        const files = fs.readdirSync(assetsDir).sort();
        for (const file of files) {
          if (file.endsWith('.js') || file.endsWith('.css')) {
            precacheList.push(`/assets/${file}`);
          }
        }
      }

      const uniqueAssets = [...new Set(precacheList)];
      const manifestHash = crypto
        .createHash('sha256')
        .update(uniqueAssets.join('|'))
        .digest('hex')
        .slice(0, 10);

      let swSource = fs.readFileSync(swPath, 'utf-8');
      swSource = swSource
        .replace('__TIXAR_CACHE_NAME__', `Tixar-${manifestHash}`)
        .replace('/* __PRECACHE_MANIFEST__ */ []', JSON.stringify(uniqueAssets, null, 2));

      fs.writeFileSync(swPath, swSource, 'utf-8');
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, '')

  const supabaseUrl = process.env.SUPABASE_URL || env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || env.VITE_SUPABASE_URL || ''
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || ''
  const apiUrl = process.env.API_URL || env.API_URL || process.env.VITE_API_URL || env.VITE_API_URL || ''

  return {
    envPrefix: ['VITE_', 'SUPABASE_', 'API_'],
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(supabaseUrl),
      'import.meta.env.SUPABASE_URL': JSON.stringify(supabaseUrl),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify(supabaseAnonKey),
      'import.meta.env.SUPABASE_ANON_KEY': JSON.stringify(supabaseAnonKey),
      'import.meta.env.VITE_API_URL': JSON.stringify(apiUrl),
      'import.meta.env.API_URL': JSON.stringify(apiUrl),
    },
    plugins: [react(), tixarOfflinePrecachePlugin()],

  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
      'react': resolve(__dirname, 'node_modules/react'),
      'react-dom': resolve(__dirname, 'node_modules/react-dom'),
    },
    dedupe: ['react', 'react-dom'],
  },

  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'dexie',
      'react-hot-toast',
      'react-router-dom',
    ],
  },

  build: {
    // Target modern browsers — smaller, faster output
    target: 'es2020',

    // Don't compute compressed size during build (faster builds, numbers still shown)
    reportCompressedSize: true,

    // Warn on chunks > 500 kB (down from 600)
    chunkSizeWarningLimit: 500,

    rollupOptions: {
      output: {
        manualChunks(id) {
          // ─── Supabase ──────────────────────────────────────────────────────
          if (id.includes('@supabase')) return 'vendor-supabase';

          // ─── Dexie (IndexedDB ORM) ────────────────────────────────────────
          if (id.includes('dexie')) return 'vendor-dexie';

          // ─── React ecosystem ──────────────────────────────────────────────
          if (id.includes('node_modules/react-router') || id.includes('node_modules/react-hot-toast')) {
            return 'vendor-router';
          }
          if (id.includes('node_modules/react') || id.includes('node_modules/react-dom')) {
            return 'vendor-react';
          }

          // ─── Markdown rendering (only needed in NotesPhase) ───────────────
          if (
            id.includes('react-markdown') ||
            id.includes('remark') ||
            id.includes('rehype')
          ) {
            return 'vendor-markdown';
          }

          // ─── Heavy AI/grading utils — only needed inside LearnFlow ─────────
          // These are only imported inside lazy-loaded components so they
          // naturally land in those chunks, but grouping them avoids
          // them polluting the main bundle if anything imports them eagerly.
          if (
            id.includes('answerAnalyzer') ||
            id.includes('answerParser') ||
            id.includes('mathVerifier') ||
            id.includes('mcqVerifier') ||
            id.includes('misconceptionDiagnoser') ||
            id.includes('grader') ||
            id.includes('diagnosticSelector')
          ) {
            return 'vendor-grading';
          }

          // ─── Split large content data by subject (each > 100 kB) ──────────
          if (id.includes('/src/data/biology')) return 'content-biology';
          if (id.includes('/src/data/math')) return 'content-math';
          if (id.includes('/src/data/computer')) return 'content-computer';
          if (id.includes('/src/data/physics')) return 'content-physics';
          if (id.includes('/src/data/chemistry')) return 'content-chemistry';
          if (id.includes('/src/data/english')) return 'content-english';

          // ─── Large utility modules ────────────────────────────────────────
          if (
            id.includes('questionMutator') ||
            id.includes('LocalSearchEngine') ||
            id.includes('spacedRepetition') ||
            id.includes('conceptGraphMapper') ||
            id.includes('weaknessMap') ||
            id.includes('nextActionEngine') ||
            id.includes('studentMemoryModel') ||
            id.includes('learningPolicyEngine')
          ) {
            return 'vendor-learning-engine';
          }
        },
      },
    },
  },

  server: {
    port: 5173,
  },
  test: {
    testTimeout: 20000,
    include: ['src/tests/**/*.test.js'],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      'src/tests/attemptRepository.test.js',
      'src/tests/circuitBreaker.test.js',
      'src/tests/domainContracts.test.js',
      'src/tests/domainDiagnosticEngine.test.js',
      'src/tests/submissionUseCase.test.js',
      'src/tests/universalLearningDiagnosis.test.js',
    ],
  },
  };
})