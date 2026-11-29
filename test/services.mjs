// The real pairing services, checked from wherever this is run. For each one, stand-ins for a
// computer and a phone find each other through it with the app's own code (src/wire.js) and pass
// a sealed message the size of a real one each way. Then the same with all of them at once.
// Needs Node 22 or later, and the internet.
//   node test/services.mjs                 fails unless at least two services work
//   node test/services.mjs --need=0        report only
//   node test/services.mjs --also=wss://host:port/path,...   try other MQTT brokers as well
import fs from 'node:fs';
const W = new Function('"use strict";' + fs.readFileSync(new URL('../src/wire.js', import.meta.url), 'utf8') + '\nreturn { Wire, randomChars, b64u, PAIRING_SERVICES };')();
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true]; }));
const need = args.need === undefined ? 2 : +args.need;
const extra = typeof args.also === 'string' ? args.also.split(',').filter(Boolean).map((url) => ({ kind: 'mqtt', url })) : [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, step = 25) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return Date.now() - t0; await sleep(step); } return -1; };
const nameOf = (s) => (s.kind === 'mqtt' ? s.url.replace(/^wss?:\/\//, '') : s.host + ':' + (s.port || 443) + ' (PeerJS)');
// A real offer or answer is about 6,000 characters before it is sealed; a phone's can be twice that.
const BIG = 'v=0\r\n' + 'a=candidate:1 1 udp 2122260223 192.168.1.23 54321 typ host generation 0\r\n'.repeat(125);

function end(services, role, secret) {
  const me = { id: (role === 'computer' ? 'gt-' : 'gp-') + W.randomChars(12), got: [] };
  me.wire = W.Wire(services, me.id, W.randomChars(12), secret, { up() {}, down() {}, refused: (why) => { me.refused = why; }, message: (type, src, p) => me.got.push({ type, src, p }) });
  return me;
}
async function trial(services, settle) {
  const secret = W.b64u(crypto.getRandomValues(new Uint8Array(16)));
  const A = end(services, 'computer', secret), B = end(services, 'phone', secret);
  const out = { ok: false };
  try {
    out.up = await until(() => A.wire.ready && B.wire.ready, 20000);
    if (settle) await until(() => [A, B].every((e) => e.wire.lines.every((l) => l.up || l.why)), 15000);     // every service either up or known to have failed
    out.lines = { computer: A.wire.lines, phone: B.wire.lines };
    if (out.up < 0) { out.why = 'could not connect (computer: ' + A.wire.lines.map((l) => l.why || (l.up ? 'up' : 'no answer yet')).join('; ') + ' / phone: ' + B.wire.lines.map((l) => l.why || (l.up ? 'up' : 'no answer yet')).join('; ') + ')'; return out; }
    await B.wire.send('OFFER', A.id, { sid: 's1', sdp: { type: 'offer', sdp: BIG } });
    out.there = await until(() => A.got.length > 0, 10000);
    if (out.there < 0) { out.why = 'connected, but a message from the phone never reached the computer'; return out; }
    await A.wire.send('ANSWER', B.id, { sid: 's1', sdp: { type: 'answer', sdp: BIG } });
    out.back = await until(() => B.got.length > 0, 10000);
    if (out.back < 0) { out.why = 'connected, but the computer’s reply never reached the phone'; return out; }
    // Then what follows in the app: a short message each way with any addresses found late.
    await sleep(250);
    await B.wire.send('CANDIDATE', A.id, { sid: 's1', candidates: [{ candidate: 'late-from-phone' }] });
    await A.wire.send('CANDIDATE', B.id, { sid: 's1', candidates: [{ candidate: 'late-from-computer' }] });
    out.late = await until(() => A.got.length > 1 && B.got.length > 1, 6000);
    await sleep(1500);                                   // time for second copies to turn up, if any are let through
    const intact = A.got[0].type === 'OFFER' && A.got[0].src === B.id && A.got[0].p.sdp.sdp === BIG && B.got[0].type === 'ANSWER' && B.got[0].src === A.id && B.got[0].p.sdp.sdp === BIG;
    out.copies = [A.got.length, B.got.length];
    if (!intact) out.why = 'a message arrived changed';
    else if (out.late < 0) out.why = 'the offer and answer arrived, but a short message sent a moment later was lost (' + out.copies.join(' and ') + ' of 2 arrived)';
    else if (A.got.length !== 2 || B.got.length !== 2) out.why = 'a message was handled more than once (' + out.copies.join(' and ') + ' times for 2 messages)';
    else out.ok = true;
    return out;
  } finally { A.wire.close(); B.wire.close(); await sleep(150); }
}

const rows = [];
const list = W.PAIRING_SERVICES.concat(extra);
console.log('Pairing services, one at a time:');
for (const svc of list) {
  const r = await trial([svc]);
  const builtIn = W.PAIRING_SERVICES.includes(svc);
  rows.push({ name: nameOf(svc), builtIn, r });
  console.log((r.ok ? 'ok    ' : 'FAIL  ') + nameOf(svc).padEnd(38) + (builtIn ? '' : '(not in the app) ') + (r.ok ? 'connected in ' + r.up + ' ms; a message there in ' + r.there + ' ms and back in ' + r.back + ' ms' : r.why));
}
console.log('\nAll of the app’s services at once:');
const all = await trial(W.PAIRING_SERVICES, true);
const upCount = (side) => (all.lines ? all.lines[side].filter((l) => l.up).length : 0);
console.log((all.ok ? 'ok    ' : 'FAIL  ') + (all.ok ? 'paired in ' + all.up + ' ms with ' + upCount('computer') + ' of ' + W.PAIRING_SERVICES.length + ' services up on the computer and ' + upCount('phone') + ' on the phone; each message handled once' : all.why));

const working = rows.filter((x) => x.builtIn && x.r.ok).length;
const verdict = working + ' of ' + W.PAIRING_SERVICES.length + ' pairing services work from here' + (all.ok ? ', and together they pair' : ', but together they do NOT pair: ' + all.why);
console.log('\n' + verdict);
if (process.env.GITHUB_ACTIONS) {
  for (const x of rows) if (!x.r.ok) console.log('::warning title=Pairing service ' + (x.builtIn ? 'not working' : 'candidate not working') + '::' + x.name + ': ' + x.r.why);
  console.log('::notice title=Pairing services::' + verdict);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### Pairing services\n\n| Service | In the app | Result |\n|---|---|---|\n' +
      rows.map((x) => '| ' + x.name + ' | ' + (x.builtIn ? 'yes' : 'no') + ' | ' + (x.r.ok ? 'works: connected in ' + x.r.up + ' ms, a message there in ' + x.r.there + ' ms and back in ' + x.r.back + ' ms' : '**failed**: ' + x.r.why) + ' |').join('\n') + '\n\n' + verdict + '\n');
  }
}
process.exit(working >= need && (all.ok || need === 0) ? 0 : 1);
