// Grain Raiders relay server. No packages needed: it uses only what comes with Node.
// Players connect out to this server, so nobody needs port forwarding or a VPN.
// One player creates a room and gets a 4-letter code; friends join with that code.
//
// Two kinds of room live here side by side:
//  - Web version rooms ("create" / "join"): passes each player's JSON presence to everyone else in the room.
//  - Godot version rooms ("gcreate" / "gjoin"): passes raw game packets between players. The host is peer 1,
//    everyone else gets a random peer id. Binary messages start with a 4-byte little-endian peer id: on the way
//    in it's who to send to (0 = everyone else, negative = everyone except that peer); on the way out it's
//    who sent it. When a Godot host leaves, the room closes (the host's game runs the world).
const http = require('http');
const crypto = require('crypto');

const PORT = process.env.PORT || 10000;
const MAX_PER_ROOM = 12;
const MAX_MSG = 512 * 1024;
const ROOM_KEEP_MS = 10 * 60 * 1000; // an empty web room survives 10 min so players can reconnect
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O, they look like 1 and 0
const rooms = new Map(); // code -> { code, kind: 'web' | 'godot', clients: Set, presence: Map, emptySince, ids: Map }

function newCode() {
  for (let i = 0; i < 200; i++) {
    let c = '';
    for (let k = 0; k < 4; k++) c += LETTERS[Math.floor(Math.random() * LETTERS.length)];
    if (!rooms.has(c)) return c;
  }
  return null;
}

// ---------------------------------------------------------------- a small WebSocket server (RFC 6455)
const conns = new Set();

function wsAccept(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.setNoDelay(true);
  const c = { socket, alive: true, open: true, buf: Buffer.alloc(0), frags: [], fragOp: 0, onmsg: null, onclose: null };
  c.send = (data) => {
    if (!c.open) return;
    const bin = Buffer.isBuffer(data);
    const body = bin ? data : Buffer.from(String(data));
    socket.write(Buffer.concat([frameHead(bin ? 2 : 1, body.length), body]));
  };
  c.ping = () => { if (c.open) socket.write(frameHead(9, 0)); };
  c.close = () => {
    if (!c.open) return;
    c.open = false;
    try { socket.write(frameHead(8, 0)); socket.end(); } catch (e) {}
    conns.delete(c);
    if (c.onclose) c.onclose();
  };
  socket.on('data', (d) => { c.buf = Buffer.concat([c.buf, d]); readFrames(c); });
  socket.on('close', () => { if (c.open) { c.open = false; conns.delete(c); if (c.onclose) c.onclose(); } });
  socket.on('error', () => socket.destroy());
  conns.add(c);
  onConnection(c);
}

function frameHead(op, len) {
  if (len < 126) return Buffer.from([0x80 | op, len]);
  if (len < 65536) { const b = Buffer.alloc(4); b[0] = 0x80 | op; b[1] = 126; b.writeUInt16BE(len, 2); return b; }
  const b = Buffer.alloc(10); b[0] = 0x80 | op; b[1] = 127; b.writeBigUInt64BE(BigInt(len), 2); return b;
}

function readFrames(c) {
  while (c.open) {
    const b = c.buf;
    if (b.length < 2) return;
    const fin = (b[0] & 0x80) !== 0;
    const op = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let p = 2;
    if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); p = 4; }
    else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); p = 10; }
    if (len > MAX_MSG) { c.close(); return; }
    const need = p + (masked ? 4 : 0) + len;
    if (b.length < need) return;
    let data = b.subarray(p + (masked ? 4 : 0), need);
    if (masked) {
      const m = b.subarray(p, p + 4);
      data = Buffer.from(data);
      for (let i = 0; i < data.length; i++) data[i] ^= m[i & 3];
    }
    c.buf = b.subarray(need);
    c.alive = true;
    if (op === 8) { c.close(); return; }
    if (op === 9) { if (c.open) c.socket.write(Buffer.concat([frameHead(10, data.length), data])); continue; }
    if (op === 10) continue;
    if (op === 1 || op === 2) { c.fragOp = op; c.frags = [data]; }
    else if (op === 0) c.frags.push(data);
    else continue;
    if (fin) {
      const whole = Buffer.concat(c.frags);
      const bin = c.fragOp === 2;
      c.frags = [];
      if (c.onmsg) c.onmsg(bin ? whole : whole.toString('utf8'), bin);
    }
  }
}

