import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import path from "path";
import fs from "fs";
import crypto from "crypto";

// Date-based version: YYYY.MM.DD.HHMM (auto-generated on each build)
const now = new Date();
const buildVersion = [
  now.getFullYear(),
  String(now.getMonth() + 1).padStart(2, "0"),
  String(now.getDate()).padStart(2, "0"),
  String(now.getHours()).padStart(2, "0") + String(now.getMinutes()).padStart(2, "0"),
].join(".");

// The site's name (VITE_SITE_NAME, default RaidScout) for the browser tab, the installed app and
// the link previews; the app itself reads it in src/lib/selfHosted.ts.
const siteNameFor = (mode: string) => loadEnv(mode, process.cwd(), "VITE_").VITE_SITE_NAME || "RaidScout";

// A site with its own name carries no RaidScout branding: index.html loses RaidScout's title,
// description and link-preview tags (they point at raidscout.com), and the build drops RaidScout's
// sitemap and notes for AI crawlers.
function siteNameHtml(siteName: string): Plugin {
  const esc = siteName.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const own = siteName !== "RaidScout";
  let outDir = "";
  let isBuild = false;
  return {
    name: "site-name-html",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
      isBuild = config.command === "build";
    },
    transformIndexHtml: (html) =>
      !own
        ? html
        : html
            .replace(/^[ \t]*<meta (?:name="description"|property="og:[^"]+"|name="twitter:[^"]+") content="[^"]*" \/>\r?\n/gm, "")
            .replace(/^[ \t]*<!-- (?:Open Graph|Twitter) defaults -->\r?\n/gm, "")
            .replace(/(<meta name="apple-mobile-web-app-title" content=")RaidScout(")/, `$1${esc}$2`)
            .replace(/<title>[^<]*<\/title>/, `<title>${esc}</title>\n    <meta property="og:site_name" content="${esc}" />\n    <meta property="og:title" content="${esc}" />`),
    closeBundle() {
      if (!own || !isBuild) return;
      fs.mkdirSync(outDir, { recursive: true });
      for (const file of ["llms.txt", "llms-full.txt", "sitemap.xml"]) fs.rmSync(path.join(outDir, file), { force: true });
      fs.writeFileSync(path.join(outDir, "robots.txt"), "User-agent: *\nAllow: /\nDisallow: /admin\n");
    },
  };
}

// Self-hosted builds carry a Content-Security-Policy in index.html itself: the installed app serves
// the page from its service worker, so a header set by the web server would not reach it. Scripts
// run only from the site (and the inline scripts of index.html, by hash), so a script slipped into
// a page (XSS) does not run and the page cannot send data anywhere but the site and its API.
function selfHostedCsp(env: Record<string, string>): Plugin {
  return {
    name: "self-hosted-csp",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html) {
        if (env.VITE_SELF_HOSTED !== "true") return html;
        const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
          (m) => `'sha256-${crypto.createHash("sha256").update(m[1]).digest("base64")}'`,
        );
        let api = "";
        try {
          const u = new URL(env.VITE_SUPABASE_URL || "");
          api = ` ${u.origin} wss://${u.host}`;
        } catch { /* no API address: the site's own origin only */ }
        const csp = [
          "default-src 'self'",
          `script-src 'self' ${hashes.join(" ")}`.trim(),
          "style-src 'self' 'unsafe-inline'",
          `img-src 'self' data: blob:${api}`,
          "font-src 'self' data:",
          `connect-src 'self'${api}`,
          `media-src 'self' data: blob:${api}`,
          "worker-src 'self'",
          "manifest-src 'self'",
          "frame-src 'none'",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'",
        ].join("; ");
        return html.replace(/(<meta charset="UTF-8" \/>)/, `$1\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`);
      },
    },
  };
}

export default defineConfig(({ mode }) => ({
  root: path.resolve(__dirname, "frontend"),
  // .env/.env.local живут в корне репо (их пишет selfhost/windows/dkp.ps1). Без envDir
  // переезд корня сборки молча лил бы сборку без VITE_SUPABASE_URL — сайт висел бы на загрузке.
  envDir: __dirname,
  // Абсолютный outDir: dist остаётся в корне, где его ждут Dockerfile и Vercel,
  // независимо от того, что корень сборки переехал в frontend/.
  build: { outDir: path.resolve(__dirname, "dist"), emptyOutDir: true },
  // docs/ с ченгелогом лежит над корнём сборки — dev-серверу нужно разрешение читать её
  server: { fs: { allow: [path.resolve(__dirname)] } },
  define: {
    APP_VERSION: JSON.stringify(buildVersion),
  },
  plugins: [
    react(),
    tailwindcss(),
    siteNameHtml(siteNameFor(mode)),
    selfHostedCsp(loadEnv(mode, process.cwd(), "VITE_")),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["logo.png", "emblem.png", "emblem-favicon.png", "apple-touch-icon.png"],
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        // иконки предметов (~2000 файлов) играются по мере просмотра, а не в составе приложения
        globIgnores: ["**/icons/**"],
        // A self-hosted API can answer under the site's own domain (selfhost/server/Caddyfile):
        // pages opened there, such as an email link or a sign-in callback, must reach the API
        // instead of getting the app's index.html.
        navigateFallbackDenylist: [/^\/(rest|auth|storage|realtime|functions)\/v1\//],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/.*\.supabase\.co\/.*/i,
            handler: "NetworkFirst",
            options: {
              cacheName: "supabase-api",
              expiration: { maxEntries: 100, maxAgeSeconds: 60 * 60 },
              networkTimeoutSeconds: 5,
            },
          },
          {
            urlPattern: /^https:\/\/.*\.supabase\.co\/storage\/v1\/object\/.*/i,
            handler: "CacheFirst",
            options: {
              cacheName: "supabase-images",
              expiration: { maxEntries: 200, maxAgeSeconds: 60 * 60 * 24 * 7 },
            },
          },
          {
            urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp)$/i,
            handler: "CacheFirst",
            options: {
              cacheName: "images",
              expiration: { maxEntries: 100, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
        ],
      },
      manifest: {
        name: siteNameFor(mode),
        short_name: siteNameFor(mode),
        description: "Guild management for MMO communities — boss timers, DKP auctions, Discord integration, and analytics",
        theme_color: "#0f172a",
        background_color: "#0f172a",
        display: "standalone",
        orientation: "portrait-primary",
        start_url: "/",
        scope: "/",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "frontend/src"),
      "shared": path.resolve(__dirname, "./shared"),
    },
  },
}));
