/* Gait Tracker app, wire: the pairing services.
   A phone and a computer that share the code on the computer's screen pass each other a few short
   set-up messages to find one another. Those go through public services run by other people, so:
   - every message is sealed with the secret that only the code carries: a service cannot read or
     alter one, and a message that was not sealed with that secret is ignored;
   - several independent services are used at the same time, so that one that is down, slow, or
     blocked on somebody's network does not stop the pairing, and a message that one of them loses
     still arrives by another.
   Nothing here touches the page: the same code is run from the command line by
   test/services.mjs to check the real services. */

/* Public MQTT brokers, each run by a different organisation and open to anyone: passing short
   messages between clients is what they are for. Everything on them can be read by anybody, which
   is why every message is sealed. The last one answers on the standard port for secure web traffic
   (443), for networks that close the others; it is in a shared space that anyone may sign in to
   with the name and password shown.
   Not here: the public PeerJS server (0.peerjs.com), which version 0.2.0 relied on. It passes on
   only messages in the PeerJS library's own format and hangs up on anything else, sealed messages
   included, so a phone never got through. A PeerJS server of your own does pass them
   ({ kind: 'peer', host, port, path, secure }). */
const PAIRING_SERVICES = [
  { kind: 'mqtt', url: 'wss://test.mosquitto.org:8081/mqtt' },
  { kind: 'mqtt', url: 'wss://broker.hivemq.com:8884/mqtt' },
  { kind: 'mqtt', url: 'wss://broker.emqx.io:8084/mqtt' },
  { kind: 'mqtt', url: 'wss://public.cloud.shiftr.io:443', user: 'public', pass: 'public' },
];
const MQTT_TOPIC = 'gaittracker/1/';
const WIRE_TIMES = { connect: 12000, resend: 20000 };

const randomChars = (n) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a, (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join(''); };
function b64u(bytes) { let s = ''; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function unb64u(text) { const s = atob(text.replace(/-/g, '+').replace(/_/g, '/')); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; }

/* Sealing: AES-GCM with the 128-bit secret from the code. A message that was not sealed with the
   same secret fails to open and is ignored. */
const Seal = {
  key: (secret) => crypto.subtle.importKey('raw', unb64u(secret), 'AES-GCM', false, ['encrypt', 'decrypt']),
  async close(key, obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
    return { iv: b64u(iv), box: b64u(new Uint8Array(box)) };
  },
  async open(key, p) {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(p.iv) }, key, unb64u(p.box));
    return JSON.parse(new TextDecoder().decode(plain));
  },
};

/* A line is one connection to one pairing service, kept open and reopened whenever it drops.
   It calls up() once messages can pass, down(why) each time an attempt fails or the connection
   drops, refused(why) when the service will not have this id at all, and frame(type, src, payload)
   for each message addressed to this id (payload is null for a service's own notices).
   send(type, dst, payload) says whether the message went out. */

/* A line through a PeerJS server: the server knows each client by its id and passes a message on
   to the id it is addressed to. */
