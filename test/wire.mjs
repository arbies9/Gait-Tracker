// The pairing services' side of the phone link (src/wire.js), without a browser: stand-ins for a
// computer and a phone find each other through a PeerJS server and an MQTT broker started here,
// in every combination that matters, including a service that is down, late, or never answers,
// a message that arrives twice, and one that is sent again by somebody else.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
const vendor = createRequire('/home/claude/gait/vendor/node_modules/');
const { PeerServer } = vendor('peer');
const aedes = vendor('aedes');
const { WebSocketServer, createWebSocketStream } = vendor('ws');
const W = new Function('"use strict";' + fs.readFileSync(new URL('../src/wire.js', import.meta.url), 'utf8') + '\nreturn { Wire, Seal, MQ, randomChars, b64u, PAIRING_SERVICES, MQTT_TOPIC };')();

const problems = [];
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (got === undefined ? '' : '  -> ' + got)); if (!ok) problems.push(name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, step = 25) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return Date.now() - t0; await sleep(step); } return -1; };
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

/* ---- the services, here ---- */
const peerPort = await freePort();
const peerServer = PeerServer({ host: '127.0.0.1', port: peerPort, path: '/' });
const peerSeen = [];
peerServer.on('message', (client, m) => { if (m.type !== 'HEARTBEAT') peerSeen.push(m); });
function startBroker(port) {
  const broker = aedes();
  const published = [];
  broker.on('publish', (packet, client) => { if (client) published.push({ topic: packet.topic, payload: Buffer.from(packet.payload) }); });
  const wss = new WebSocketServer({ port, host: '127.0.0.1' });
  wss.on('connection', (socket) => broker.handle(createWebSocketStream(socket)));
  return { broker, published, wss, stop: () => new Promise((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => broker.close(r)); }) };
}
const mqttPort = await freePort(), mqtt2Port = await freePort(), latePort = await freePort(), deadPort = await freePort(), mutePort = await freePort();
const b1 = startBroker(mqttPort), b2 = startBroker(mqtt2Port);
// A service that takes the connection and then never says a word.
const mute = net.createServer(() => {}); mute.listen(mutePort, '127.0.0.1');
await sleep(300);

const PEER = { kind: 'peer', host: '127.0.0.1', port: peerPort, path: '/', secure: false };
const MQTT = { kind: 'mqtt', url: 'ws://127.0.0.1:' + mqttPort + '/mqtt' };
const MQTT2 = { kind: 'mqtt', url: 'ws://127.0.0.1:' + mqtt2Port + '/mqtt' };
const LATE = { kind: 'mqtt', url: 'ws://127.0.0.1:' + latePort + '/mqtt' };
const DEAD = { kind: 'peer', host: '127.0.0.1', port: deadPort, path: '/', secure: false };
const MUTE = { kind: 'mqtt', url: 'ws://127.0.0.1:' + mutePort + '/mqtt' };
const BIG = 'v=0 ' + 'a=candidate '.repeat(500);          // about the size of a real offer

function end(services, role, secret, opt) {
  const me = { id: (role === 'computer' ? 'gt-' : 'gp-') + W.randomChars(12), got: [], ups: 0, downs: 0, refused: '', heard: {} };
  me.wire = W.Wire(services, opt && opt.id ? (me.id = opt.id) : me.id, opt && opt.token ? opt.token : W.randomChars(12), secret, {
    up: () => { me.ups++; },
    down: () => { me.downs++; },
    refused: (why) => { me.refused = why; },
    message: (type, src, p) => { me.got.push({ type, src, p, at: Date.now() }); },
    heard: (src, n) => { me.heard[src] = n; },
  }, Object.assign({ times: { connect: 2500, resend: 20000 } }, opt));
  return me;
}
const newSecret = () => W.b64u(crypto.getRandomValues(new Uint8Array(16)));
async function pair(nameA, servicesA, servicesB, expectMs = 4000) {
  const secret = newSecret();
  const A = end(servicesA, 'computer', secret), B = end(servicesB, 'phone', secret);
  const up = await until(() => A.wire.ready && B.wire.ready && A.ups && B.ups, 6000);
  const t0 = Date.now();
  await B.wire.send('OFFER', A.id, { sid: 's1', sdp: { type: 'offer', sdp: BIG } });
  const there = await until(() => A.got.some((m) => m.type === 'OFFER'), expectMs);
  if (there >= 0) await A.wire.send('ANSWER', B.id, { sid: 's1', sdp: { type: 'answer', sdp: BIG } });
  const back = await until(() => B.got.some((m) => m.type === 'ANSWER'), expectMs);
  for (let i = 0; i < 5; i++) B.wire.send('CANDIDATE', A.id, { sid: 's1', candidate: { candidate: 'c' + i } });
  await until(() => A.got.filter((m) => m.type === 'CANDIDATE').length >= 5, expectMs);
  await sleep(400);                                    // time for second copies to arrive, if any are let through
  const o = A.got.filter((m) => m.type === 'OFFER'), c = A.got.filter((m) => m.type === 'CANDIDATE'), a = B.got.filter((m) => m.type === 'ANSWER');
  const ok = up >= 0 && there >= 0 && back >= 0 && o.length === 1 && a.length === 1 && c.length === 5 && c.every((m, i) => m.p.candidate.candidate === 'c' + i) && o[0].p.sdp.sdp === BIG && o[0].src === B.id && a[0].src === A.id;
  check(nameA, ok, 'up in ' + up + ' ms, there in ' + there + ' ms, back in ' + back + ' ms; the computer got ' + o.length + ' offer and ' + c.length + ' candidates, the phone ' + a.length + ' answer');
  return { A, B, secret, took: Date.now() - t0 };
}
const shut = (...ends) => { for (const e of ends) e.wire.close(); };

