/**
 * Turn notifications: who is told what, once, and only when not looking at the game.
 * The push service is replaced by a stub; web-push still encrypts each message.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateRequestDetails } from 'web-push';
import { createECDH, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/server/config.js';
import { createRoomManager } from '../src/server/rooms.js';
import { createPushNotifier, attentionFor } from '../src/server/push.js';
import { legalActions } from '../src/shared/rules.js';

const base = loadConfig(null);

/** Fake phone subscription: real keys (the payload gets encrypted), local endpoint. */
function fakeSubscription(url) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { endpoint: url, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
}

test('notifies the player whose turn comes, once, unless the game is on screen', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'skyjo-push-'));
  const sent = [];
  let fail = null;
  const send = async (sub, payload, options) => {
    // The real library must accept the keys and encrypt the payload
    generateRequestDetails(sub, payload, options);
    if (fail) throw fail;
    sent.push(sub.endpoint);
  };
  try {
    const cfg = { ...base, push: { ...base.push, keysFile: join(dir, 'vapid.json') } };
    const rooms = createRoomManager(cfg);
    const push = await createPushNotifier(cfg, rooms, { send });
    assert.ok(push.publicKey);
    const { room } = rooms.create('Noah', {});
    rooms.setPush(room, 0, fakeSubscription('https://push.example/noah'));
    rooms.setVisible(room, 0, false);          // Noah's phone went to the background
    rooms.join(room.code, 'Lea', {});
    push.check(room);
    push.check(room);                          // same situation: no second notification
    await new Promise(r => setTimeout(r, 50));
    assert.deepEqual(sent, ['https://push.example/noah']);
    assert.match(attentionFor(room, 0).text, /Lea a rejoint/);

    // Lea is looking at the game: never notified
    rooms.setPush(room, 1, fakeSubscription('https://push.example/lea'));
    for (const p of [0, 1]) for (let i = 0; i < 2; i++) { rooms.act(room, p, legalActions(room.game, p)[0]); push.check(room); }
    await new Promise(r => setTimeout(r, 50));
    assert.ok(!sent.includes('https://push.example/lea'));

    // Subscription removed by the phone (410): forgotten by the server
    fail = Object.assign(new Error('gone'), { statusCode: 410 });
    room.seats[0].lastPushKey = null;
    room.game.current = 0; room.game.phase = 'turn';
    push.check(room);
    await new Promise(r => setTimeout(r, 50));
    assert.equal(room.seats[0].push, null);
    rooms.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('room for 3: arrivals announced in the lobby, then the start', () => {
  const m = createRoomManager(base);
  const { room } = m.create('Noah', {}, 3);
  assert.equal(attentionFor(room, 0), null);
  m.join(room.code, 'Lea', {});
  assert.match(attentionFor(room, 0).text, /Lea.*2\/3/);
  m.join(room.code, 'Sam', {});
  assert.match(attentionFor(room, 1).text, /Tout le monde est là/);
  m.close();
});
