// Dropzone Royale - online play with NO game server (works on Vercel, Netlify, GitHub Pages, anywhere).
//
// Players connect straight to each other with WebRTC (PeerJS). The free public PeerJS service is only
// used so players can find each other; game traffic goes player-to-player.
//
// Each room code has one well-known "host" id. The first player to press MULTIPLAYER claims it and
// silently runs the game server (hostserver.js, a port of server.js) in their own tab. Everyone after
// that connects to them. If the host leaves while people are in the lobby, the remaining players race to
// claim the id again, one wins, and the others are moved over automatically. A match in progress ends
// if its host closes the game.
//
// RoomNet.connect() returns an object that behaves like a WebSocket, so game.js uses it exactly as it
// used the old server.
(function () {
  'use strict';
  const PREFIX = 'dzroyale-v2-';       // change this if you fork the game, so your rooms don't mix with others
  const cleanCode = c => String(c || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24);
  const nets = new Map();
  const PEER_OPTS = { debug: 0, config: { iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
    { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' }
  ] } };
  // Can this tab make direct connections at all? (Embedded previews, some browsers and locked-down networks can't.)
  // A tab that can't must never become the host, or everyone else would wait on it forever.
  let rtcCheck = null;
  function rtcWorks() {
    if (!rtcCheck) rtcCheck = new Promise(res => {
      let pc; try { pc = new RTCPeerConnection(PEER_OPTS.config); pc.createDataChannel('t'); } catch (e) { return res(false); }
      const done = ok => { try { pc.close(); } catch (e) {} res(ok); };
      const t = setTimeout(() => done(false), 5000);
      pc.onicecandidate = e => { if (e.candidate) { clearTimeout(t); done(true); } };
      pc.createOffer().then(o => pc.setLocalDescription(o)).catch(() => { clearTimeout(t); done(false); });
    });
    return rtcCheck;
  }

  class Net {
    constructor(code) {
      this.code = code; this.hostId = PREFIX + (code || 'public');
      this.role = null; this.peer = null; this.conns = new Map(); this.client = null; this.localConn = null;
      this.attempts = 0; this.silent = 0; this.rehosting = false; this.failed = false; this.status = 'Looking for the room…';
      this.claim();
    }
    fail(why) { this.failed = true; RoomNet.lastError = why; if (this.client) this.client._closed(); }

    // Try to become the host by taking the room's host id. If someone already has it, join them.
    async claim() {
      if (!window.Peer) return this.fail('the multiplayer library did not load (check your internet connection or ad blocker)');
      this.role = null; this.status = 'Checking your connection…';
      if (!(await rtcWorks())) return this.fail('this browser window cannot make direct connections. Open the game in a normal browser tab (Chrome, Edge, Firefox or Safari), not inside another app');
      this.status = 'Looking for a host…';
      const p = new Peer(this.hostId, PEER_OPTS); this.peer = p; let opened = false, answered = false;
      // No answer at all from the matchmaking service: this page is probably blocked from reaching it.
      const quiet = setTimeout(() => {
        if (answered || this.peer !== p) return;
        try { p.destroy(); } catch (e) {}
        if (++this.silent >= 3) return this.fail('could not reach the matchmaking service. If you are playing inside Claude or another app, open your website in a normal browser tab instead; otherwise your network may block it');
        this.status = 'Still looking… (try ' + (this.silent + 1) + ' of 3)'; this.claim();
      }, 10000);
      p.on('open', () => { answered = true; clearTimeout(quiet); this.silent = 0; opened = true; this.becomeHost(); });
      p.on('error', () => { answered = true; clearTimeout(quiet); });
      p.on('error', e => {
        if (this.peer !== p) return;
        if (e.type === 'unavailable-id') { p.destroy(); this.join(); }
        else if (!opened) { p.destroy(); this.retry(e.type); }
      });
      p.on('disconnected', () => { if (this.peer === p && !p.destroyed) setTimeout(() => { try { p.reconnect(); } catch (err) {} }, 1000); });
    }
    join() {
      this.role = 'client'; this.status = 'Host found. Connecting…';
      const p = new Peer(PEER_OPTS); this.peer = p;
      const quiet = setTimeout(() => { if (this.peer === p && !p.open) { try { p.destroy(); } catch (e) {} this.retry('timeout'); } }, 10000);
      p.on('open', () => { clearTimeout(quiet); if (this.client) this.client._attach(); });
      p.on('error', e => {
        if (this.peer !== p) return;
        if (e.type === 'peer-unavailable') { if (this.client) this.client._hostLost(); else this.rehost(); } // the host id is still registered but its player is gone
        else if (!p.open) { p.destroy(); this.retry(e.type); }
      });
      p.on('disconnected', () => { if (this.peer === p && !p.destroyed) setTimeout(() => { try { p.reconnect(); } catch (err) {} }, 1000); });
    }
    retry(type) {
      if (++this.attempts > 6) return this.fail('could not reach the matchmaking service (' + type + ')');
      this.status = 'Connection trouble, retrying…';
      setTimeout(() => this.claim(), 1000 + Math.random() * 2000);
    }
    // The host went away: everyone tries to claim the host id; one wins, the rest join them.
    rehost() {
      if (this.rehosting) return;
      this.rehosting = true; this.status = 'Host left. Finding a new host…';
      if (++this.attempts > 15) { this.rehosting = false; return this.fail('the host left and no new host could be found'); }
      try { if (this.peer) this.peer.destroy(); } catch (e) {}
      this.peer = null; this.role = null;
      setTimeout(() => { this.rehosting = false; this.claim(); }, 300 + Math.random() * 1500 + Math.min(this.attempts, 6) * 700);
    }

    becomeHost() {
      this.role = 'host'; this.attempts = 0; this.status = 'You are the host.';
      DZHostServer.stop(); DZHostServer.start((c, text) => this.serverSend(c, text));
      this.peer.on('connection', dc => {
        dc.on('open', () => { const old = this.conns.get(dc.peer); if (old && old._c) DZHostServer.disconnect(old._c); this.conns.set(dc.peer, dc); dc._c = DZHostServer.connect(dc.peer); });
        dc.on('data', d => { if (dc._c) DZHostServer.message(dc._c, typeof d === 'string' ? d : JSON.stringify(d)); });
        dc.on('close', () => { const c = dc._c; if (c) { dc._c = null; if (this.conns.get(dc.peer) === dc) this.conns.delete(dc.peer); DZHostServer.disconnect(c); } });
        dc.on('error', () => {});
      });
      if (this.client) this.client._attach();
    }
    // The server's send(). The host's own player gets messages directly, everyone else over WebRTC.
    serverSend(c, text) {
      if (c.peer === 'local') {
        setTimeout(() => { const cl = this.client; if (cl && this.localConn === c) text === null ? cl._closed() : cl.recv(JSON.parse(text)); }, 0);
        return;
      }
      const dc = this.conns.get(c.peer); if (!dc) return;
      if (text === null) { this.conns.delete(c.peer); dc._c = null; try { dc.close(); } catch (e) {} return; }
      try { dc.send(text); } catch (e) {}
    }
    count() { return this.role === 'host' ? this.conns.size + 1 : 0; }
  }

  // Looks and behaves like a WebSocket to game.js.
  class RoomSocket {
    constructor(net) {
      this.net = net; this.readyState = 0; this.connId = 0; this.inMatch = false; this.replay = {}; this.dc = null;
      this.onopen = this.onmessage = this.onclose = this.onerror = null;
      if (net.client) net.client._closed();
      net.client = this;
      this.giveUp = setTimeout(() => { if (this.readyState === 0) { RoomNet.lastError = RoomNet.lastError || 'no host answered within 50 seconds'; this._closed(); } }, 50000);
      if (net.failed) setTimeout(() => this._closed(), 0);
      else this._attach();
    }
    _attach() {
      const n = this.net;
      if (this.readyState === 3) return;
      if (n.role === 'host') {
        setTimeout(() => {
          if (this.readyState === 3 || n.client !== this || n.role !== 'host') return;
          if (n.localConn) DZHostServer.disconnect(n.localConn);
          n.localConn = null; const c = DZHostServer.connect('local'); n.localConn = c;
        }, 0);
      } else if (n.role === 'client' && n.peer && n.peer.open && !this.dc) {
        const dc = n.peer.connect(n.hostId, { reliable: true }); this.dc = dc;
        this.tries = (this.tries || 0) + 1;
        if (this.tries > 1) n.status = 'Connecting to the host… (try ' + this.tries + ' of 4)';
        clearTimeout(this.openT);
        this.openT = setTimeout(() => { // the host exists but no direct connection could be made
          if (this.dc !== dc || dc.open) return;
          this.dc = null; try { dc.close(); } catch (e) {}
          if (this.tries < 4) this._attach();
          else { RoomNet.lastError = 'could not connect to the host. The host must have the game open in a normal browser tab (not inside Claude or another app). Or try a different room code'; this._closed(); }
        }, 9000);
        dc.on('open', () => { clearTimeout(this.openT); this.tries = 0; });
        dc.on('data', d => { if (this.dc === dc) this.recv(typeof d === 'string' ? JSON.parse(d) : d); });
        dc.on('close', () => { if (this.dc === dc) { this.dc = null; this._hostLost(); } });
        dc.on('error', () => {});
      }
    }
    send(text) {
      if (this.readyState !== 1) return;
      let m; try { m = JSON.parse(text); } catch (e) { return; }
      if (m.t === 'queue' || m.t === 'vote') this.replay[m.t] = text; // re-sent if the server moves to another player
      if (m.t === 'leave') this.replay = {};
      this._send(text);
    }
    _send(text) {
      const n = this.net;
      if (n.role === 'host') setTimeout(() => { if (n.localConn && n.client === this) DZHostServer.message(n.localConn, text); }, 0);
      else if (this.dc && this.dc.open) { try { this.dc.send(text); } catch (e) {} }
    }
    close() {
      if (this.readyState >= 2) return;
      const n = this.net;
      if (n.role === 'host' && n.localConn) { const c = n.localConn; n.localConn = null; DZHostServer.disconnect(c); }
      const dc = this.dc; this.dc = null; if (dc) try { dc.close(); } catch (e) {}
      this._closed();
    }
    recv(m) {
      if (this.readyState === 3) return;
      if (m.t === 'hello') {
        const first = this.readyState === 0;
        this.connId = m.id; this.readyState = 1; clearTimeout(this.giveUp);
        if (!first) { // moved to a new host: rejoin the lobby quietly
          if (this.replay.queue) this._send(this.replay.queue);
          if (this.replay.vote) this._send(this.replay.vote);
          return;
        }
        if (this.onopen) this.onopen({});
      }
      if (m.t === 'start') this.inMatch = true;
      if (m.t === 'end') this.inMatch = false;
      if (this.onmessage) this.onmessage({ data: JSON.stringify(m) });
    }
    _hostLost() {
      if (this.readyState === 3) return;
      if (this.inMatch) { this._closed(); return; } // the match lived on the old host
      this.dc = null; this.connId = 0;
      this.net.rehost();
    }
    _closed() {
      if (this.readyState === 3) return;
      this.readyState = 3; clearTimeout(this.giveUp); clearTimeout(this.openT);
      const dc = this.dc; this.dc = null; if (dc) try { dc.close(); } catch (e) {}
      if (this.net.client === this) this.net.client = null;
      if (this.onclose) this.onclose({});
    }
  }

  window.RoomNet = {
    lastError: '',
    help: 'Could not connect to other players. Check your internet connection (some school or work networks block peer-to-peer games) and try again.',
    connect(code) {
      code = cleanCode(code);
      let net = nets.get(code);
      if (!net || net.failed) nets.set(code, net = new Net(code));
      return new RoomSocket(net);
    },
    state(code) { const n = nets.get(cleanCode(code)); return !n ? '' : n.failed ? 'failed' : n.status; },
    hostLabel(code) {
      const n = nets.get(cleanCode(code));
      if (!n || !n.role) return '';
      return (n.role === 'host' ? 'Server: running in <b>your</b> browser (keep this tab open)' : 'Server: running in another player\u2019s browser') + (n.code ? ' · room <b>' + n.code.toUpperCase() + '</b>' : ' · public room');
    }
  };
})();
