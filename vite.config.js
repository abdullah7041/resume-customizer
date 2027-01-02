import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { visualizer } from "rollup-plugin-visualizer";

import { handler as servePricing } from './netlify/functions/public-pricing.ts';

function pricingRoutes(server) {
  server.middlewares.use(async (req, res, next) => {
    const path = req.url.split('?')[0];
    if (/^\/pricing\/?$/.test(path)) {
      res.writeHead(301, { Location: '/ar/pricing' });
      return res.end();
    }
    if (!/^\/(ar|en)\/pricing\/?$/.test(path)) return next();
    const result = await servePricing({ path, httpMethod: req.method });
    res.writeHead(result.statusCode, result.headers);
    res.end(result.body);
  });
}

export default defineConfig({
  // Persistent cache for faster subsequent starts
  cacheDir: 'node_modules/.vite',

  plugins: [
    { name: 'pricing', configureServer: pricingRoutes, configurePreviewServer: pricingRoutes },
    react(),
    tailwindcss(),
    // Bundle analyzer - run with `npm run build:analyze`
    process.env.ANALYZE && visualizer({
      open: !process.env.ANALYZE_JSON,
      gzipSize: true,
      brotliSize: true,
      // ANALYZE_JSON=true emits machine-readable stats.json (no browser) for scripted analysis.
      template: process.env.ANALYZE_JSON ? "raw-data" : "treemap",
      filename: process.env.ANALYZE_JSON ? "stats.json" : "stats.html",
    }),
  ].filter(Boolean),

  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },

  // Let Vite shift to the next available port (e.g. 5174) if 5173 is in use so multiple instances can run
  server: {
    port: 5173,
    strictPort: false,
    // Pre-transform the app entry + heavy first-paint modules on server start
    // so the initial page load doesn't pay a request waterfall (Vite 8).
    warmup: {
      clientFiles: ["./src/main.tsx", "./src/App.tsx"],
    },
    // Dev only. `netlify dev` bundles every function at once and OOMs esbuild on
    // low-RAM machines, so `npx tsx scripts/functions-server.ts` runs the real
    // handlers behind a tiny HTTP shim and this forwards to it. Without the shim
    // running, function calls simply fail as they already would under plain vite.
    proxy: {
      "/.netlify/functions": {
        target: `http://localhost:${process.env.FUNCTIONS_PORT ?? 9999}`,
        changeOrigin: true,
      },
    },
  },

  build: {
    target: "es2020",
    minify: true, // Vite 8 (Rolldown) default minifier
    sourcemap: false, // disable for production (faster builds)
    cssCodeSplit: true,

    // Vite 8 uses Rolldown internally — rollupOptions is aliased to rolldownOptions
    rollupOptions: {
      external: ["path2d"],
      output: {
        // NOTE: manualChunks function form is deprecated in Vite 8 (Rolldown)
        // but still works via compatibility layer. Migrate to codeSplitting when ready.
        manualChunks(id) {
          // Keep shared Vite and Oxc helpers out of lazy PDF export code.
          if (id.includes("vite/preload-helper") || id.includes("@oxc-project+runtime")) {
            return "vendor-helpers";
          }
          if (id.includes("node_modules")) {
            // ===== REACT-I18NEXT - MUST be with React =====
            // IMPORTANT: react-i18next uses React.createContext internally
            // If loaded before React, createContext will be undefined
            if (id.includes("react-i18next")) {
              return "vendor-core";
            }

            // ===== CORE DEPENDENCIES (always loaded) =====
            if (
              id.includes("/react-dom/") ||
              id.includes("/react/") ||
              id.includes("/zustand/") ||
              id.includes("/zod/") ||
              id.includes("i18next")
            ) {
              return "vendor-core";
            }

            // ===== CLASS UTILITIES (eager, used by cn() everywhere) =====
            // tailwind-merge alone is ~53KB. Used eagerly by cn(), so it can't be
            // lazy — but splitting it out of the entry keeps index-*.js lean.
            if (
              id.includes("tailwind-merge") ||
              id.includes("/clsx/") ||
              id.includes("class-variance-authority")
            ) {
              return "vendor-utils";
            }

            // ===== FRAMER MOTION =====
            // The lightweight `m` primitive + LazyMotion/MotionConfig core are eager
            // (used at first paint by Glass* components); the heavy DOM feature bundle
            // (domMax: gestures, layout projection, drag) is loaded lazily by <LazyMotion>
            // via src/lib/motion-features.ts. We intentionally do NOT force framer into a
            // single manual chunk here — a manual assignment would re-merge the async
            // feature graph back into an eager chunk and defeat the deferral. Letting
            // Rolldown split automatically keeps the feature-only modules in their own
            // async chunk while the core lands in a shared vendor chunk.
            // (see CLAUDE.md · Critical Gotchas · Vite chunking)

            // ===== DOCX EXPORT GRAPH (lazy: DOCX export + cover letter only) =====
            // docx + jszip + hash.js + readable-stream polyfills (~400KB). Previously
            // emitted as an anonymous `dist-*.js` chunk. Name it so it's identifiable.
            if (
              id.includes("/docx/") ||
              id.includes("/jszip/") ||
              id.includes("/hash.js/") ||
              id.includes("/readable-stream/") ||
              id.includes("/xml-js/") ||
              id.includes("/xml/") ||
              id.includes("/string_decoder/")
            ) {
              return "vendor-docx";
            }

            // ===== PDF PARSING (dynamically imported) =====
            // Used in src/lib/utils/resumeText.ts for client-side PDF text extraction
            if (id.includes("pdfjs-dist")) {
              return "vendor-pdfjs";
            }

            // ===== UI UTILITIES (lazy loaded) =====
            if (
              id.includes("lucide-react") ||
              id.includes("file-saver")
            ) {
              return "vendor-ui";
            }

            // ===== SUPABASE (lazy loaded for auth) =====
            if (id.includes("@supabase")) {
              return "vendor-supabase";
            }

            // ===== SENTRY (lazy loaded for monitoring) =====
            // IMPORTANT: Keep all @sentry packages together (circular dependencies)
            if (id.includes("@sentry")) {
              return "vendor-sentry";
            }

            // ===== JSPDF (lazy loaded for PDF export in bulk analysis) =====
            if (id.includes("jspdf")) {
              return "vendor-jspdf";
            }

            // Let Rolldown handle the rest (dynamic imports)
            return undefined;
          }
        },
      },
    },

    // Increase warning threshold but still warn
    chunkSizeWarningLimit: 600,
  },

  // Optimize dev server
  optimizeDeps: {
    include: [
      "react",
      "react-dom",
      "react/jsx-runtime",
      "zustand",
      "base64-js",
      "@sentry/react",           // Heavy, benefits from pre-bundling
      "lucide-react",            // Tree-shakeable but still large
      "i18next",                 // i18n core
      "react-i18next",           // React bindings
      "mixpanel-browser",        // Analytics SDK
      "@supabase/supabase-js",   // Auth SDK (3.2MB minified)
      "zod",                     // Validation (1.8MB minified)
      "clsx",                    // Utility (frequently used)
      "tailwind-merge",          // CSS merging (frequently used)
    ],
    // Exclude Node.js-only dependencies that cause issues in dev
    exclude: [
      "iconv-lite",              // Causes ENOENT crash in Netlify CLI
      "puppeteer-core",          // Server-only
      "@sparticuz/chromium",     // Server-only (Lambda)
    ],
    // Vite 8 / Rolldown: `define` lives under `transform`, not at the top level.
    // The old `rolldownOptions.define` was rejected ("Invalid key: define") and
    // silently dropped — this applies the global polyfill correctly.
    rolldownOptions: {
      transform: {
        define: {
          global: "globalThis",
        },
      },
    },
    // Release optimized deps as soon as the static-import crawl + explicit
    // `include` list is bundled, instead of holding until full crawl end.
    // Cuts cold-start time so the dev server binds + serves faster (Vite 8).
    holdUntilCrawlEnd: false,
  },
});
