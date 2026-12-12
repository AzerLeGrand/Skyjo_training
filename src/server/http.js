/**
 * HTTP side: static files (client, shared engine, AI modules) and the small JSON API.
 */
import express from 'express';
import { fileURLToPath } from 'node:url';
import { publicConfig } from './config.js';
import { log } from './logger.js';
import { neuralLevelModes } from '../ai/neural/nodeModels.js';

const dir = (rel) => fileURLToPath(new URL(rel, import.meta.url));

/**
 * Build the Express application.
 * @param {object} cfg - validated configuration.
 * @param {object} [deps] - routes(app) adds the API routes; pushPublicKey is the server's
 *                        push key given to the browsers (null when notifications are off).
 */
export function createApp(cfg, deps = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.server.trustProxy);
  app.use(express.json({ limit: cfg.server.maxBodyBytes }));

  const pub = { ...publicConfig(cfg), push: { publicKey: deps.pushPublicKey || null } };
  // Neural levels: only offered in the game modes their model was trained for
  const neural = neuralLevelModes(cfg);
  for (const [id, r] of Object.entries(neural)) if (r.error) log.error(`AI level ${id}: ${r.error}`);
  pub.ai = { ...pub.ai, levels: pub.ai.levels.map(l => (neural[l.id] ? { ...l, modes: neural[l.id].modes } : l)) };
  app.get('/api/config', (req, res) => res.json(pub));
  app.get('/health', (req, res) => res.json({ ok: true }));

  // Web app manifest: lets the phone install the site with its icon, full screen (PWA)
  const manifest = {
    name: cfg.pwa.name,
    short_name: cfg.pwa.shortName,
    description: cfg.pwa.description,
    lang: 'fr',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: cfg.pwa.orientation,
    theme_color: cfg.pwa.themeColor,
    background_color: cfg.pwa.backgroundColor,
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/icon.svg', sizes: 'any', type: 'image/svg+xml' }
    ]
  };
  app.get('/manifest.webmanifest', (req, res) => res.type('application/manifest+json').json(manifest));

  if (deps.routes) deps.routes(app);

  // The browser imports the engine and the AI straight from src/ (no build step).
  app.use('/shared', express.static(dir('../shared/')));
  app.use('/ai', express.static(dir('../ai/')));
  // Neural AI models (versioned in models/ at the project root)
  app.use('/models', express.static(dir('../../models/')));
  // TV mode: the big screen page (its own HTML, same static files)
  if (cfg.tv.enabled) app.get(cfg.tv.path, (req, res) => res.sendFile(dir('../client/tv.html')));
  app.use(express.static(dir('../client/')));

  app.use('/api', (req, res) => res.status(404).json({ error: 'notFound' }));

  // Last-resort error handler: log and answer with a stable JSON error.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) log.error(err);
    res.status(status).json({ error: status === 413 ? 'tooLarge' : status < 500 ? 'badRequest' : 'serverError' });
  });
  return app;
}
