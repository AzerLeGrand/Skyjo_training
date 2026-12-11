#!/usr/bin/env node
/**
 * Entry point: load the configuration (config.default.yml + config.yml), start the HTTP server, stop cleanly on SIGINT/SIGTERM.
 */
import { createServer } from 'node:http';
import { readConfigData, validateConfig, ConfigError } from './config.js';
import { createApp } from './http.js';
import { createRoomManager } from './rooms.js';
import { createRoomStore } from './roomStore.js';
import { createPushNotifier } from './push.js';
import { attachWebSocket } from './ws.js';
import { makePseudoValidator } from './serverConfig.js';
import { createStatsStore, validateRecord, roundsFor, StatsError } from './stats.js';
import { createProfileStore, validateProfile, ProfileError } from './profiles.js';
import { log } from './logger.js';

async function main() {
  let cfg;
  try {
    const info = readConfigData();
    cfg = validateConfig(info.data);
    log.info(`Configuration: ${info.overrides.length} personal setting(s) in ${info.file}`);
    for (const p of info.unknown) log.warn(`Unknown setting ignored in ${info.file}: ${p} (typo, or removed from config.default.yml)`);
  } catch (err) {
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(1);
  }

  const pseudoValid = makePseudoValidator(cfg.pseudo);
  const stats = await createStatsStore(cfg);
  const profiles = await createProfileStore(cfg);
  let ws = null; // WebSocket side, attached once the HTTP server exists

  // Online games are recorded by the server for both players, and the rooms are saved
  // in online.roomsFile so a game survives a server restart.
  const roomStore = createRoomStore(cfg.online.roomsFile);
  const rooms = createRoomManager(cfg, {
    onChange: () => roomStore.save(rooms.snapshot()),
    profileOf: cfg.profile.enabled ? (pseudo) => profiles.get(pseudo) : undefined,
    onGameOver(room) {
      const g = room.game;
      room.seats.forEach((s, p) => {
        const o = room.seats[1 - p];
        stats.add(s.pseudo, {
          mode: 'online',
          opponent: o.pseudo,
          result: g.winner === -1 ? 'draw' : g.winner === p ? 'win' : 'loss',
          totals: [g.totals[p], g.totals[1 - p]],
          rounds: roundsFor(g.history, p),
          review: null
        });
      });
    }
  });
  const push = await createPushNotifier(cfg, rooms);

  const app = createApp(cfg, {
    pushPublicKey: push.publicKey,
    routes(router) {
      // Solo games are sent by the browser at the end of the game
      router.post('/api/stats', (req, res) => {
        if (!pseudoValid(req.body && req.body.pseudo)) return res.status(400).json({ error: 'badPseudo' });
        let record;
        try { record = validateRecord(req.body, cfg); } catch (err) {
          if (err instanceof StatsError) return res.status(400).json({ error: 'badStats', field: err.message });
          throw err;
        }
        stats.add(req.body.pseudo, record).then(() => res.json({ ok: true }));
      });
      // Player customization, per pseudo (no account, like the stats)
      router.get('/api/profile/:pseudo', (req, res) => {
        if (!pseudoValid(req.params.pseudo)) return res.status(400).json({ error: 'badPseudo' });
        res.json(profiles.get(req.params.pseudo));
      });
      router.put('/api/profile/:pseudo', (req, res) => {
        if (!cfg.profile.enabled) return res.status(404).json({ error: 'notFound' });
        if (!pseudoValid(req.params.pseudo)) return res.status(400).json({ error: 'badPseudo' });
        let profile;
        try { profile = validateProfile(req.body, cfg.profile); } catch (err) {
          if (err instanceof ProfileError) return res.status(400).json({ error: 'badProfile', field: err.field });
          throw err;
        }
        profiles.set(req.params.pseudo, profile).then(() => {
          ws?.profileChanged(req.params.pseudo); // the opponent sees the change at once
          res.json(profile);
        });
      });
      router.get('/api/stats/:pseudo', (req, res) => {
        if (!pseudoValid(req.params.pseudo)) return res.status(400).json({ error: 'badPseudo' });
        res.json(stats.summary(req.params.pseudo));
      });
      router.get('/api/achievements/:pseudo', (req, res) => {
        if (!pseudoValid(req.params.pseudo)) return res.status(400).json({ error: 'badPseudo' });
        res.json({ list: stats.achievements(req.params.pseudo) });
      });
      // Called by the browser at the end of a game: the achievements to announce (read once)
      router.post('/api/achievements/:pseudo/new', (req, res) => {
        if (!pseudoValid(req.params.pseudo)) return res.status(400).json({ error: 'badPseudo' });
        res.json({ list: stats.takeNew(req.params.pseudo) });
      });
    }
  });
  const server = createServer(app);
  const restored = rooms.restore(await roomStore.load());
  if (restored) log.info(`${restored} online room(s) restored from ${cfg.online.roomsFile}`);
  roomStore.save(rooms.snapshot()); // records the countdown start of the restored rooms
  ws = attachWebSocket(server, cfg, rooms, pseudoValid, push);

  server.on('error', (err) => {
    log.error(`Cannot listen on ${cfg.server.host}:${cfg.server.port}: ${err.message}`);
    process.exit(1);
  });
  server.listen(cfg.server.port, cfg.server.host, () => {
    log.info(`Skyjo server listening on http://${cfg.server.host}:${cfg.server.port}`);
  });

  const stop = (signal) => {
    log.info(`${signal} received, shutting down`);
    ws.close();
    rooms.close();
    server.close(() => Promise.all([stats.flush(), profiles.flush(), roomStore.flush()]).then(() => process.exit(0)));
    setTimeout(() => process.exit(0), 3000).unref(); // do not hang on open connections
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('unhandledRejection', (err) => log.error('Unhandled rejection:', err));
}

main().catch((err) => {
  log.error('Startup failed:', err);
  process.exit(1);
});