function PeerLine(svc, id, token, on, times) {
  let ws = null, beat = 0, shut = false, tries = 0, timer = 0, slow = 0, why = '';
  const url = (svc.secure === false ? 'ws' : 'wss') + '://' + svc.host + ':' + (svc.port || 443) + (svc.path || '/').replace(/\/?$/, '/') +
    'peerjs?key=' + encodeURIComponent(svc.key || 'peerjs') + '&id=' + id + '&token=' + token + '&version=1.5.4';
  const raw = (m) => { try { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(m)); return true; } } catch (e) { /* closing under us */ } return false; };
  const retry = () => { clearTimeout(timer); tries++; timer = setTimeout(connect, Math.min(8000, 700 * tries)); };
  function connect() {
    if (shut) return;
    let sock, opened = false, grace = 0, said = '';
    const gone = (reason) => {        // this attempt is over: closed, turned down, or too slow to answer
      if (ws !== sock) return;
      ws = null;
      clearTimeout(grace); clearTimeout(slow); clearInterval(beat);
      const because = said || reason;
      try { sock.close(); } catch (e) { /* already closed */ }
      if (shut) return;
      why = because;
      on.down(why); retry();
    };
    try { sock = ws = new WebSocket(url); } catch (e) { ws = null; why = 'cannot open a connection'; on.down(why); retry(); return; }
    clearTimeout(slow);
    slow = setTimeout(() => gone('no answer'), times.connect);
    const up = () => { if (opened || ws !== sock || shut) return; opened = true; tries = 0; why = ''; on.up(); };
    // The service greets a new client with OPEN, but says nothing when it re-attaches one it still
    // remembers (same id and token, after a dropped connection). A socket that stays open is up.
    sock.onopen = () => { if (ws !== sock) return; clearTimeout(slow); clearInterval(beat); beat = setInterval(() => raw({ type: 'HEARTBEAT' }), 5000); grace = setTimeout(up, 1500); };
    sock.onmessage = (ev) => {
      if (ws !== sock) return;
      let m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.type === 'OPEN') up();
      else if (m.type === 'ID-TAKEN') { shut = true; clearTimeout(grace); clearTimeout(slow); clearInterval(beat); why = 'id taken'; on.refused('taken'); }
      else if (m.type === 'ERROR') { clearTimeout(grace); said = 'turned down' + (m.payload && m.payload.msg ? ': ' + String(m.payload.msg).slice(0, 120) : ''); }
      else if (m.payload && m.payload.box) on.frame(m.type, m.src, m.payload);
      else if (m.type === 'EXPIRE' || m.type === 'LEAVE') on.frame(m.type, m.src, null);
    };
    sock.onclose = (ev) => gone('closed' + (ev && ev.code ? ' (' + ev.code + ')' : ''));
    // A browser follows an error with a close; the command line's own WebSocket does not always.
    sock.onerror = (ev) => { if (!said && ev && ev.message) said = String(ev.message).slice(0, 120); setTimeout(() => gone('failed'), 0); };
  }
  connect();
  return {
    kind: 'peer', name: svc.host,
    get ready() { return !!ws && ws.readyState === 1; },
    get why() { return why; },
    send: (type, dst, payload) => raw({ type, dst, payload }),
    close() { shut = true; clearInterval(beat); clearTimeout(timer); clearTimeout(slow); const s = ws; ws = null; try { if (s) s.close(); } catch (e) { /* already closed */ } },
  };
}

/* The few pieces of MQTT 3.1.1 that a line needs: connect, listen on one topic, publish, keep alive. */
const MQ = {
  str(s) { const b = new TextEncoder().encode(s); const out = new Uint8Array(2 + b.length); out[0] = b.length >> 8; out[1] = b.length & 255; out.set(b, 2); return out; },
  join(parts) { let n = 0; for (const p of parts) n += p.length; const out = new Uint8Array(n); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; },
  packet(first, parts) {
    const body = MQ.join(parts), len = [];
    let n = body.length;
    do { let d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; len.push(d); } while (n > 0);
    return MQ.join([Uint8Array.of(first), Uint8Array.from(len), body]);
  },
  /** Level 4 (MQTT 3.1.1), a clean session, and a name and password where the broker asks for them. */
  connect: (client, keepAlive, user, pass) => MQ.packet(0x10, [MQ.str('MQTT'), Uint8Array.of(4, 2 | (user ? 0x80 : 0) | (user && pass ? 0x40 : 0), keepAlive >> 8, keepAlive & 255), MQ.str(client)]
    .concat(user ? [MQ.str(user)] : [], user && pass ? [MQ.str(pass)] : [])),
  subscribe: (packetId, topic) => MQ.packet(0x82, [Uint8Array.of(packetId >> 8, packetId & 255), MQ.str(topic), Uint8Array.of(0)]),
  publish: (topic, bytes) => MQ.packet(0x30, [MQ.str(topic), bytes]),
  PING: Uint8Array.of(0xC0, 0),
  BYE: Uint8Array.of(0xE0, 0),
  /** Takes bytes as they arrive and calls each(type, flags, body) once for every whole packet. */
  reader(each) {
    let buf = new Uint8Array(0);
    return (chunk) => {
      const add = new Uint8Array(chunk);
      buf = buf.length ? MQ.join([buf, add]) : add;
      for (;;) {
        if (buf.length < 2) return;
        let len = 0, mult = 1, at = 1, more = true;
        while (more) {
          if (at > 4) throw new Error('not MQTT');
          if (at >= buf.length) return;                 // the length itself has not all arrived
          const d = buf[at++];
          len += (d & 127) * mult; mult *= 128; more = (d & 128) !== 0;
        }
        if (buf.length < at + len) return;
        each(buf[0] >> 4, buf[0] & 15, buf.subarray(at, at + len));
        buf = buf.slice(at + len);
      }
    };
  },
};

/* A line through an MQTT broker, over a WebSocket: each client listens on a topic named after its
   own id, and a message for someone is published to theirs. Anyone may listen in on a public
   broker, which is why every message is sealed, and why the receiving end checks who it is from. */