// ---------------------------------------------------------------- rooms
function onConnection(sock) {
  let room = null;
  let id = null;   // web: the player's id string; godot: peer number
  const send = (o) => sock.send(JSON.stringify(o));
  const others = (fn) => { if (room) for (const c of room.clients) if (c !== sock && c.open) fn(c); };

  sock.onmsg = (data, bin) => {
    if (bin) {
      // a Godot game packet: [to: int32 LE][payload] -> [from: int32 LE][payload]
      if (!room || room.kind !== 'godot' || data.length < 4) return;
      const to = data.readInt32LE(0);
      const out = Buffer.from(data);
      out.writeInt32LE(id, 0);
      if (to > 0) { const c = room.ids.get(to); if (c && c !== sock) c.send(out); }
      else others((c) => { if (to === 0 || c.peer !== -to) c.send(out); });
      return;
    }
    let m;
    try { m = JSON.parse(data); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'ping') { send({ t: 'pong' }); return; }

    if (!room) {
      if (m.t === 'create' || m.t === 'gcreate') {
        const c = newCode();
        if (!c) { send({ t: 'err', msg: 'The server is full. Try again soon.' }); return; }
        room = { code: c, kind: m.t === 'gcreate' ? 'godot' : 'web', clients: new Set(), presence: new Map(), emptySince: 0, ids: new Map() };
        rooms.set(c, room);
      } else if (m.t === 'join' || m.t === 'gjoin') {
        const c = String(m.code || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
        const r = rooms.get(c);
        const want = m.t === 'gjoin' ? 'godot' : 'web';
        if (!r) { send({ t: 'err', msg: 'No game found with code ' + (c || '(blank)') + '.' }); return; }
        if (r.kind !== want) { send({ t: 'err', msg: 'Code ' + c + ' is a game from the ' + (r.kind === 'web' ? 'web' : 'Godot') + ' version of Grain Raiders.' }); return; }
        if (r.clients.size >= MAX_PER_ROOM) { send({ t: 'err', msg: 'That game is full (12 farmers).' }); return; }
        room = r;
      } else {
        return;
      }
      room.clients.add(sock);
      room.emptySince = 0;
      if (room.kind === 'godot') {
        if (m.t === 'gcreate') id = 1;
        else do { id = 2 + Math.floor(Math.random() * 0x7ffffff0); } while (room.ids.has(id));
        sock.peer = id;
        const peers = [...room.ids.keys()];
        room.ids.set(id, sock);
        send({ t: 'groom', code: room.code, id, peers });
        others((c) => c.send(JSON.stringify({ t: 'gpeer', id })));
      } else {
        send({ t: 'room', code: room.code });
        for (const [pid, p] of room.presence) send({ t: 'p', id: pid, p });
      }
      return;
    }

    if (room.kind !== 'web') return;
    if (m.t === 'hello' && !id && typeof m.id === 'string') { id = m.id.slice(0, 24); return; }
    if (m.t === 'p' && id && m.p && typeof m.p === 'object') {
      room.presence.set(id, m.p);
      const msg = JSON.stringify({ t: 'p', id, p: m.p });
      others((c) => c.send(msg));
    }
  };

  sock.onclose = () => {
    if (!room) return;
    room.clients.delete(sock);
    if (room.kind === 'godot') {
      room.ids.delete(id);
      if (id === 1) {
        // the host's game ran the world: the room ends with it
        for (const c of room.clients) { c.send(JSON.stringify({ t: 'gclosed', msg: 'The host left, so the game ended.' })); c.close(); }
        rooms.delete(room.code);
      } else {
        others((c) => c.send(JSON.stringify({ t: 'gleft', id })));
        if (!room.clients.size) rooms.delete(room.code);
      }
      return;
    }
    if (id) {
      room.presence.delete(id);
      const msg = JSON.stringify({ t: 'left', id });
      others((c) => c.send(msg));
    }
    if (!room.clients.size) room.emptySince = Date.now();
  };
}

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('Grain Raiders relay is running. Open rooms: ' + rooms.size + '\n');
});
server.on('upgrade', wsAccept);

// Drop dead connections and forget rooms that have been empty for a while.
setInterval(() => {
  for (const c of [...conns]) {
    if (!c.alive) { c.close(); continue; }
    c.alive = false;
    try { c.ping(); } catch (e) {}
  }
  const now = Date.now();
  for (const [code, r] of rooms) if (!r.clients.size && r.emptySince && now - r.emptySince > ROOM_KEEP_MS) rooms.delete(code);
}, 25000);

server.listen(PORT, () => console.log('Grain Raiders relay listening on port ' + PORT));
