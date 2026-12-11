/**
 * Push notifications for online play: "it's your turn", "a player joined",
 * "the others are ready". No account: each phone gives the server a push subscription
 * (an address at Apple's, Google's or Mozilla's push service) and the server sends
 * encrypted messages there with the web-push library.
 *
 * The VAPID keys (the server's signature for the push services) are generated once and
 * kept in push.keysFile; if that file is lost, phones simply subscribe again.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { t } from '../client/js/i18n/fr.js';
import { log } from './logger.js';

const MAX_ENDPOINT = 1024;
const isKey = (v) => typeof v === 'string' && v.length > 0 && v.length <= 256 && /^[A-Za-z0-9_=-]+$/.test(v);

/** Clean copy of a PushSubscription.toJSON() sent by a phone, or null if invalid. */
export function cleanSubscription(sub) {
  if (!sub || typeof sub !== 'object') return null;
  const { endpoint, keys } = sub;
  if (typeof endpoint !== 'string' || endpoint.length > MAX_ENDPOINT || !endpoint.startsWith('https://')) return null;
  if (!keys || !isKey(keys.p256dh) || !isKey(keys.auth)) return null;
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

/** Read the VAPID keys, or create them on first start. */
async function loadKeys(file) {
  try {
    const k = JSON.parse(await readFile(file, 'utf8'));
    if (isKey(k.publicKey) && isKey(k.privateKey)) return k;
    throw new Error('unexpected content');
  } catch (err) {
    if (err.code !== 'ENOENT') log.warn(`VAPID keys unreadable (${err.message}), new keys generated`);
    const k = generateVAPIDKeys();
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(k), { mode: 0o600 });
    log.info(`VAPID keys created in ${file}`);
    return k;
  }
}

/**
 * What a seat should be told about the room right now, as { key, text }, or null.
 * The key changes each time there is something new, so one situation gives at most
 * one notification.
 */
export function attentionFor(room, seat) {
  const g = room.game;
  const n = room.seats.length;
  const duo = n === 2; // 2 players: the texts name the opponent
  if (!g) {
    // Room with 3 players or more, still filling up: each arrival is announced to the others
    const filled = room.seats.filter(Boolean);
    if (duo || filled.length < 2) return null;
    const last = filled[filled.length - 1];
    return { key: `lobby:${filled.length}`, text: t('pushLobby', { name: last.pseudo, code: room.code, n: filled.length, total: n }) };
  }
  const other = room.seats[1 - seat];
  const name = duo && other ? other.pseudo : '';
  const base = `${room.gameNo || 0}:${g.round}`;
  if (g.phase === 'setup' && g.revealsDone[seat] < g.rules.initialReveals) {
    // First round of the first game: the waiting players learn at the same time that the room is full
    const joined = g.round === 1 && (room.gameNo || 0) <= 1 && (!duo || seat === 0);
    const key = joined ? (duo ? 'pushJoined' : 'pushAllJoined') : 'pushSetup';
    return { key: `${base}:setup`, text: t(key, { name, code: room.code }) };
  }
  if (g.phase === 'turn' && g.current === seat) {
    return { key: `${base}:turn:${g.turnsPlayed}`, text: t(duo ? 'pushTurn' : 'pushTurnMulti', { name, code: room.code }) };
  }
  const othersReady = room.ready.every((r, p) => p === seat || r);
  if ((g.phase === 'roundOver' || g.phase === 'gameOver') && othersReady && !room.ready[seat]) {
    const key = g.phase === 'gameOver' ? (duo ? 'pushRematch' : 'pushRematchAll') : (duo ? 'pushReady' : 'pushReadyAll');
    return { key: `${base}:ready`, text: t(key, { name }) };
  }
  return null;
}

/**
 * @param {object} cfg - validated configuration (push, online).
 * @param {object} rooms - room manager (setPush to forget dead subscriptions).
 * @param {object} [deps] - { send } replaces web-push's sendNotification (tests).
 */
export async function createPushNotifier(cfg, rooms, { send: deliver = sendNotification } = {}) {
  const p = cfg.push;
  if (!p.enabled) return { publicKey: null, check() {} };
  const keys = await loadKeys(p.keysFile);
  const vapidDetails = { subject: p.subject, publicKey: keys.publicKey, privateKey: keys.privateKey };

  async function send(room, seat, text) {
    const s = room.seats[seat];
    const payload = JSON.stringify({ title: t('pushTitle', { code: room.code }), body: text, tag: room.code, url: '/?resume=1' });
    try {
      await deliver(s.push, payload, { vapidDetails, TTL: p.ttlSeconds, urgency: p.urgency });
    } catch (err) {
      // 404 / 410: the phone removed the subscription (app deleted, notifications turned off)
      if (err.statusCode === 404 || err.statusCode === 410) {
        if (room.seats[seat] === s) rooms.setPush(room, seat, null);
        log.info(`Push subscription gone for room ${room.code}, seat ${seat}`);
      } else {
        log.warn(`Push failed for room ${room.code}, seat ${seat}: ${err.statusCode || ''} ${err.body || err.message}`);
      }
    }
  }

  return {
    publicKey: keys.publicKey,
    /** Call after every change of a room: notifies each seat that needs to act and is not looking. */
    check(room) {
      room.seats.forEach((s, seat) => {
        if (!s) return;
        const a = attentionFor(room, seat);
        if (!a || a.key === s.lastPushKey) return;
        s.lastPushKey = a.key;
        const looking = s.conn && s.visible !== false;
        if (!looking && s.push) send(room, seat, a.text);
      });
    }
  };
}