function MqttLine(svc, id, on, times) {
  let ws = null, shut = false, tries = 0, timer = 0, slow = 0, beat = 0, live = false, last = 0, why = '';
  const mine = MQTT_TOPIC + id, text = new TextDecoder();
  const retry = () => { clearTimeout(timer); tries++; timer = setTimeout(connect, Math.min(15000, 800 * tries)); };
  function connect() {
    if (shut) return;
    let sock, said = '';
    const gone = (reason) => {
      if (ws !== sock) return;
      ws = null; live = false;
      clearTimeout(slow); clearInterval(beat);
      const because = said || reason;
      try { sock.close(); } catch (e) { /* already closed */ }
      if (shut) return;
      why = because;
      on.down(why); retry();
    };
    try { sock = ws = new WebSocket(svc.url, 'mqtt'); } catch (e) { ws = null; why = 'cannot open a connection'; on.down(why); retry(); return; }
    sock.binaryType = 'arraybuffer';
    clearTimeout(slow);
    slow = setTimeout(() => gone('no answer'), times.connect);      // not listening on its topic in time: start again
    const read = MQ.reader((type, flags, body) => {
      last = Date.now();
      if (type === 2) {                                             // the broker's answer to connect
        if (body[1] !== 0) { said = 'turned down (' + body[1] + ')'; return gone(''); }
        sock.send(MQ.subscribe(1, mine));
      } else if (type === 9) {                                      // its answer to listening on the topic
        if (body[2] === 0x80) { said = 'may not listen'; return gone(''); }
        clearTimeout(slow); clearInterval(beat);
        beat = setInterval(() => { if (Date.now() - last > 50000) gone('went quiet'); else { try { sock.send(MQ.PING); } catch (e) { gone('closed'); } } }, 20000);
        live = true; tries = 0; why = '';
        on.up();
      } else if (type === 3) {                                      // a message
        const n = (body[0] << 8) | body[1], skip = (flags >> 1) & 3 ? 2 : 0;
        if (text.decode(body.subarray(2, 2 + n)) !== mine) return;
        let m;
        try { m = JSON.parse(text.decode(body.subarray(2 + n + skip))); } catch (e) { return; }
        if (m && typeof m.t === 'string' && typeof m.s === 'string' && m.p && m.p.box) on.frame(m.t, m.s, m.p);
      }
    });
    sock.onopen = () => { if (ws !== sock) return; try { sock.send(MQ.connect('gt' + randomChars(20), 45, svc.user, svc.pass)); } catch (e) { gone('closed'); } };
    sock.onmessage = (ev) => { if (ws !== sock || typeof ev.data === 'string') return; try { read(ev.data); } catch (e) { said = 'unexpected answer'; gone(''); } };
    sock.onclose = (ev) => gone('closed' + (ev && ev.code ? ' (' + ev.code + ')' : ''));
    // A browser follows an error with a close; the command line's own WebSocket does not always.
    sock.onerror = (ev) => { if (!said && ev && ev.message) said = String(ev.message).slice(0, 120); setTimeout(() => gone('failed'), 0); };
  }
  connect();
  return {
    kind: 'mqtt', name: svc.url.replace(/^wss?:\/\//, '').replace(/[:/].*$/, ''),
    get ready() { return live && !!ws && ws.readyState === 1; },
    get why() { return why; },
    send(type, dst, payload) {
      try { if (live && ws && ws.readyState === 1) { ws.send(MQ.publish(MQTT_TOPIC + dst, new TextEncoder().encode(JSON.stringify({ t: type, s: id, p: payload })))); return true; } } catch (e) { /* closing under us */ }
      return false;
    },
    close() { shut = true; clearTimeout(timer); clearTimeout(slow); clearInterval(beat); const s = ws; ws = null; live = false; try { if (s) { if (s.readyState === 1) s.send(MQ.BYE); s.close(); } } catch (e) { /* already closed */ } },
  };
}

/**
 * The wire: every pairing service at once, as one line to the other device.
 * A message is numbered, sealed, and sent along each service that is up; the other end handles the
 * first copy to arrive and drops the rest. Messages are handled one at a time, in the order their
 * first copies arrive.
 * on.up(): a first service can be used. on.down(): none can. on.refused('taken'): this id is in use
 * elsewhere. on.message(type, src, obj). on.heard(src, n): the highest message number handled from it.
 * opt.heard: { id: n } from an earlier wire with the same id, so that old messages stay old.
 */
function Wire(services, id, token, secret, on, opt) {
  const times = Object.assign({}, WIRE_TIMES, opt && opt.times);
  const keyP = Seal.key(secret);
  // For each sender, the numbers of the messages handled so far. Services lose messages and deliver
  // them out of step with one another, so "newer than the last one" is not enough: a message is
  // handled if its own number has not been seen. Below the floor, everything counts as seen.
  const heard = new Map();
  for (const [who, max] of Object.entries((opt && opt.heard) || {})) heard.set(who, { floor: max, max, seen: new Set() });
  const recent = [];                      // what was sent in the last few seconds, for a service that comes up late
  const lines = [], failed = services.map(() => false);
  let shut = false, isUp = false, n = Date.now() * 1024;
  let inbox = Promise.resolve(), outbox = Promise.resolve();
  const anyReady = () => lines.some((l) => l && l.ready);

  function receive(line, type, src, payload) {
    if (shut) return;
    if (!payload) {
      // A PeerJS server's own word that the other id is not connected to it. That only settles
      // the matter when no other service is in use: the other device may be on one of those.
      inbox = inbox.then(() => { if (!shut && lines.filter((l) => l.ready).length <= 1) return on.message(type, src, {}); return undefined; }).catch(() => {});
      return;
    }
    inbox = inbox.then(async () => {
      const p = await Seal.open(await keyP, payload);        // fails unless sealed with this code's secret
      if (shut) return undefined;
      if (typeof p.n !== 'number' || p.from !== src || p.as !== type) return undefined;      // not numbered, or relabelled on the way
      let h = heard.get(src);
      if (!h) heard.set(src, h = { floor: 0, max: 0, seen: new Set() });
      // A second copy by another route, or an old message that somebody is sending again.
      if (!(p.n > h.floor) || h.seen.has(p.n)) return undefined;
      h.seen.add(p.n);
      if (p.n > h.max) { h.max = p.n; if (on.heard) on.heard(src, h.max); }
      if (h.seen.size > 512) { const cut = h.max - 256; for (const v of h.seen) if (v < cut) h.seen.delete(v); h.floor = Math.max(h.floor, cut - 1); }
      return on.message(type, src, p);
    }).catch(() => {});
  }

  services.forEach((svc, i) => {
    const hooks = {
      up() {
        if (shut) return;
        failed[i] = false;
        // What this service missed while it was down goes out now, so the other device is reached
        // by whichever service the two have in common, without waiting for the next attempt.
        const now = Date.now();
        for (const f of recent) if (now - f.at < times.resend && !f.via.has(i) && lines[i].send(f.type, f.dst, f.payload)) f.via.add(i);
        if (!isUp) { isUp = true; on.up(); }
      },
      down() {
        if (shut) return;
        failed[i] = true;
        if (anyReady()) return;
        if (isUp || failed.every(Boolean)) { isUp = false; on.down(); }
      },
      refused(why) { if (shut) return; shut = true; for (const l of lines) if (l) l.close(); on.refused(why); },
      frame(type, src, payload) { receive(lines[i], type, src, payload); },
    };
    lines[i] = svc.kind === 'mqtt' ? MqttLine(svc, id, hooks, times) : PeerLine(svc, id, token, hooks, times);
  });

  return {
    get ready() { return !shut && anyReady(); },
    /** For a look under the bonnet: each service, whether it is up, and why not. */
    get lines() { return lines.map((l) => ({ name: l.name, kind: l.kind, up: l.ready, why: l.why })); },
    send(type, dst, obj) {
      if (shut) return Promise.resolve(false);
      outbox = outbox.then(async () => {
        const payload = await Seal.close(await keyP, Object.assign({}, obj, { from: id, as: type, n: ++n }));
        const now = Date.now(), f = { at: now, type, dst, payload, via: new Set() };
        // A new offer or answer starts a conversation afresh: what came before it is not worth repeating.
        if (type === 'OFFER' || type === 'ANSWER') recent.length = 0;
        while (recent.length && (now - recent[0].at > times.resend || recent.length >= 80)) recent.shift();
        recent.push(f);
        lines.forEach((l, i) => { if (l.ready && l.send(type, dst, payload)) f.via.add(i); });
        return f.via.size > 0;
      }).catch(() => false);
      return outbox;
    },
    /** Nothing more is taken in or passed up from here on; what is already on its way out goes first. */
    close() { if (shut) return; shut = true; outbox.then(() => { for (const l of lines) l.close(); }); },
  };
}
