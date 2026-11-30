/* Gait Tracker app, link: a phone as a wireless camera.
   The phone opens this same page in "camera mode" and sends its live picture straight to the
   computer over an encrypted direct connection (WebRTC). To find each other, the two devices pass
   a few set-up messages through public pairing services. Those messages are sealed with a key
   that only the code on the computer's screen carries, so a service cannot read or alter them. */

/* Where the two devices pass those messages: several public services at once (src/wire.js), so
   that one being down or blocked does not matter. A page can be given its own list instead
   (CONFIG.services), or a single PeerJS server of its own (CONFIG.signal: host, port, path, secure). */
const SERVICES = Array.isArray(CONFIG.services) && CONFIG.services.length ? CONFIG.services
  : CONFIG.signal && CONFIG.signal.host ? [Object.assign({ kind: 'peer', port: 443, path: '/', key: 'peerjs', secure: true }, CONFIG.signal)]
  : PAIRING_SERVICES;
const ICE_SERVERS = CONFIG.iceServers || [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const STATION_KEY = 'gait-tracker/station';
/* The desktop app is not on a web address of its own, and a phone can only open a web address. It
   names the web copy of this page (CONFIG.phonePage, an https address) for phones to open instead. */
const PHONE_PAGE = typeof CONFIG.phonePage === 'string' && /^https:\/\/[^\s#]+$/.test(CONFIG.phonePage) ? CONFIG.phonePage : '';
const LINK_TIMES = Object.assign({ retry: 3000, giveUp: 3 * 60000, standby: 2 * 3600000, gather: 800 }, CONFIG.linkTimes || {});
const RETRY_MS = LINK_TIMES.retry;        // phone: pause between attempts to reach the computer
const GIVE_UP_MS = LINK_TIMES.giveUp;     // phone: stop trying after this long without the computer
const STANDBY_MS = LINK_TIMES.standby;    // phone: how long to stay on call after the computer closes its camera
const GATHER_MS = LINK_TIMES.gather;      // how long an offer or answer waits for the device's own network addresses, so that they travel inside it
const WIRE_OPT = CONFIG.wireTimes ? { times: CONFIG.wireTimes } : {};

/* The pairing services are public and drop messages that come too fast, so as few as possible are
   sent: a device's network addresses travel inside its offer or answer when they are found in time,
   and any found later follow together, a few at a time, instead of one message each. */
const gathered = (pc, ms) => new Promise((resolve) => {
  if (pc.iceGatheringState === 'complete') { resolve(); return; }
  const done = () => { clearTimeout(t); pc.removeEventListener('icegatheringstatechange', check); resolve(); };
  const check = () => { if (pc.iceGatheringState === 'complete') done(); };
  const t = setTimeout(done, ms);
  pc.addEventListener('icegatheringstatechange', check);
});
function lateAddresses(send) {
  let list = [], t = 0;
  return {
    add(c) { list.push(c); if (!t) t = setTimeout(() => { t = 0; const go = list; list = []; send(go); }, 200); },
    stop() { clearTimeout(t); t = 0; list = []; },
  };
}
const addressesIn = (p) => (Array.isArray(p.candidates) ? p.candidates : p.candidate ? [p.candidate] : []);

/* The computer's pairing details live for as long as this browser tab does: a reload keeps the same
   code, closing the tab retires it. */
function stationCard(renew) {
  const fresh = () => ({ id: 'gt-' + randomChars(12), token: randomChars(12), secret: b64u(crypto.getRandomValues(new Uint8Array(16))), phone: '', heard: {} });
  try {
    const have = renew ? null : JSON.parse(sessionStorage.getItem(STATION_KEY) || 'null');
    if (have && /^gt-[a-z0-9]{12}$/.test(have.id) && have.token && /^[\w-]{22}$/.test(have.secret)) {
      const heard = {};
      if (have.heard && typeof have.heard === 'object') for (const k of Object.keys(have.heard).slice(-6)) if (/^gp-[a-z0-9]{12}$/.test(k) && isNum(have.heard[k])) heard[k] = have.heard[k];
      have.heard = heard;
      return have;
    }
    const made = fresh();
    sessionStorage.setItem(STATION_KEY, JSON.stringify(made));
    return made;
  } catch (e) { return stationCard.memory && !renew ? stationCard.memory : (stationCard.memory = fresh()); }
}
const keepCard = (card) => { try { sessionStorage.setItem(STATION_KEY, JSON.stringify(card)); } catch (e) { /* kept in memory only */ } };
function rememberPhone(card, phone) { card.phone = phone; keepCard(card); }
/* The number of the last message handled from each phone. Kept with the card, so that after this page
   is reloaded a message from before is still recognised as old, whoever sends it again. */
function rememberHeard(card, phone, n) {
  const h = card.heard || (card.heard = {});
  delete h[phone]; h[phone] = n;                         // the most recent phone last
  const ids = Object.keys(h);
  if (ids.length > 6) delete h[ids[0]];
  keepCard(card);
}

const Link = {
  /** Why a phone cannot be used as the camera from here, or '' if it can. */
  blocker() {
    if (!PHONE_PAGE && !/^https?:$/.test(location.protocol)) return 'file';
    if (typeof RTCPeerConnection === 'undefined' || typeof WebSocket === 'undefined') return 'unsupported';
    if (!window.isSecureContext || !window.crypto || !crypto.subtle) return 'insecure';
    return '';
  },
  /**
   * Whether this device can reach the web at all, as opposed to the pairing services in particular:
   * it asks for this page again (the desktop app, for the web copy of it). The answer is kept for a
   * few seconds. Resolves to true or false.
   */
  online() {
    const now = Date.now();
    if (Link.net && now - Link.net.at < 8000) return Link.net.answer;
    const answer = navigator.onLine === false ? Promise.resolve(false)
      : fetch(PHONE_PAGE || location.href.split('#')[0], { method: 'HEAD', mode: 'no-cors', cache: 'no-store' }).then(() => true, () => false);
    Link.net = { at: now, answer };
    return answer;
  },
  /** The pairing details in a phone link: #cam=<id>.<secret> */
  parse(hash) { const m = /[#&]cam=(gt-[a-z0-9]{12})\.([\w-]{22})(?:&|$)/.exec(hash || ''); return m ? { id: m[1], secret: m[2] } : null; },

  /**
   * The computer's side: wait for a phone, accept its picture.
   * on.state(name, detail): opening | waiting | offline | refused | connecting | connected | stalled | failed | left
   * on.stream(mediaStream, [width, height] of the phone's camera picture), on.stats({ fps, w, h, route })
   * on.recording({ id, ok }), on.progress(id, fraction), on.clip({ id, blob }): footage recorded on the phone
   * on.level({ roll, pitch } or { none: true }): how the phone is held, by its own sensor. on.lens(): it switched camera
   */
  host(on, renew) {
    const card = stationCard(renew);
    let pc = null, peer = '', sid = '', early = [], ready = false, poll = 0, done = false, ring = 0, late = null;
    let chan = null, inbound = null;      // the side channel to the phone, and a recording on its way in
    const url = (PHONE_PAGE || location.href.split('#')[0]) + '#cam=' + card.id + '.' + card.secret;
    // What the phone says on the side channel: whether it is recording, then the recording itself in pieces.
    const fromPhone = (data) => {
      if (typeof data !== 'string') {
        if (!inbound) return;
        inbound.parts.push(data); inbound.got += data.byteLength;
        if (on.progress) on.progress(inbound.id, inbound.got / Math.max(1, inbound.size));
        return;
      }
      let m;
      try { m = JSON.parse(data); } catch (e) { return; }
      if (m.op === 'recording' && on.recording) on.recording(m);
      else if (m.op === 'level' && on.level) on.level(m);
      else if (m.op === 'lens' && on.lens) on.lens(m);
      else if (m.op === 'clip' && m.size > 0 && m.size < 2e9) inbound = { id: m.id, size: m.size, mime: String(m.mime || 'video/mp4'), parts: [], got: 0 };
      else if (m.op === 'clip-end' || m.op === 'clip-fail') {
        const c = inbound && inbound.id === m.id ? inbound : null;
        if (c) inbound = null;
        if (on.clip) on.clip({ id: m.id, blob: m.op === 'clip-end' && c && c.got === c.size ? new Blob(c.parts, { type: c.mime }) : null });
      }
    };
    // A phone that paired earlier in this tab is waiting to be called back: ring it for a while.
    const ringPhone = () => {
      clearInterval(ring);
      let rings = 0;
      const once = () => { if (done || pc || !card.phone || ++rings > 30) { clearInterval(ring); return; } if (wire.ready) wire.send('OFFER', card.phone, { ring: true }); };
      ring = setInterval(once, 4000);
      once();
    };
    const drop = () => {
      clearInterval(poll); poll = 0;
      if (pc) { pc.ontrack = pc.onicecandidate = pc.onconnectionstatechange = pc.ondatachannel = null; try { pc.close(); } catch (e) { /* already closed */ } }
      pc = null; early = []; ready = false; chan = null;
      if (late) late.stop();
      late = null;
      if (inbound) { const id = inbound.id; inbound = null; if (on.clip) on.clip({ id, blob: null }); }     // a recording cut off part-way
    };
    function watch(mine) {
      clearInterval(poll);
      poll = setInterval(async () => {
        if (pc !== mine) { clearInterval(poll); return; }
        try {
          const rep = await mine.getStats(), by = {};
          let inb = null, pairId = null;
          rep.forEach((r) => { by[r.id] = r; if (r.type === 'inbound-rtp' && (r.kind === 'video' || r.mediaType === 'video')) inb = r; if (r.type === 'transport' && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId; });
          if (!pairId) rep.forEach((r) => { if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pairId = r.id; });
          const cp = pairId && by[pairId], kinds = cp ? [by[cp.localCandidateId], by[cp.remoteCandidateId]].map((c) => c && c.candidateType) : [];
          on.stats({ fps: inb && inb.framesPerSecond, w: inb && inb.frameWidth, h: inb && inb.frameHeight, route: kinds.includes('relay') ? 'relay' : kinds.includes('srflx') ? 'internet' : 'local' });
        } catch (e) { /* statistics are optional */ }
      }, 1000);
    }
    async function accept(src, p) {
      const old = peer;
      drop();
      if (old && old !== src) wire.send('LEAVE', old, { why: 'replaced' });
      peer = src; sid = p.sid;
      rememberPhone(card, src);
      const mine = pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      // This computer's own addresses: those found before the answer goes out are inside it.
      const after = late = lateAddresses((list) => { if (pc === mine) wire.send('CANDIDATE', src, { sid: p.sid, candidates: list }); });
      let answered = false;
      mine.onicecandidate = (e) => { if (e.candidate && answered && pc === mine) after.add(e.candidate.toJSON()); };
      mine.ontrack = (e) => { if (pc === mine) on.stream(e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track]), Array.isArray(p.size) ? p.size : null); };
      mine.ondatachannel = (e) => { if (pc !== mine) return; chan = e.channel; chan.binaryType = 'arraybuffer'; chan.onmessage = (ev) => { if (pc === mine) fromPhone(ev.data); }; };
      mine.onconnectionstatechange = () => {
        if (pc !== mine) return;
        const s = mine.connectionState;
        if (s === 'connected') { on.state('connected'); watch(mine); }
        else if (s === 'disconnected') on.state('stalled');
        else if (s === 'failed') { drop(); on.state('failed'); }
      };
      on.state('connecting');
      try {
        await mine.setRemoteDescription(p.sdp);
        ready = true;
        await mine.setLocalDescription(await mine.createAnswer());
        await gathered(mine, GATHER_MS);
        if (pc !== mine) return;
        const sdp = mine.localDescription.toJSON();
        answered = true;
        await wire.send('ANSWER', src, { sid: p.sid, sdp });
        for (const c of early) mine.addIceCandidate(c).catch(() => {});
        early = [];
      } catch (e) { if (pc === mine) { drop(); on.state('failed'); } }
    }
    const wire = Wire(SERVICES, card.id, card.token, card.secret, {
      up: () => { if (!pc) { on.state('waiting'); ringPhone(); } },
      down: () => { if (!pc || pc.connectionState !== 'connected') on.state('offline'); },
      refused: (why) => on.state('refused', why),
      heard: (src, n) => rememberHeard(card, src, n),
      message: (type, src, p) => {
        if (type === 'OFFER' && p.sdp && p.sid) return accept(src, p);
        if (src !== peer) return undefined;
        if (type === 'CANDIDATE' && pc && p.sid === sid) { for (const c of addressesIn(p)) { if (ready) pc.addIceCandidate(c).catch(() => {}); else early.push(c); } }
        else if (type === 'LEAVE' && p.why) { drop(); peer = ''; rememberPhone(card, ''); on.state('left'); }
        return undefined;
      },
    }, Object.assign({ heard: card.heard }, WIRE_OPT));
    on.state('opening');
    return {
      url,
      get connected() { return !!pc && pc.connectionState === 'connected'; },
      /** Whether a phone that paired earlier in this tab is there to be called back. */
      get known() { return !!card.phone; },
      /** Each pairing service, whether it is up, and why not. */
      get services() { return wire.lines; },
      /** Send the phone an instruction over the direct link; false if it could not be sent. */
      order(obj) { try { if (chan && chan.readyState === 'open') { chan.send(JSON.stringify(obj)); return true; } } catch (e) { /* the channel closed under us */ } return false; },
      close() {
        if (done) return;
        done = true;
        clearInterval(ring);
        const p = peer || card.phone;          // the phone that is connected, or the one being called back
        drop();
        if (p) wire.send('LEAVE', p, { why: 'closed' });
        wire.close();
      },
    };
  },

  /**
   * The phone's side: call the computer and send it the camera picture. getTrack() returns the
   * current camera track, or a promise of it: the camera is off between walks, and is switched on
   * again for a call.
   * on.state(name): opening | calling | nohost | connecting | connected | stalled | lost | offline | ended | replaced | gaveup | nocamera
   * on.order(obj): an instruction from the computer, such as { op: 'rec', on: true, id }
   */
  guest(target, getTrack, on) {
    const id = 'gp-' + randomChars(12);
    let pc = null, sid = '', sender = null, timer = 0, idle = 0, done = false, since = Date.now(), ready = false, early = [], wasUp = false, standby = false, chan = null, late = null, calls = 0;
    let passive = '';        // while on standby, what the phone is waiting as: 'ended', 'gaveup' or 'nocamera'
    let coming = 0;          // the call (by its number) that is waiting for the camera to come on, if one is
    const drop = () => {
      clearTimeout(timer);
      if (pc) { pc.onicecandidate = pc.onconnectionstatechange = null; try { pc.close(); } catch (e) { /* already closed */ } }
      pc = null; sender = null; ready = false; early = []; chan = null;
      if (late) late.stop();
      late = null;
    };
    const ended = () => { if (wasUp) { wasUp = false; since = Date.now(); } };
    // On standby (told to wait, given up, or unable to switch its camera on unasked) the phone stops
    // calling by itself. It can still be called back by the computer, or sent off again by a tap.
    // After a long wait it lets go of the line altogether.
    const rest = (state) => {
      standby = true; passive = state;
      calls++;                 // a call still waiting for its camera is called off
      on.state(state);
      clearTimeout(idle);
      idle = setTimeout(() => { if (done) return; done = true; drop(); wire.close(); on.state('gaveup'); }, STANDBY_MS);
    };
    const later = (ms) => {
      clearTimeout(timer);
      if (done || standby) return;
      if (Date.now() - since > GIVE_UP_MS) { drop(); rest('gaveup'); return; }
      timer = setTimeout(call, ms);
    };
    async function sharpen(s) {
      try { const p = s.getParameters(); if (!p.encodings || !p.encodings.length) p.encodings = [{}]; p.encodings[0].maxBitrate = 6000000; await s.setParameters(p); } catch (e) { /* the browser keeps its own limits */ }
    }
    async function call() {
      if (done) return;
      clearTimeout(idle);
      drop();
      if (!wire.ready) return;        // the line's own retry calls again when it is back
      const turn = coming = ++calls;
      let track = null;
      try { track = await getTrack(); } catch (e) { track = null; }
      if (coming === turn) coming = 0;
      if (done || turn !== calls) return;             // stopped, called off, or overtaken by another call, while the camera was coming on
      if (!track) { rest('nocamera'); return; }       // the phone wants a tap before its camera comes on: wait for that
      if (!wire.ready) return;
      const my = sid = randomChars(8);
      const mine = pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      try { track.contentHint = 'motion'; } catch (e) { /* a hint only */ }
      const shot = track.getSettings ? track.getSettings() : {};
      sender = mine.addTrack(track, new MediaStream([track]));
      // A side channel on the same direct link: the computer's instructions in, recorded footage out.
      const ch = chan = mine.createDataChannel('gait');
      ch.binaryType = 'arraybuffer';
      ch.onmessage = (e) => { if (pc !== mine || typeof e.data !== 'string' || !on.order) return; try { on.order(JSON.parse(e.data)); } catch (x) { /* not an instruction */ } };
      // The phone's own addresses: those found before the offer goes out are inside it.
      const after = late = lateAddresses((list) => { if (pc === mine) wire.send('CANDIDATE', target.id, { sid: my, candidates: list }); });
      let offered = false;
      mine.onicecandidate = (e) => { if (e.candidate && offered && pc === mine) after.add(e.candidate.toJSON()); };
      mine.onconnectionstatechange = () => {
        if (pc !== mine) return;
        const s = mine.connectionState;
        if (s === 'connected') { clearTimeout(timer); wasUp = true; since = Date.now(); on.state('connected'); sharpen(sender); }
        else if (s === 'disconnected') {
          on.state('stalled');
          clearTimeout(timer);
          timer = setTimeout(() => { if (pc === mine && mine.connectionState !== 'connected') { ended(); on.state('lost'); call(); } }, 7000);
        } else if (s === 'failed') { ended(); on.state('lost'); later(1500); }
      };
      try {
        await mine.setLocalDescription(await mine.createOffer());
        await gathered(mine, GATHER_MS);
        if (pc !== mine) return;
        const sdp = mine.localDescription.toJSON();
        offered = true;
        await wire.send('OFFER', target.id, { sid: my, sdp, size: [shot.width || 0, shot.height || 0] });
        if (pc !== mine) return;
        on.state('calling');
        timer = setTimeout(() => { if (pc === mine && mine.connectionState !== 'connected') { on.state('nohost'); later(RETRY_MS); } }, 12000);
      } catch (e) { if (pc === mine) { on.state('lost'); later(RETRY_MS); } }
    }
    const wire = Wire(SERVICES, id, randomChars(12), target.secret, {
      // Back on the line. A phone on standby says again what it is waiting for (it said "offline" meanwhile).
      up: () => { if (standby) on.state(passive); else if (!pc || pc.connectionState !== 'connected') call(); },
      down: () => { if (!pc || pc.connectionState !== 'connected') on.state('offline'); },
      refused: () => on.state('offline'),
      message: async (type, src, p) => {
        if (src !== target.id) return;
        if (type === 'OFFER' && p.ring) {
          if (standby && passive === 'nocamera') return;        // it has asked for a tap; calling again would not switch the camera on
          if (coming && coming === calls) return;               // its camera is coming on for a call already: that call answers this ring too
          standby = false; since = Date.now(); on.state('calling');
          // Not waited for: a camera can take seconds to come on (the phone may ask its owner first),
          // and what the computer says meanwhile, such as that it has closed again, must not queue behind that.
          call();
        }
        else if (type === 'ANSWER' && pc && p.sid === sid && p.sdp && !ready) {       // the first answer to a call is the one that counts
          const mine = pc;
          try {
            await mine.setRemoteDescription(p.sdp);
            if (pc !== mine) return;
            ready = true;
            for (const c of early) mine.addIceCandidate(c).catch(() => {});
            early = [];
            on.state('connecting');
            clearTimeout(timer);
            timer = setTimeout(() => { if (pc === mine && mine.connectionState !== 'connected') { on.state('lost'); later(500); } }, 20000);
          } catch (e) { if (pc === mine) later(RETRY_MS); }
        } else if (type === 'CANDIDATE' && pc && p.sid === sid) { for (const c of addressesIn(p)) { if (ready) pc.addIceCandidate(c).catch(() => {}); else early.push(c); } }
        else if (type === 'EXPIRE') { if (!standby && (!pc || pc.connectionState !== 'connected')) { on.state('nohost'); later(RETRY_MS); } }
        else if (type === 'LEAVE') {
          // Without a reason it comes from the pairing service (the computer's line dropped), not
          // from the computer. A picture that is still flowing is left alone.
          if (!p.why) { if (!standby && (!pc || pc.connectionState !== 'connected')) { on.state('nohost'); later(RETRY_MS); } return; }
          ended(); drop();
          if (p.why === 'replaced') { done = true; wire.close(); on.state('replaced'); }
          else if (p.why === 'closed') rest('ended');
          else { on.state('lost'); later(RETRY_MS); }
        }
      },
    }, WIRE_OPT);
    on.state('opening');
    return {
      get over() { return done; },
      get services() { return wire.lines; },
      retry() { if (done) return; standby = false; since = Date.now(); on.state('calling'); clearTimeout(timer); timer = setTimeout(call, 0); },
      swap(track) { return sender ? sender.replaceTrack(track) : Promise.resolve(); },
      /** Say something to the computer over the direct link. */
      tell(obj) { try { if (chan && chan.readyState === 'open') { chan.send(JSON.stringify(obj)); return true; } } catch (e) { /* the channel closed under us */ } return false; },
      /** Pass a finished recording to the computer, in small pieces, without flooding the link. */
      async sendClip(clipId, blob, progress) {
        const ch = chan, PIECE = 16384;
        if (!ch || ch.readyState !== 'open') return false;
        try {
          ch.send(JSON.stringify({ op: 'clip', id: clipId, size: blob.size, mime: blob.type }));
          ch.bufferedAmountLowThreshold = 1 << 20;
          for (let at = 0; at < blob.size; at += 1 << 20) {
            const buf = await blob.slice(at, at + (1 << 20)).arrayBuffer();
            for (let o = 0; o < buf.byteLength; o += PIECE) {
              if (ch !== chan || ch.readyState !== 'open') return false;
              if (ch.bufferedAmount > (4 << 20)) await new Promise((res) => { const go = () => { ch.removeEventListener('bufferedamountlow', go); clearTimeout(t); res(); }; const t = setTimeout(go, 3000); ch.addEventListener('bufferedamountlow', go); });
              ch.send(buf.slice(o, o + PIECE));
            }
            if (progress) progress(Math.min(1, (at + buf.byteLength) / blob.size));
          }
          ch.send(JSON.stringify({ op: 'clip-end', id: clipId }));
          return true;
        } catch (e) { return false; }
      },
      close() {
        clearTimeout(idle);
        if (done) { drop(); return; }
        done = true;
        drop();
        if (wire.ready) wire.send('LEAVE', target.id, { why: 'stopped' });
        wire.close();
      },
    };
  },
};

/* ------------------------------------------------------------------ footage: recording a stream as a video file */
/* A camera's own picture keeps one size, so it can go into the kind of file every player opens
   (H.264 in MP4). A picture arriving over the link changes size as the link sharpens or softens it,
   and that needs a file kind that allows it. Each list is tried in order. */
const FOOTAGE_STEADY = ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E01F', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
const FOOTAGE_SHIFTING = ['video/mp4;codecs=avc3.640028', 'video/mp4;codecs=avc3.42E01F', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
function startRecorder(stream, types, bitsPerSecond) {
  if (typeof MediaRecorder === 'undefined' || !stream) return null;
  let mime = '';
  for (const t of types) { try { if (MediaRecorder.isTypeSupported(t)) { mime = t; break; } } catch (e) { /* try the next */ } }
  try {
    const rec = new MediaRecorder(stream, Object.assign({ videoBitsPerSecond: bitsPerSecond || 5000000 }, mime ? { mimeType: mime } : {}));
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.start(1000);
    return { rec, chunks };
  } catch (e) { return null; }
}
/** Stop a recorder and hand back the finished video (or null if nothing was recorded). */
function endRecorder(r) {
  return new Promise((resolve) => {
    if (!r) { resolve(null); return; }
    let over = false;
    const done = () => { if (over) return; over = true; resolve(r.chunks.length ? new Blob(r.chunks, { type: (r.rec.mimeType || 'video/webm').split(';')[0] }) : null); };
    if (r.rec.state === 'inactive') { done(); return; }
    r.rec.onstop = () => setTimeout(done, 0);
    r.rec.onerror = done;
    try { r.rec.stop(); } catch (e) { done(); }
    setTimeout(done, 5000);
  });
}

/* ------------------------------------------------------------------ the code a phone scans */
function qrSvg(text, label) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount(), quiet = 4, size = n + quiet * 2;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += 'M' + (c + quiet) + ' ' + (r + quiet) + 'h1v1h-1z';
  return sv('svg', { viewBox: '0 0 ' + size + ' ' + size, role: 'img', 'aria-label': label, 'shape-rendering': 'crispEdges' },
    sv('rect', { width: size, height: size, fill: '#ffffff' }), sv('path', { d, fill: '#000000' }));
}

/* ------------------------------------------------------------------ the phone's screen in camera mode */
function initPhone(target) {
  document.body.classList.add('phone-cam');
  document.title = 'Gait Tracker camera';
  const view = $('#view-phone'), video = $('#p-video'), pill = $('#p-state'), card = $('#p-card'), bar = $('#p-bar'), errBox = $('#p-err'), hint = $('#p-hint'), again = $('#p-again');
  view.hidden = false;
  // resting: the camera is switched off on purpose, between walks. The page stays ready to be called back.
  // needed: whether it should be on right now. A camera takes a moment to come on, and may no longer be needed when it has.
  let stream = null, link = null, facing = 'environment', lock = null, resting = false, comingOn = null, needed = false;
  const WORDS = {
    opening: 'Getting ready to pair…',
    calling: 'Looking for the computer…',
    nohost: 'The computer is not answering yet. Keep its pairing code on the screen.',
    connecting: 'Computer found. Connecting…',
    connected: 'Sending the picture to the computer',
    stalled: 'Connection interrupted. Trying again…',
    lost: 'Connection lost. Trying again…',
    offline: 'No pairing service can be reached from this phone. Trying again…',
    nonet: 'This phone is offline. Check its Wi-Fi or mobile data. Trying again…',
    blocked: 'This phone is online, but something is stopping it from reaching the pairing services. Switch off any VPN or content blocker for this page, or try another network. Trying again…',
    ended: 'The camera is off. It comes back on when the computer records another walk. Keep this page open.',
    replaced: 'Another phone took over as the camera.',
    gaveup: 'The computer did not answer, so the camera is off. Scan the code on the computer again, or press Try again.',
    nocamera: 'The computer is ready for another walk. Press Turn the camera on.',
    camfail: 'The camera could not be switched on. Allow the camera for this page and close other apps that use it, then press Turn the camera on.',
  };
  // What the button under the message does in each state that has one.
  const AGAIN = { gaveup: 'Try again', nocamera: 'Turn the camera on', ended: 'Turn the camera on', camfail: 'Turn the camera on' };
  let shown = '';
  const show = (state) => {
    // With no pairing service in reach, find out whether the phone is offline altogether and say which it is.
    if (state === 'offline') Link.online().then((yes) => { if (shown === 'offline') pill.textContent = yes ? WORDS.blocked : WORDS.nonet; });
    if (state === 'offline' && shown === 'offline') return;            // said already; each failed attempt reports again
    shown = state;
    pill.textContent = WORDS[state] || '';
    pill.dataset.tone = state === 'connected' ? 'on' : (state === 'gaveup' || state === 'replaced' || state === 'offline' || state === 'camfail') ? 'off' : 'wait';
    pill.hidden = !WORDS[state];
    again.hidden = !AGAIN[state];
    if (AGAIN[state]) again.textContent = AGAIN[state];
  };
  const fail = (text) => { errBox.textContent = text; errBox.hidden = false; };
  // The computer asks for each walk to be recorded here as well: the phone's own recording is
  // sharper than the picture that crosses the link. It is passed on afterwards and not kept.
  const takeNote = $('#p-take');
  const note = (text) => { takeNote.textContent = text || ''; takeNote.hidden = !text; };
  let take = null;
  async function endTake(wanted) {
    const t = take;
    take = null;
    if (!t) { if (wanted && link) link.tell({ op: 'clip-fail', id: wanted }); return; }
    const blob = await endRecorder(t.own);
    if (!wanted || wanted !== t.id || !link) { note(''); return; }
    if (!blob) { link.tell({ op: 'clip-fail', id: t.id }); note(''); return; }
    note('Sending the recording to the computer…');
    const ok = await link.sendClip(t.id, blob, (f) => note('Sending the recording to the computer, ' + Math.round(100 * f) + '%'));
    if (!ok && link) link.tell({ op: 'clip-fail', id: t.id });
    note(ok ? '' : 'The recording could not be sent. The computer keeps its own copy.');
    if (!ok) setTimeout(() => { if (!take) note(''); }, 6000);
  }
  function order(m) {
    if (!m || m.op !== 'rec' || !stream) return;
    if (!m.on) { endTake(m.id); return; }
    endTake(null);
    const own = startRecorder(stream, FOOTAGE_STEADY);
    if (own) { take = { id: m.id, own }; note('Recording the walk'); }
    if (link) link.tell({ op: 'recording', id: m.id, ok: !!own });
  }
  // How the phone is held, from its own sensor: shown here so the phone can be set level, and passed
  // to the computer, which records it with each walk and notices when the phone has been moved.
  const levelBox = $('#p-level'), levelText = $('#p-level-text'), levelLine = $('#p-line');
  let tiltNow = null, tiltSent = null, tiltAt = 0, tiltTimer = 0, tiltSince = 0;
  const screenTurn = () => (screen.orientation && isNum(screen.orientation.angle) ? screen.orientation.angle : isNum(window.orientation) ? ((window.orientation % 360) + 360) % 360 : 0);
  function onTilt(e) {
    const t = E.tilt(e.beta, e.gamma, screenTurn());
    if (!t) return;
    // Counted from the nearest right angle, as a camera's own level line does.
    t.roll -= 90 * Math.round(t.roll / 90);
    // Smoothed a little: the sensor jitters by a few tenths of a degree.
    tiltNow = tiltNow && Math.abs(t.roll - tiltNow.roll) < 20 ? { roll: tiltNow.roll + 0.25 * (t.roll - tiltNow.roll), pitch: tiltNow.pitch + 0.25 * (t.pitch - tiltNow.pitch) } : t;
    showTilt();
  }
  function showTilt() {
    const t = tiltNow, on = !!t && !!stream && !resting;
    levelBox.hidden = !on;
    if (!on) return;
    const off = Math.abs(t.roll), fine = off <= 1;
    levelBox.dataset.tone = fine ? 'on' : 'wait';
    levelLine.style.setProperty('--roll', t.roll.toFixed(1) + 'deg');
    const text = (fine ? 'Level' : off.toFixed(1) + '° off level') + (Math.abs(t.pitch) >= 3 ? ', pointing ' + Math.abs(t.pitch).toFixed(0) + '° ' + (t.pitch < 0 ? 'down' : 'up') : '');
    if (levelText.textContent !== text) levelText.textContent = text;
  }
  function sendTilt() {
    if (!link || !stream) return;
    const now = Date.now(), t = tiltNow;
    const m = t ? { op: 'level', roll: +t.roll.toFixed(1), pitch: +t.pitch.toFixed(1) } : { op: 'level', none: true };
    const changed = !tiltSent || m.none !== tiltSent.none || (!m.none && (Math.abs(m.roll - tiltSent.roll) >= 0.1 || Math.abs(m.pitch - tiltSent.pitch) >= 0.5));
    if (!changed && now - tiltAt < 3000) return;
    if (t === null && now - tiltSince < 2500) return;       // give the sensor a moment before saying there is none
    if (link.tell(m)) { tiltSent = m; tiltAt = now; }
  }
  function startTilt() {
    const D = window.DeviceOrientationEvent;
    tiltNow = null; tiltSent = null; tiltSince = Date.now();
    clearInterval(tiltTimer); tiltTimer = setInterval(sendTilt, 500);
    if (!D) return;
    const listen = () => window.addEventListener('deviceorientation', onTilt);
    // iPhones ask before a page may read the motion sensor, and only when asked from a tap.
    if (typeof D.requestPermission === 'function') { try { D.requestPermission().then((r) => { if (r === 'granted') listen(); }, () => {}); } catch (e) { /* no level reading then */ } } else listen();
  }
  function stopTilt() { clearInterval(tiltTimer); tiltTimer = 0; window.removeEventListener('deviceorientation', onTilt); tiltNow = null; levelBox.hidden = true; }
  const HINT = hint.textContent;
  const turnHint = () => { hint.textContent = (window.innerHeight > window.innerWidth ? 'For a side view, turn the phone sideways. ' : '') + HINT; };
  turnHint();
  window.addEventListener('resize', turnHint);
  const camera = () => navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
  async function awake() {
    try { if (navigator.wakeLock && !document.hidden) lock = await navigator.wakeLock.request('screen'); } catch (e) { /* the screen may dim; the hint says to keep it on */ }
  }
  async function start() {
    errBox.hidden = true;
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return fail('This browser will not allow camera use on this address. The page has to be opened from an https address.');
    if (Link.blocker()) return fail('This browser cannot make a direct video link. Try the phone’s main browser (Safari or Chrome).');
    stopTilt(); startTilt();             // asked for here, while this is still the tap on the button
    try { stream = await camera(); }
    catch (e) {
      stopTilt();
      return fail(/NotAllowed|Permission|denied/i.test(String(e && (e.name + e.message)))
        ? 'Camera use was not allowed. Allow the camera for this page in the browser’s settings, then press Start the camera again.'
        : 'The camera could not be started. Close other apps that use the camera and try again.');
    }
    video.srcObject = stream;
    video.play().catch(() => {});
    card.hidden = true; bar.hidden = false; hint.hidden = false;
    needed = true;
    awake();
    connect();
  }
  const flipBtn = $('#p-flip');
  /* A camera that nobody is using is switched off: when the computer has finished with a walk, when it
     stops answering, or when another phone takes over. The page stays open and can be called back. */
  function cameraOff() {
    needed = false;
    if (!stream || resting) return;
    endTake(null);
    resting = true;
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
    flipBtn.hidden = true; hint.hidden = true; levelBox.hidden = true;
  }
  /** The camera's picture for a call to the computer, switching the camera back on if it was off.
      Resolves to nothing if the page was stopped meanwhile; fails if the phone wants a tap first. */
  async function cameraTrack() {
    if (!stream) return null;
    needed = true;
    if (!stream.getVideoTracks().some((t) => t.readyState === 'live')) {
      if (!comingOn) comingOn = camera().finally(() => { comingOn = null; });
      const next = await comingOn;
      // Stopped, or told to wait again, while the camera was coming on: it goes straight off.
      if (!stream || !needed) { next.getTracks().forEach((t) => t.stop()); return null; }
      if (stream !== next) { stream = next; video.srcObject = next; video.play().catch(() => {}); }
    }
    if (resting) { resting = false; flipBtn.hidden = false; hint.hidden = false; showTilt(); }
    return stream.getVideoTracks()[0];
  }
  function connect() {
    if (link) link.close();
    link = Link.guest(target, cameraTrack, { state: (s) => {
      if (s === 'ended' || s === 'gaveup' || s === 'replaced' || s === 'nocamera') cameraOff();
      show(s);
      if (s === 'connected') tiltSent = null;
    }, order });
  }
  function stop() {
    endTake(null);
    if (link) link.close();
    link = null;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null; resting = false; needed = false;
    video.srcObject = null;
    stopTilt();
    try { if (lock) lock.release(); } catch (e) { /* already released */ }
    lock = null;
    card.hidden = false; bar.hidden = true; hint.hidden = true; pill.hidden = true; again.hidden = true; flipBtn.hidden = false;
  }
  async function flip() {
    if (!stream || resting) return;
    facing = facing === 'environment' ? 'user' : 'environment';
    try {
      let next;
      // Some phones cannot open a second camera while the first is running: then let go of the first.
      try { next = await camera(); } catch (e) { stream.getTracks().forEach((t) => t.stop()); next = await camera(); }
      const old = stream;
      stream = next;
      video.srcObject = next;
      video.play().catch(() => {});
      if (link) await link.swap(next.getVideoTracks()[0]);
      old.getTracks().forEach((t) => t.stop());
      if (link) link.tell({ op: 'lens' });        // another lens in another place: a calibration no longer fits
    } catch (e) {
      facing = facing === 'environment' ? 'user' : 'environment';
      if (stream.getVideoTracks()[0].readyState === 'ended') { try { stream = await camera(); video.srcObject = stream; video.play().catch(() => {}); if (link) await link.swap(stream.getVideoTracks()[0]); } catch (x) { stop(); fail('The camera could not be started again. Press Start the camera.'); } }
    }
  }
  $('#p-start').addEventListener('click', start);
  $('#p-stop').addEventListener('click', stop);
  flipBtn.addEventListener('click', flip);
  again.addEventListener('click', async () => {
    if (!stream) return;
    // The camera is switched on here, from the tap itself: some phones only allow it when a person asks.
    if (resting) { try { await cameraTrack(); } catch (e) { show('camfail'); return; } }
    if (!stream) return;
    if (link && !link.over) link.retry(); else connect();
  });
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden || !stream) return;
    awake();
    // Phones stop the camera while the page is in the background; start it again on return,
    // unless it is off on purpose between walks.
    if (!resting && stream.getVideoTracks()[0].readyState === 'ended') {
      try { const track = await cameraTrack(); if (track && link) { await link.swap(track); link.retry(); } } catch (e) { stop(); }
    }
  });
  window.GaitTrackerPhone = { get state() { return pill.textContent; }, get level() { return tiltNow; }, get services() { return link ? link.services : []; },
    /** Whether the phone's camera is running: it is off between walks. */
    get cameraOn() { return !!stream && stream.getVideoTracks().some((t) => t.readyState === 'live'); } };
}
