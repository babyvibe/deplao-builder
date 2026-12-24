import { defineConfig, normalizePath, type UserConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

const pkg = require('./package.json');
const isProd = process.env.NODE_ENV === 'production' || process.env.BUILD_TARGET === 'production';

/**
 * Big folders the interface is not built from: compiled code, docs, tests, the Go bridges and their build caches, old worktrees.
 * The dev server keeps a system handle open for every file it watches, in memory Windows cannot page out: 64,000 files with
 * these folders, 2,700 without.
 */
const NOT_WATCHED = [
  'tmp', 'docs', '.claude', 'dist-electron', 'dist-electron-build', 'src/__tests__', 'src/bridge-*', 'src/.tmp-*',
].map((dir) => `${normalizePath(__dirname)}/${dir}/**`);

// No obfuscation of the renderer bundle (big desktop apps ship minified code only). A string-array obfuscator with RC4 +
// split strings made render-like code 25-38x slower in a micro-benchmark, and its old `include` pattern (output file names)
// never matched the module ids the plugin filters on, so shipped builds were never obfuscated anyway. Terser mangling below
// is the only protection.
const config: UserConfig = {
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    // Polyfill process.env cho renderer (browser không có process)
    'process.env.NODE_ENV':    JSON.stringify(isProd ? 'production' : 'development'),
    'process.env.BUILD_TARGET': JSON.stringify(process.env.BUILD_TARGET ?? (isProd ? 'production' : 'development')),
  },
  plugins: [
    react(),
  ],
  root: '.',
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    minify: isProd ? ('terser' as const) : ('esbuild' as const),
    sourcemap: false,
    terserOptions: isProd ? {
      compress: {
        drop_console: true,
        drop_debugger: true,
        pure_funcs: [
          'console.log', 'console.warn', 'console.info',
          'console.debug', 'console.trace', 'console.dir',
        ],
        passes: 2,
        dead_code: true,
      },
      mangle: {
        toplevel: true,
      },
      format: {
        comments: false,
      },
    } : undefined,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        // Zalo call window (electron/app/calls/callWindow.ts)
        call: resolve(__dirname, 'call.html'),
      },
      output: {
        // Tách vendor chunk để obfuscator không xử lý node_modules
        manualChunks(id: string) {
          if (id.includes('node_modules')) return 'vendor';
        },
        chunkFileNames: 'assets/[name]-[hash].js',
        // The main window keeps its index-[hash].js name; other pages are named after their input (call-[hash].js)
        entryFileNames: (chunk) => (chunk.name === 'main' ? 'assets/index-[hash].js' : 'assets/[name]-[hash].js'),
      },
    },
  },
  server: {
    port: 27799,
    strictPort: true,
    watch: { ignored: NOT_WATCHED },
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src/ui'),
    },
  },
  optimizeDeps: {
    exclude: ['electron', 'sql.js'],
  },
};

export default defineConfig(config);
