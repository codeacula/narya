import express from 'express';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MEDIA_ROOTS, mediaScanRoot } from './media';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '..', '..', 'dist');
const indexHtml = path.join(distDir, 'index.html');

/**
 * Clip and sound media, served live from the media root (public/clips, public/sounds).
 *
 * The operator drops media into public/ at any time, and the catalog scans it live
 * (media.ts). Serving it out of dist/ instead meant a file only played if it had been
 * there at the last `vite build`: anything added since fell through to the SPA
 * fallback below, the overlay got index.html as a "video", and play() rejected —
 * while the action still reported success. Mounted ahead of dist/ and without
 * fallthrough, so a missing file is a 404, never the dashboard page.
 *
 * Registered even without a build: the dev server serves public/ itself, but the API
 * port is a valid origin for overlays too.
 */
function registerMediaRoutes(app: express.Express) {
  for (const root of MEDIA_ROOTS) {
    app.use(`/${root}`, express.static(path.join(mediaScanRoot(), root), {
      index: false,
      fallthrough: false,
      dotfiles: 'ignore',
      setHeaders(res) {
        // Media is replaced in place under the same name; revalidate rather than pin.
        res.setHeader('Cache-Control', 'no-cache');
      },
    }));
  }
}

export function registerStaticRoutes(app: express.Express) {
  registerMediaRoutes(app);
  if (!existsSync(indexHtml)) return;

  app.use(express.static(distDir, {
    index: false,
    // Vite fingerprints everything under /assets/, so those files are cached
    // hard and forever. Anything else (index.html, favicons) must revalidate,
    // or a client would pin an old asset manifest until its cache expired.
    setHeaders(res, filePath) {
      if (path.relative(distDir, filePath).startsWith(`assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
      } else {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));
  app.get(/^(?!\/api\/|\/socket$).*/, (_request, response) => {
    response.sendFile(indexHtml);
  });
}
