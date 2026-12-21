// Dropzone Royale - serverless online play.
//
// There is no game server to host. Everyone who presses MULTIPLAYER joins a live room on this page
// (Claude's "room" capability). The player who has been in the room longest automatically runs the
// game server (hostserver.js, a port of server.js) inside their own tab; everyone else talks to it.
// If that player leaves while you are still in the lobby, the next player takes over and you are moved
// across without noticing. A match in progress ends if its host closes the game.
//
// The transport is presence: each tab publishes a short rolling queue of numbered messages, ~20 times a
// second, and the others read the messages addressed to them. RoomNet.connect() returns an object that
// behaves like a WebSocket, so game.js uses it exactly as it used the old server.
(function () {
  'use strict';
  // Only inside claude.ai. Anywhere else (Vercel, your own site...) peernet.js handles online play instead.
  if (!window.claude || typeof window.claude.use !== 'function') return;
  const BUDGET = 3300;   // bytes of queued messages per tab (presence holds 4 KiB)
  const WINDOW = 1500;   // ms a message stays in the queue
  const FLUSH_MS = 45;
  const READY_MS = 1600; // wait this long after joining before electing a host, so others can answer

  let roomP = null;
  function getRoom() {
    if (!roomP) roomP = (async () => {
      try { return window.claude && window.claude.use ? await window.claude.use('room') : null; } catch (e) { return null; }
    })();
    return roomP;
  }
  const nets = new Map();
  const cleanCode = c => String(c || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24);

  class Net {
    constructor(code) {
      this.code = code; this.r = null; this.failed = false;
      this.since = Date.now(); this.seq = 0; this.out = []; this.last = new Map();
      this.isHost = false; this.hostPeer = null; this.myPeer = null; this.ready = false;
      this.conns = new Map(); this.localConn = null; this.client = null;
      this.flushT = 0; this.pend = new Map(); this.pendT = false; this.hiddenAt = 0;
      this.start();
    }
    async start() {
      const room = await getRoom();
      if (!room) return this.fail(window.claude ? 'live rooms are not available in this view (try opening the page in its own tab on claude.ai)' : 'this page is not running inside claude.ai');
      // Prefer a named room per code; if this view may not use named rooms, share the page's main room and
      // keep codes apart by tagging every message with the code.
      try { this.r = await room.join('dz-' + (this.code || 'public')); }
      catch (e) { this.joinErr = e && e.code; this.r = room; }
      this.r.onPeers(ch => this.onPeers(ch), e => this.fail('the room closed (' + (e && e.code || 'error') + ')'));
      this.flush();
      setTimeout(() => { this.ready = true; this.elect(); }, READY_MS);
      setInterval(() => this.housekeep(), 3000);
      document.addEventListener('visibilitychange', () => { this.hiddenAt = document.hidden ? Date.now() : 0; this.flush(); });
    }
    fail(why) { this.failed = true; this.why = why || 'unknown error'; RoomNet.lastError = this.why; if (this.client) this.client._closed(); }

    // ---------- outgoing ----------
    push(to, m, key) {
      if (key) { const i = this.out.findIndex(e => e.key === key); if (i >= 0) this.out.splice(i, 1); }
      this.out.push({ seq: ++this.seq, to, m, key, t: Date.now() });
      this.schedule();
    }
    schedule() { if (!this.flushT) this.flushT = setTimeout(() => { this.flushT = 0; this.flush(); }, FLUSH_MS); }
    flush() {
      if (!this.r) return;
      const now = Date.now();
      this.out = this.out.filter(e => now - e.t < WINDOW);
      let q = this.out.map(e => [e.seq, e.to, e.m]);
      while (q.length > 1 && JSON.stringify(q).length > BUDGET) { q.shift(); this.out.shift(); }
      this.r.presence({ dz: { v: 1, c: this.code, s: this.since, h: this.isHost ? 1 : 0, vis: document.hidden ? 0 : 1, q } }).catch(e => { RoomNet.lastError = 'could not publish to the room (' + (e && e.code || 'error') + ')'; });
      if (this.out.length) this.schedule(); // keep re-publishing until the window empties
    }

    // ---------- incoming ----------
    onPeers(ch) {
      for (const p of ch.peers) if (p.sameTab) this.myPeer = p.peer;
      for (const p of ch.left) {
        this.last.delete(p.peer);
        const c = this.conns.get(p.peer);
        if (c && this.isHost) { this.conns.delete(p.peer); DZHostServer.disconnect(c); }
      }
      this.elect();
      for (const p of ch.joined.concat(ch.updated)) if (!p.sameTab && this.mine(p)) this.read(p);
    }
    mine(p) { const d = p.presence && p.presence.dz; return !!d && (d.c || '') === this.code; }
    read(p) {
      const d = p.presence && p.presence.dz;
      if (!d || !Array.isArray(d.q)) return;
      let last = this.last.get(p.peer) || 0;
      for (const e of d.q) {
        if (!Array.isArray(e) || !(e[0] > last)) continue;
        last = e[0];
        try { this.deliver(p.peer, e[1], e[2]); } catch (err) { console.error(err); }
      }
      this.last.set(p.peer, last);
    }
    deliver(from, to, m) {
      if (!m || typeof m.t !== 'string') return;
      if (this.isHost && to === this.myPeer) { // a player talking to the server I run
        let c = this.conns.get(from);
        if (m.t === '_open') { if (c) DZHostServer.disconnect(c); this.conns.set(from, DZHostServer.connect(from)); return; }
        if (!c) return;
        if (m.t === '_close') { this.conns.delete(from); DZHostServer.disconnect(c); return; }
        DZHostServer.message(c, JSON.stringify(m));
        return;
      }
      if (from === this.hostPeer && this.client) { // the server talking to me
        const id = this.client.connId;
        if (to === this.myPeer || (Array.isArray(to) && id && to.includes(id))) this.client.recv(m);
      }
    }

    // ---------- choosing who runs the server ----------
    elect() {
      if (!this.r) return;
      const all = this.r.peers().filter(p => this.mine(p) && p.kind === 'viewer');
      const order = (a, b) => (a.presence.dz.s - b.presence.dz.s) || (a.peer < b.peer ? -1 : 1);
      const announced = all.filter(p => p.presence.dz.h === 1).sort(order);
      let h = announced[0];
      if (!h && this.ready) {
        const vis = all.filter(p => p.presence.dz.vis === 1);
        h = (vis.length ? vis : all).sort(order)[0];
      }
      if (!h) return;
      if (h.peer !== this.hostPeer) this.setHost(h.peer, !!h.sameTab);
    }
    setHost(peer, me) {
      const wasHost = this.isHost;
      this.hostPeer = peer;
      if (me && !wasHost) {
        this.isHost = true; this.conns.clear(); this.localConn = null;
        DZHostServer.start((c, text) => this.serverSend(c, text));
        this.flush();
      } else if (!me && wasHost) this.stepDown();
      if (this.client) this.client._hostChanged();
    }
    stepDown() {
      this.isHost = false;
      for (const c of this.conns.values()) DZHostServer.disconnect(c);
      if (this.localConn) DZHostServer.disconnect(this.localConn);
      this.conns.clear(); this.localConn = null;
      DZHostServer.stop();
      this.flush();
    }
    housekeep() {
      // A hidden tab gets slow timers. If the server's tab has been in the background for a while and no
      // match is running, hand the server to someone else (lobby players are moved over automatically).
      if (this.isHost && document.hidden && this.hiddenAt && Date.now() - this.hiddenAt > 20000 && !DZHostServer.busy()) {
        const others = this.r.peers().filter(p => !p.sameTab && this.mine(p) && p.presence.dz.vis === 1);
        if (others.length) { this.since = Date.now(); this.stepDown(); this.hostPeer = null; this.elect(); }
      }
      this.flush();
    }

    // The server's send(): batch identical texts sent in the same moment (broadcasts) into one message.
    serverSend(c, text) {
      if (c.peer === this.myPeer) { // my own player: no network
        const cl = this.client;
        setTimeout(() => { if (cl && this.localConn === c) text === null ? cl._closed() : cl.recv(JSON.parse(text)); }, 0);
        return;
      }
      if (text === null) { this.push(c.peer, { t: '_bye' }); return; }
      if (text.startsWith('{"t":"hello"')) { this.push(c.peer, JSON.parse(text)); return; } // the player learns its id from this one
      let ids = this.pend.get(text); if (!ids) this.pend.set(text, ids = []); ids.push(c.id);
      if (!this.pendT) { this.pendT = true; queueMicrotask(() => {
        this.pendT = false;
        for (const [t, list] of this.pend) {
          const m = JSON.parse(t);
          const key = (m.t === 'snap' || m.t === 'lobby' || m.t === 'hp') ? m.t + ':' + list.join(',') : null;
          this.push(list, m, key);
        }
        this.pend.clear();
      }); }
    }
    // My player's messages to the server.
    toHost(m) {
      if (this.isHost) {
        setTimeout(() => {
          if (!this.isHost) return;
          if (m.t === '_open') { if (this.localConn) DZHostServer.disconnect(this.localConn); this.localConn = DZHostServer.connect(this.myPeer); }
          else if (m.t === '_close') { if (this.localConn) { const c = this.localConn; this.localConn = null; DZHostServer.disconnect(c); } }
          else if (this.localConn) DZHostServer.message(this.localConn, JSON.stringify(m));
        }, 0);
        return;
      }
      if (!this.hostPeer) return;
      this.push(this.hostPeer, m, m.t === 'st' ? 'st' : null);
    }
  }

  // Looks and behaves like a WebSocket to game.js.
  class RoomSocket {
    constructor(net) {
      this.net = net; this.readyState = 0; this.connId = 0; this.inMatch = false; this.replay = {};
      this.onopen = this.onmessage = this.onclose = this.onerror = null;
      if (net.client) net.client._closed();
      net.client = this;
      this.giveUp = setTimeout(() => { if (this.readyState === 0) { RoomNet.lastError = !net.r ? 'the room did not answer within 70 seconds' : !net.hostPeer ? 'no host was chosen' : 'the host did not answer'; this._closed(); } }, 70000);
      if (net.failed) setTimeout(() => this._closed(), 0);
      else if (net.hostPeer) this.net.toHost({ t: '_open' });
    }
    send(text) {
      if (this.readyState !== 1) return;
      let m; try { m = JSON.parse(text); } catch (e) { return; }
      if (m.t === 'queue' || m.t === 'vote') this.replay[m.t] = m; // re-sent if the server moves to another player
      if (m.t === 'leave') this.replay = {};
      this.net.toHost(m);
    }
    close() {
      if (this.readyState >= 2) return;
      this.net.toHost({ t: '_close' });
      this._closed();
    }
    recv(m) {
      if (this.readyState === 3) return;
      if (m.t === '_bye') { this._closed(); return; }
      if (m.t === 'hello') {
        const first = this.readyState === 0;
        this.connId = m.id; this.readyState = 1; clearTimeout(this.giveUp);
        if (!first) { // moved to a new server: rejoin the lobby quietly
          if (this.replay.queue) this.net.toHost(this.replay.queue);
          if (this.replay.vote) this.net.toHost(this.replay.vote);
          return;
        }
        if (this.onopen) this.onopen({});
      }
      if (m.t === 'start') this.inMatch = true;
      if (m.t === 'end') this.inMatch = false;
      if (m.t === 'lobby' && Array.isArray(m.p)) for (const p of m.p) p.me = p.i === this.connId ? 1 : 0;
      if (this.onmessage) this.onmessage({ data: JSON.stringify(m) });
    }
    _hostChanged() {
      if (this.readyState === 3) return;
      if (this.inMatch) { this._closed(); return; } // the match lived on the old server
      this.connId = 0;
      if (this.net.hostPeer) this.net.toHost({ t: '_open' });
    }
    _closed() {
      if (this.readyState === 3) return;
      this.readyState = 3; clearTimeout(this.giveUp);
      if (this.net.client === this) this.net.client = null;
      if (this.onclose) this.onclose({});
    }
  }

  window.RoomNet = {
    lastError: '',
    state(code) { const n = nets.get(cleanCode(code)); return !n ? '' : n.failed ? 'failed' : !n.r ? 'Waiting for Claude to open the room…' : !n.hostPeer ? 'In the room. Choosing a host…' : 'Host found. Connecting…'; },
    connect(code) {
      code = cleanCode(code);
      let net = nets.get(code);
      if (!net || net.failed) nets.set(code, net = new Net(code));
      return new RoomSocket(net);
    },
    // Text for the lobby screen: where the server is running right now.
    hostLabel(code) {
      const net = nets.get(cleanCode(code));
      if (!net || !net.hostPeer) return '';
      const n = net.r ? net.r.peers().filter(p => net.mine(p)).length : 0;
      return (net.isHost ? 'Server: running in <b>your</b> browser' : 'Server: running in another player\u2019s browser') + ' · ' + n + ' in room' + (net.code ? ' <b>' + net.code.toUpperCase() + '</b>' : '');
    }
  };
})();