try {
  /* ---- reading MQTT off the wire ---- */
  {
    const out = [];
    const read = W.MQ.reader((type, flags, body) => out.push([type, flags, body.length]));
    const big = W.MQ.publish('t/x', new Uint8Array(70000)), small = W.MQ.publish('t/y', new Uint8Array(3)), ack = Uint8Array.of(0x90, 3, 0, 1, 0);
    const all = W.MQ.join([ack, big, small, Uint8Array.of(0xD0, 0)]);
    for (let at = 0; at < all.length; at += 977) read(all.slice(at, at + 977).buffer);       // arriving in arbitrary pieces
    check('MQTT packets are put back together however they are cut up', JSON.stringify(out) === JSON.stringify([[9, 0, 3], [3, 0, 70005], [3, 0, 8], [13, 0, 0]]), JSON.stringify(out));
    let threw = false;
    try { W.MQ.reader(() => {})(Uint8Array.of(0x30, 0xff, 0xff, 0xff, 0xff, 0xff).buffer); } catch (e) { threw = true; }
    check('something that is not MQTT is refused', threw);
    const c = W.MQ.connect('abc', 45);
    check('the opening packet is well formed', Array.from(c).join(',') === [0x10, 15, 0, 4, 77, 81, 84, 84, 4, 2, 0, 45, 0, 3, 97, 98, 99].join(','), Array.from(c).join(','));
    const d = W.MQ.connect('abc', 45, 'u', 'pw');
    check('and carries a name and password when given them', Array.from(d).join(',') === [0x10, 22, 0, 4, 77, 81, 84, 84, 4, 0xC2, 0, 45, 0, 3, 97, 98, 99, 0, 1, 117, 0, 2, 112, 119].join(','), Array.from(d).join(','));
  }

  /* ---- each kind of service on its own, then together ---- */
  let r = await pair('pairs through a PeerJS server alone', [PEER], [PEER]);
  shut(r.A, r.B);
  r = await pair('pairs through an MQTT broker alone', [MQTT], [MQTT]);
  check('what crosses the broker is sealed and addressed by id only', b1.published.length >= 7 && b1.published.every((p) => p.topic === W.MQTT_TOPIC + r.A.id || p.topic === W.MQTT_TOPIC + r.B.id) && b1.published.every((p) => { const m = JSON.parse(p.payload); return Object.keys(m).sort().join() === 'p,s,t' && Object.keys(m.p).sort().join() === 'box,iv' && !/candidate|v=0/.test(p.payload.toString()); }), b1.published.length + ' messages, e.g. ' + b1.published[0].payload.toString().slice(0, 60) + '…');
  shut(r.A, r.B);
  peerSeen.length = 0; b1.published.length = 0; b2.published.length = 0;
  r = await pair('with every service up, each message is handled once', [PEER, MQTT, MQTT2], [PEER, MQTT, MQTT2]);
  check('and it did travel by all three', peerSeen.length >= 7 && b1.published.length >= 7 && b2.published.length >= 7, 'PeerJS ' + peerSeen.length + ', broker one ' + b1.published.length + ', broker two ' + b2.published.length);
  check('each end sees which services are up', r.A.wire.lines.length === 3 && r.A.wire.lines.every((l) => l.up && !l.why), JSON.stringify(r.A.wire.lines));

  /* ---- somebody else sending a message again, or passing one off as another's ---- */
  {
    const { A, B } = r;
    const offer = b1.published.find((p) => p.topic === W.MQTT_TOPIC + A.id && JSON.parse(p.payload).t === 'OFFER');
    const before = A.got.length;
    b1.broker.publish({ topic: offer.topic, payload: offer.payload, qos: 0 }, () => {});
    b2.broker.publish({ topic: offer.topic, payload: offer.payload, qos: 0 }, () => {});
    const forged = JSON.parse(offer.payload); forged.s = 'gp-' + W.randomChars(12);
    b1.broker.publish({ topic: offer.topic, payload: Buffer.from(JSON.stringify(forged)), qos: 0 }, () => {});
    const relabelled = JSON.parse(offer.payload); relabelled.t = 'LEAVE';
    b1.broker.publish({ topic: offer.topic, payload: Buffer.from(JSON.stringify(relabelled)), qos: 0 }, () => {});
    b1.broker.publish({ topic: offer.topic, payload: Buffer.from('{"t":"OFFER","s":"' + B.id + '","p":{"iv":"AAAAAAAAAAAAAAAA","box":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}}'), qos: 0 }, () => {});
    b1.broker.publish({ topic: offer.topic, payload: Buffer.from('not json'), qos: 0 }, () => {});
    await sleep(500);
    check('a message sent again, relabelled, passed off as another phone’s, or not sealed with the code is ignored', A.got.length === before, (A.got.length - before) + ' let through');
    // The same after the computer's page is reloaded: a new wire with the same id, told what was heard before.
    const A2 = end([MQTT], 'computer', r.secret, { id: A.id, heard: A.heard });
    A.wire.close();
    await until(() => A2.wire.ready, 3000);
    b1.broker.publish({ topic: offer.topic, payload: offer.payload, qos: 0 }, () => {});
    await sleep(300);
    const stale = A2.got.length;
    await B.wire.send('OFFER', A.id, { sid: 's2', sdp: { type: 'offer', sdp: 'x' } });
    await until(() => A2.got.length > 0, 2000);
    check('after a reload, an old message is still old and a new one gets through', stale === 0 && A2.got.length === 1 && A2.got[0].p.sid === 's2', stale + ' old, ' + A2.got.length + ' new');
    shut(A2, B);
  }

  /* ---- one side cannot reach a service that the other can ---- */
  r = await pair('a phone that cannot reach the first service pairs through another', [PEER, MQTT, MQTT2], [DEAD, MQTT]);
  check('the phone knows which service failed, and why', r.B.wire.lines[0].up === false && /closed|cannot|ECONNREFUSED|error/i.test(r.B.wire.lines[0].why) && r.B.wire.lines[1].up, JSON.stringify(r.B.wire.lines));
  check('one service failing is not reported as being offline', r.B.downs === 0 && r.B.ups === 1, r.B.ups + ' up, ' + r.B.downs + ' down');
  shut(r.A, r.B);
  r = await pair('a computer that cannot reach the first service is found through another', [DEAD, MQTT2], [PEER, MQTT, MQTT2]);
  shut(r.A, r.B);
  r = await pair('a service that takes the connection and never answers holds nothing up', [MUTE, MQTT], [MUTE, PEER, MQTT], 1500);
  await until(() => /no answer/.test(r.A.wire.lines[0].why), 4000);
  check('and is given up on, then tried again', /no answer/.test(r.A.wire.lines[0].why) && r.A.downs === 0, JSON.stringify(r.A.wire.lines[0]));
  shut(r.A, r.B);

  /* ---- a service that comes up late on the phone carries what it missed ---- */
  {
    // The phone's route to the broker opens late; the computer has been listening there all along.
    const forward = (from, to) => {
      const open = new Set();
      const s = net.createServer((c) => { const u = net.connect(to, '127.0.0.1'); open.add(c); open.add(u); c.pipe(u); u.pipe(c); for (const [x, y] of [[c, u], [u, c]]) { x.on('error', () => y.destroy()); x.on('close', () => y.destroy()); } });
      s.listen(from, '127.0.0.1');
      return { cut: () => { for (const c of open) c.destroy(); open.clear(); }, stop: () => new Promise((res) => { for (const c of open) c.destroy(); s.close(res); }) };
    };
    const secret = newSecret();
    b1.published.length = 0;
    const A = end([MQTT], 'computer', secret), B = end([PEER, LATE], 'phone', secret);
    await until(() => B.wire.ready && A.wire.ready, 3000);
    const t0 = Date.now();
    B.wire.send('OFFER', A.id, { sid: 's1', sdp: { type: 'offer', sdp: BIG } });
    B.wire.send('CANDIDATE', A.id, { sid: 's1', candidate: { candidate: 'c0' } });
    await sleep(1200);
    check('with no service in common yet, nothing reaches the computer', A.got.length === 0 && B.wire.lines[1].up === false, 'computer got ' + A.got.length);
    const road = forward(latePort, mqttPort);
    const took = await until(() => A.got.length >= 2, 9000);
    check('a service that comes up late is sent what it missed, in order', took >= 0 && A.got[0].type === 'OFFER' && A.got[1].type === 'CANDIDATE', 'arrived ' + (Date.now() - t0) + ' ms after it was first sent');
    await sleep(600);
    const mine = () => b1.published.filter((p) => p.topic === W.MQTT_TOPIC + A.id).length;
    check('and only once', A.got.length === 2 && mine() === 2, mine() + ' published');
    // The line drops and comes back: nothing it has already carried is sent along it again (version 0.2.0 would act on a second copy).
    road.cut();
    await until(() => !B.wire.lines[1].up, 3000);
    const back = await until(() => B.wire.lines[1].up, 8000);
    await sleep(400);
    check('a service that drops and returns is not sent the same message twice', back >= 0 && mine() === 2, 'back after ' + back + ' ms, ' + (mine() - 2) + ' repeated');
    shut(A, B);
    await road.stop();
  }

  /* ---- nothing reachable at all ---- */
  {
    const secret = newSecret();
    const B = end([DEAD, MUTE], 'phone', secret);
    const first = await until(() => B.downs > 0, 6000);
    check('with no service reachable, the phone is told so once every one has been tried', first > 1500 && first < 4500 && B.ups === 0 && !B.wire.ready, 'after ' + first + ' ms: ' + JSON.stringify(B.wire.lines.map((l) => l.why)));
    const sent = await B.wire.send('OFFER', 'gt-nobody000000', { sid: 'x' });
    check('a message with nowhere to go is reported as not sent', sent === false);
    shut(B);
  }

  /* ---- the last word before closing still goes out; the id being in use elsewhere is said ---- */
  {
    const secret = newSecret();
    const A = end([PEER, MQTT], 'computer', secret), B = end([PEER, MQTT], 'phone', secret);
    await until(() => A.wire.lines.every((l) => l.up) && B.wire.lines.every((l) => l.up), 4000);
    A.wire.send('LEAVE', B.id, { why: 'closed' });
    A.wire.close();
    const got = await until(() => B.got.some((m) => m.type === 'LEAVE' && m.p.why === 'closed'), 2000);
    check('a message sent just before closing still arrives', got >= 0, got + ' ms');
    await sleep(300);
    check('a closed wire is no longer in use', !A.wire.ready && A.wire.lines.every((l) => !l.up), JSON.stringify(A.wire.lines.map((l) => l.up)));
    const C = end([PEER, MQTT], 'computer', secret, { id: 'gt-sameid000001', token: 'first0000001' });
    await until(() => C.wire.lines.every((l) => l.up), 3000);
    const D = end([PEER, MQTT], 'computer', secret, { id: 'gt-sameid000001', token: 'second000002' });
    await until(() => D.refused, 3000);
    await sleep(300);
    check('a second page with the same id is told the id is taken, and stops altogether', D.refused === 'taken' && !D.wire.ready && C.wire.ready, D.refused + ' / ' + JSON.stringify(D.wire.lines.map((l) => l.up)));
    shut(B, C, D);
  }

  /* ---- one service loses messages and another runs late: every message still arrives, once ---- */
  {
    // A road to a broker along which everything takes a while, in both directions.
    const slowRoad = (from, to, ms) => {
      const open = new Set();
      const s = net.createServer((c) => { const u = net.connect(to, '127.0.0.1'); open.add(c); open.add(u); c.on('data', (d) => setTimeout(() => { if (!u.destroyed) u.write(d); }, ms)); u.on('data', (d) => setTimeout(() => { if (!c.destroyed) c.write(d); }, ms)); for (const [x, y] of [[c, u], [u, c]]) { x.on('error', () => y.destroy()); x.on('close', () => y.destroy()); } });
      s.listen(from, '127.0.0.1');
      return { stop: () => new Promise((res) => { for (const c of open) c.destroy(); s.close(res); }) };
    };
    const lossyPort = await freePort(), slowPort = await freePort();
    const lossy = startBroker(lossyPort);
    let k = 0;
    lossy.broker.authorizeForward = (client, packet) => (packet.topic.startsWith(W.MQTT_TOPIC) && k++ % 2 === 1 ? null : packet);        // every other message is lost
    const road = slowRoad(slowPort, mqtt2Port, 200);
    await sleep(200);
    const LOSSY = { kind: 'mqtt', url: 'ws://127.0.0.1:' + lossyPort + '/mqtt' }, SLOW = { kind: 'mqtt', url: 'ws://127.0.0.1:' + slowPort + '/mqtt' };
    const secret = newSecret();
    const A = end([LOSSY, SLOW], 'computer', secret), B = end([LOSSY, SLOW], 'phone', secret);
    await until(() => A.wire.lines.every((l) => l.up) && B.wire.lines.every((l) => l.up), 6000);
    for (let i = 0; i < 20; i++) { B.wire.send('CANDIDATE', A.id, { sid: 's', i }); await sleep(15); }
    await until(() => A.got.length >= 20, 5000);
    await sleep(700);
    const order = A.got.map((m) => m.p.i);
    check('with one service losing every other message and another running late, every message arrives, once', A.got.length === 20 && new Set(order).size === 20, order.length + ' handled, in the order ' + order.join(' '));
    check('some of them out of step, which is why "newer than the last one" would not do', order.some((v, i) => i > 0 && v < order[i - 1]));
    shut(A, B);
    await road.stop(); await lossy.stop();
  }

  /* ---- a broker that wants a name and password ---- */
  {
    const authPort = await freePort();
    const guarded = startBroker(authPort);
    guarded.broker.authenticate = (client, username, password, done) => done(null, username === 'public' && !!password && password.toString() === 'public');
    await sleep(200);
    const url = 'ws://127.0.0.1:' + authPort + '/mqtt', secret = newSecret();
    const A = end([{ kind: 'mqtt', url, user: 'public', pass: 'public' }], 'computer', secret), B = end([{ kind: 'mqtt', url, user: 'public', pass: 'public' }], 'phone', secret);
    const up = await until(() => A.wire.ready && B.wire.ready, 4000);
    await B.wire.send('OFFER', A.id, { sid: 's1' });
    const there = await until(() => A.got.length > 0, 2000);
    check('a broker that asks for a name and password is signed in to', up >= 0 && there >= 0, 'up in ' + up + ' ms');
    const C = end([{ kind: 'mqtt', url }], 'phone', secret);
    await until(() => /turned down/.test(C.wire.lines[0].why), 4000);
    check('and without them, the line says it was turned down', /turned down/.test(C.wire.lines[0].why) && !C.wire.ready, C.wire.lines[0].why);
    shut(A, B, C);
    await guarded.stop();
  }

  /* ---- a message that is not numbered, as version 0.2.0 sent them, is not acted on ---- */
  {
    const secret = newSecret(), key = await W.Seal.key(secret);
    const A = end([PEER, MQTT], 'computer', secret);
    await until(() => A.wire.lines.every((l) => l.up), 4000);
    const oldId = 'gp-' + W.randomChars(12);
    const ws = new WebSocket('ws://127.0.0.1:' + peerPort + '/peerjs?key=peerjs&id=' + oldId + '&token=t1&version=1.5.4');
    await new Promise((res) => { ws.onopen = res; });
    ws.send(JSON.stringify({ type: 'OFFER', dst: A.id, payload: await W.Seal.close(key, { sid: 'old1', sdp: { type: 'offer', sdp: 'x' } }) }));
    b1.broker.publish({ topic: W.MQTT_TOPIC + A.id, payload: Buffer.from(JSON.stringify({ t: 'OFFER', s: oldId, p: await W.Seal.close(key, { sid: 'old2' }) })), qos: 0 }, () => {});
    await sleep(500);
    check('a sealed message without a number is ignored, whichever way it comes', A.got.length === 0, A.got.length + ' handled');
    ws.close();
    shut(A);
  }
} catch (e) {
  problems.push('threw: ' + (e && e.stack ? e.stack : e));
  console.log('FAIL threw', e);
}
await sleep(200);
console.log(problems.length ? '\n' + problems.length + ' problem(s):\n  ' + problems.join('\n  ') : '\nall good');
process.exit(problems.length ? 1 : 0);
