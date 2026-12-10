/**
 * HTTP side: static files (client, shared engine, AI modules) and the small JSON API.
 */
import express from 'express';
import { fileURLToPath } from 'node:url';
import { publicConfig } from './config.js';
import { log } from './logger.js';

const dir = (rel) => fileURLToPath(new URL(rel, import.meta.url));

/**
 * Build the Express application.
 * @param {object} cfg - validated configuration.
 * @param {object} [deps] - { stats } stats store (optional until stats are enabled).
 */
export function createApp(cfg, deps = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.server.trustProxy);
  app.use(express.json({ limit: cfg.server.maxBodyBytes }));

  const pub = publicConfig(cfg);
  app.get('/api/config', (req, res) => res.json(pub));
  app.get('/health', (req, res) => res.json({ ok: true }));

  if (deps.routes) deps.routes(app);

  // The browser imports the engine and the AI straight from src/ (no build step).
  app.use('/shared', express.static(dir('../shared/')));
  app.use('/ai', express.static(dir('../ai/')));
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
