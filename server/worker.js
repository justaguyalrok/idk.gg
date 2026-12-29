/* IDK.GG server
 *
 * Decides who may be on the site. It keeps the ban list, checks every rank
 * itself, and carries chat, presence and private messages between players. A
 * banned player therefore has nothing to connect to, and nobody can fake an
 * owner command from their own browser. Mods, devs and owners have a room of
 * their own, and only an owner may read other people's private messages. It also keeps a copy of every player's
 * money, items and settings, so they are there when the player comes back.
 *
 * Runs on Cloudflare Workers (the free plan is enough). One Durable Object
 * holds everything. README.md in this folder says how to put it online.
 */
import { DurableObject } from 'cloudflare:workers';

const CHAT = 'idkgg-live-chat-v2';
const MOD = 'idkgg-moderation-v2';
const USERS = 'idkgg-live-users-v2';
const ANNOUNCE = 'idkgg-announce-v2';
const DM = 'idkgg-dm-v2-';
const INBOX = 'idkgg-dminbox-v2-';
const LOG = 'log';
const TEAM = 'idkgg-team-v1';      // the team room
const TEAM_RANKS = ['owner', 'dev', 'mod'];

const MIN = 60e3, DAY = 1440 * MIN;
const FOREVER = Date.UTC(9999, 0);
const KICK_FOR = MIN;              // how long a kicked player has to wait
const LOCK_MAX = 7 * DAY;          // the longest a ban also shuts out new players on that network
const GET_TO_KNOW = 30 * DAY;      // how long the server takes to meet everyone who played before it existed
const MOD_MUTE_MAX = 3 * MIN;      // a mod may never mute for longer than this
const MOD_KICK_EVERY = 10 * MIN;   // a mod may chat-kick this often

/* The site's original codes, as the page has always kept them. They can be read
   or worked out from there, so each stops working once an owner replaces it with
   one that only this server knows. */
const CODE_SALT = 'idkgg::rk::v2::';
const CODE_ROUNDS = 600;
const OWNER_DIGEST = '21d8cc336740b17371277c929101fb3809406ee725fcc466501c4038f37aea26';
const DEV_DIGEST = '7f7eaa738d339c513592cd70734b9950b7b49163e317b32847cc69c34fe3a55f';
const DEFAULT_MOD_CODE = '2689:(';

/* What each rank may do. An owner may do everything; a custom rank may do
   whatever the owner ticked for it, but only from GRANTABLE. */
const MOD_CAN = ['chat-kick', 'chat-mute', 'delmsg'];
const GRANTABLE = ['chat-kick', 'chat-mute', 'delmsg', 'announcement', 'clear', 'kick', 'mute',
  'unmute', 'ban', 'chat-ban', 'dropowner', 'setmodcode', 'matrix', 'big', 'shout', 'rainbow'];
const DEV_CAN = [...GRANTABLE, 'image'];
const LIMIT_OF = { ban: 'ban', 'chat-ban': 'chat-ban', mute: 'mute', 'chat-mute': 'mute', image: 'image' };
const EFFECTS = ['small', 'upside', 'spoiler', 'rainbow', 'matrix', 'big', 'shout'];

/* What a page may keep here. The list stops anyone using the server as free storage for other things. */
const SAVED = ['idkgg_wallet_v1', 'idkgg_clicker_v1', 'idkgg_shop_v1', 'idkgg_pfp_cosmetics_v1', 'neon_casino_save_v1',
  'idkgg_cosrank_v1', 'idkgg_username_v1', 'idkgg_pfp_v1', 'orion_favs', 'orion_theme_hue', 'orion_chat_volume',
  'orion_notif_disabled', 'orion_disguise_img', 'idkgg_dm_threads_v1', 'idkgg_dm_unread_v1', 'idkgg_ulog_seen_v1', 'idkgg_ulog_dismissed_v1'];
const SAVE_MAX = 300e3;            // the most one player may keep, in characters
const SAVES_A_DAY = 60e3;          // the free plan allows 100,000 writes a day, and a ban must never be the one to go without
const BROWSERS_MAX = 10;           // how many browsers one save code works in at once

/* Videos and larger GIFs in chat, and an owner's pictures in announcements. Kept in pieces, and only for as long
   as the message they belong to. The first bytes have to match what the page says the file is.
   The free plan gives this whole database 1 GB, and bans and saves need some of it, so the oldest files make room. */
const FILE_MAX = 25 * 1048576, FILE_PIECE = 240e3;
const FILES_KEPT = 500 * 1048576, FILES_A_DAY = 2000 * 1048576;
const ANNOUNCED_FOR = 60 * MIN;    // how long a picture or video in an announcement stays here
const startsWith = (b, ...codes) => codes.every((c, i) => b.charCodeAt(i) === c);
const WALL = 'wall';               // whose file is the site's background, which stays until an owner changes it
const FILE_TYPES = {
  'image/gif': b => b.startsWith('GIF8'),
  'image/jpeg': b => startsWith(b, 0xff, 0xd8, 0xff),
  'video/mp4': b => b.slice(4, 8) === 'ftyp',
  'video/webm': b => startsWith(b, 0x1a, 0x45, 0xdf, 0xa3),
};
const FILE_PATH = /^\/file\/[a-z0-9]{24}$/;

const DEVICE_ID = /^idkgg-[a-z0-9]{1,13}-[a-z0-9]{1,13}$/;
const IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/;

/* Only the newest copy of the site may connect. The site's number is in the first lines of index.html, and this server
   reads it from there. Browsers may keep a page for ten minutes, so a new number counts from twelve minutes on. */
const SITE = 'https://justaguyalrok.github.io/idk.gg/';
const PAGE_NUMBER = /<meta name="idkgg-page" content="(\d+)">/;
const LOOK_EVERY = 5 * 60e3, PAGE_GRACE = 12 * 60e3;

/* A "no" that the player is meant to read. */
class Refused extends Error {
  constructor(message, why) { super(message); this.why = why || ''; }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if ((pathname === '/ws' && request.headers.get('Upgrade') === 'websocket') || (request.method === 'GET' && FILE_PATH.test(pathname))) {
      return env.HUB.get(env.HUB.idFromName('main')).fetch(request);
    }
    return new Response('The IDK.GG server is running.\n', {
      headers: { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*' },
    });
  },
};

export class Hub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.peers = new Set();       // one entry per open tab
    this.kicks = new Map();       // player id -> when they may come back
    this.buckets = new Map();     // how fast each player or network is going
    this.unsaved = new Map();     // what players have sent to keep that is not in the database yet
    this.saves = { day: 0, n: 0 };   // how many of those have been written today
    this.shows = new Map();       // the last money and colours each online player showed
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, token TEXT UNIQUE, name TEXT DEFAULT '',
        rank TEXT DEFAULT '', first INTEGER, last INTEGER);
      CREATE INDEX IF NOT EXISTS devices_rank ON devices (rank) WHERE rank<>'';
      CREATE TABLE IF NOT EXISTS device_nets (device TEXT, net TEXT, at INTEGER, PRIMARY KEY (device, net));
      CREATE TABLE IF NOT EXISTS limits (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, device TEXT, name TEXT,
        until INTEGER, lock_until INTEGER DEFAULT 0, turned INTEGER DEFAULT 0, by_name TEXT, at INTEGER);
      CREATE INDEX IF NOT EXISTS limits_device ON limits (device);
      CREATE TABLE IF NOT EXISTS limit_nets (limit_id INTEGER, net TEXT, PRIMARY KEY (limit_id, net));
      CREATE INDEX IF NOT EXISTS limit_nets_net ON limit_nets (net);
      CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, ch TEXT, id TEXT, at INTEGER, body TEXT);
      CREATE INDEX IF NOT EXISTS messages_ch ON messages (ch, seq);
      CREATE TABLE IF NOT EXISTS saves (device TEXT PRIMARY KEY, rev INTEGER, tag TEXT, body TEXT);
      CREATE TABLE IF NOT EXISTS save_codes (device TEXT PRIMARY KEY, code TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, device TEXT, at INTEGER);
      CREATE INDEX IF NOT EXISTS tokens_device ON tokens (device);
      CREATE TABLE IF NOT EXISTS files (tag TEXT PRIMARY KEY, type TEXT, size INTEGER, whole INTEGER DEFAULT 0, at INTEGER, ch TEXT DEFAULT '', msg TEXT DEFAULT '');
      CREATE TABLE IF NOT EXISTS file_pieces (tag TEXT, n INTEGER, piece BLOB, PRIMARY KEY (tag, n)) WITHOUT ROWID;
    `);
    this.salt = this.load('salt');
    if (!this.salt) this.save('salt', this.salt = randomText(32));
    this.ranks = this.load('ranks') || { defs: [], modEnabled: true };
    this.since = this.load('since') || 0;      // when the first player came
    this.pruned = this.load('pruned') || 0;
    this.teamLocked = !!this.load('team-locked');
    this.newest = this.load('newest-page') || 0;   // copies of the site with a lower number are refused
    this.wall = this.load('wall');                 // the picture or video behind the whole site
    this.sentToday = { day: 0, bytes: 0 };         // files, all players together
    this.looked = 0;                               // when that was last checked
    /* Owners may read private messages, and the site tells players so. Until this version it told them the
       opposite, so what was written before then stays unread. */
    this.dmsSince = this.load('dms-since');
    if (!this.dmsSince) this.save('dms-since', this.dmsSince = Date.now());
  }

  /* ── small helpers ── */
  rows(query, ...args) { return this.sql.exec(query, ...args).toArray(); }
  row(query, ...args) { return this.rows(query, ...args)[0]; }
  load(k) { const r = this.row('SELECT v FROM kv WHERE k=?', k); return r ? JSON.parse(r.v) : null; }
  save(k, v) { this.sql.exec('INSERT INTO kv VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, JSON.stringify(v)); }

  send(peer, data) {
    try { peer.socket.send(typeof data === 'string' ? data : JSON.stringify(data)); } catch { this.leave(peer); }
  }
  /* Deliver a message to everyone listening on a channel. */
  cast(ch, m, only) {
    const text = JSON.stringify({ t: 'msg', ch, m });
    for (const p of [...this.peers]) if (p.subs.has(ch) && (!only || only(p))) this.send(p, text);
  }
  tabs(id) { return [...this.peers].filter(p => p.id === id); }

  /* Allow `burst` at once, then one every `every` ms. False when over that. */
  allow(key, burst, every) {
    const now = Date.now();
    const b = this.buckets.get(key) || { n: burst, at: now };
    b.n = Math.min(burst, b.n + (now - b.at) / every);
    b.at = now;
    this.buckets.set(key, b);
    if (b.n < 1) return false;
    b.n -= 1;
    return true;
  }

  /* ── connections ── */
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (FILE_PATH.test(pathname)) return this.sendFile(pathname.slice(6), request.headers.get('Range'));
    const net = await this.networkOf(request);
    // Nobody can fill the server up from one place.
    if (this.peers.size > 3000 || [...this.peers].filter(p => p.net === net).length > 500) return new Response('Full', { status: 503 });
    const [client, socket] = Object.values(new WebSocketPair());
    const peer = { socket, net, id: '', name: '', rank: '', pfp: '',
      limits: {}, subs: new Set(), online: false, seen: Date.now() };
    socket.accept();
    this.peers.add(peer);
    // One at a time and in order, although some steps have to wait.
    let queue = Promise.resolve();
    socket.addEventListener('message', e => { queue = queue.then(() => this.receive(peer, e.data)); });
    socket.addEventListener('close', () => this.leave(peer));
    socket.addEventListener('error', () => this.leave(peer));
    if (!this.timer) this.timer = setInterval(() => this.sweep(), 30e3);
    this.lookAtSite();
    return new Response(null, { status: 101, webSocket: client });
  }

  /* An address is never stored. It is turned into a code that only this server
     can produce, which is enough to recognise the same network again. */
  async networkOf(request) {
    let ip = request.headers.get('CF-Connecting-IP') || '';
    const v4 = ip.match(/\d+\.\d+\.\d+\.\d+$/);
    if (v4) ip = v4[0];
    else if (ip.includes(':')) {
      const [head, tail] = ip.split('::');
      const a = head ? head.split(':') : [], b = tail ? tail.split(':') : [];
      const all = tail === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
      ip = all.slice(0, 4).map(x => parseInt(x, 16).toString(16)).join(':');   // one home or school
    }
    return (await this.secret(ip)).slice(0, 24);
  }
  async secret(text) { return sha256(this.salt + '|' + text + '|' + this.salt); }

  leave(peer) {
    if (!this.peers.delete(peer)) return;
    try { peer.socket.close(1000); } catch {}
    this.offline(peer);
    if (!this.tabs(peer.id).length) this.writeSave(peer.id);
    if (!this.peers.size && this.timer) { clearInterval(this.timer); this.timer = null; }
  }
  offline(peer) {
    if (!peer.online) return;
    peer.online = false;
    if (this.tabs(peer.id).some(p => p.online)) return;
    this.presence('leave', peer);
    for (const what of ['lb', 'shop']) this.shows.delete(what + ':' + peer.id);
  }
  presence(a, peer) {
    const text = JSON.stringify({ t: 'pres', a, u: a === 'leave' ? { id: peer.id } : this.card(peer) });
    for (const p of [...this.peers]) if (p.subs.has(USERS)) this.send(p, text);
  }
  card(p) { return { id: p.id, name: p.name || 'Guest', rank: this.shown(p.rank), pfp: p.pfp }; }

  sweep() {
    const now = Date.now();
    this.lookAtSite();
    for (const p of [...this.peers]) if (now - p.seen > 90e3) this.leave(p);
    for (const [id, s] of this.unsaved) if (now - s.since > 45e3) this.writeSave(id);
    for (const [k, b] of this.buckets) if (now - b.at > 30 * MIN) this.buckets.delete(k);
    for (const [k, until] of this.kicks) if (until < now) this.kicks.delete(k);
    this.dropFiles(`(ch='' AND at<?) OR (ch=? AND at<?)`, now - 30 * MIN, ANNOUNCE, now - ANNOUNCED_FOR);   // never used, or done with
    if (now - this.pruned < 360 * MIN) return;
    this.save('pruned', this.pruned = now);
    this.sql.exec('DELETE FROM limits WHERE until<?', now - DAY);
    this.sql.exec('DELETE FROM limit_nets WHERE limit_id NOT IN (SELECT id FROM limits)');
    this.sql.exec('DELETE FROM messages WHERE at<?', now - 30 * DAY);
    this.dropFiles('at<? AND ch<>?', now - 30 * DAY, WALL);
    this.sql.exec(`DELETE FROM devices WHERE last<? AND rank='' AND id NOT IN (SELECT device FROM limits)`, now - 400 * DAY);
    for (const t of ['saves', 'save_codes', 'tokens']) this.sql.exec(`DELETE FROM ${t} WHERE device NOT IN (SELECT id FROM devices)`);
    this.sql.exec('DELETE FROM device_nets WHERE at<? OR device NOT IN (SELECT id FROM devices)', now - 60 * DAY);
  }

  async receive(peer, raw) {
    if (!this.peers.has(peer) || typeof raw !== 'string' || raw.length > SAVE_MAX * 1.2) return;
    peer.seen = Date.now();
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object' || (raw.length > 60000 && m.t !== 'save' && m.t !== 'file')) return;
    if (m.t === 'ping') return this.send(peer, { t: 'pong' });
    let out;
    try {
      // One file is many messages, so those are counted by themselves.
      const piece = m.t === 'file' && m.do === 'piece' && peer.file;
      if (!(piece ? this.allow('piece:' + peer.id, 150, 50) : this.allow('all:' + (peer.id || peer.net), 60, 150))) throw new Refused('Slow down a little.');
      out = { ok: true, ...(await this.route(peer, m)) };
    } catch (e) {
      if (!(e instanceof Refused)) console.error(e);
      out = { ok: false, error: e instanceof Refused ? e.message : 'Something went wrong on the server.', why: e.why || '' };
    }
    if (this.peers.has(peer)) this.send(peer, { i: m.i, ...out });
  }

  route(peer, m) {
    if (m.t === 'hello') return this.hello(peer, m);
    if (!peer.id) throw new Refused('Not signed in.');
    switch (m.t) {
      case 'me': return this.me(peer, m);
      case 'sub': return this.subscribe(peer, String(m.ch));
      case 'unsub': return this.unsubscribe(peer, String(m.ch));
      case 'pub': return this.publish(peer, String(m.ch), m.m && typeof m.m === 'object' ? m.m : {});
      case 'hist': return this.history(peer, String(m.ch), m.n);
      case 'code': return this.enterCode(peer, m.code);
      case 'setcode': return this.changeCode(peer, String(m.which), m.code);
      case 'bans': return this.listLimits(peer);
      case 'recent': return this.listRecent(peer);
      case 'lift': return this.lift(peer, Number(m.id));
      case 'load': return this.loadSave(peer);
      case 'save': return this.putSave(peer, m);
      case 'savecode': return this.newSaveCode(peer);
      case 'login': return this.login(peer, m.code);
      case 'dms': return this.listDms(peer);
      case 'readdm': return this.readDm(peer, String(m.ch || ''));
      case 'file': return this.takeFile(peer, m);
      case 'wall': return this.setWall(peer, m);
      case 'lock': return this.setLock(peer, Number(m.id), !!m.on);
    }
    throw new Refused('Unknown request.');
  }

  /* ── old copies of the site ── */
  async lookAtSite() {
    const now = Date.now(), every = Number(this.env.LOOK_EVERY) || LOOK_EVERY;
    if (now - this.looked < every) return;
    this.looked = now;
    try {
      const r = await fetch(this.env.SITE || SITE, { cache: 'no-store', signal: AbortSignal.timeout(10e3) });
      if (!r.ok || !r.body) return;
      // The page is large and the number is at the top, so stop reading once it is found.
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let text = '', found = null;
      while (!found && text.length < 50000) {
        const { done, value } = await reader.read();
        if (done) break;
        found = (text += value).match(PAGE_NUMBER);
      }
      reader.cancel().catch(() => {});
      // The site before it had numbers counts as 0, in case it is ever put back. Any other page means nothing.
      if (!found && !/<title>[^<]*idk/i.test(text)) return;
      const page = found ? Number(found[1]) : 0, changed = Date.parse(r.headers.get('last-modified')) || 0;
      if (page === this.newest || (page > this.newest && Date.now() - changed < PAGE_GRACE)) return;
      this.save('newest-page', this.newest = page);
      for (const p of [...this.peers]) if (p.page < page) this.tooOld(p);
    } catch {}   // the site could not be read, so the last number still counts
  }
  tooOld(peer) {
    this.send(peer, { t: 'old' });
    this.leave(peer);
    return {};
  }

  /* ── who may come in ── */
  block(peer, kind, until, extra) {
    this.send(peer, { t: 'block', kind, left: until - Date.now(), forever: until >= FOREVER, ...extra });
    // Forget them before closing, so nothing else can reach this connection.
    this.offline(peer);
    this.peers.delete(peer);
    try { peer.socket.close(4003, kind); } catch {}
    return {};
  }

  async hello(peer, m) {
    if (peer.id) throw new Refused('Already signed in.');
    peer.page = Number(m.page) || 0;
    if (peer.page < this.newest) return this.tooOld(peer);
    const now = Date.now();
    let hash = m.token ? await sha256(String(m.token)) : '';
    let d = hash && (this.row('SELECT * FROM devices WHERE token=?', hash)
      || this.row('SELECT d.* FROM tokens t JOIN devices d ON d.id=t.device WHERE t.token=?', hash));
    let token = '', mine = false;
    if (!d && m.code) {
      // Somebody who has been before, on a browser that has not.
      const id = await this.ownerOfSaveCode(peer, m.code);
      if (id) { ({ token, hash } = await this.addBrowser(id)); d = this.row('SELECT * FROM devices WHERE id=?', id); mine = true; }
    }
    if (!d) {
      // Made first: from here on nothing waits, so a ban cannot land between the checks.
      token = randomText(32);
      hash = await sha256(token);
      const free = DEVICE_ID.test(m.id) && !this.row('SELECT 1 FROM devices WHERE id=?', m.id);
      /* At first everybody is new to the server, and one ban would shut out a whole
         school. So for a while a page is believed when it says it had an id before
         the server existed. A cleared browser has none. */
      const regular = m.before === true && free && now < this.since + GET_TO_KNOW;
      /* Someone new, or someone who cleared their browser to look new. While a
         ban covers this network, the two cannot be told apart, so neither gets
         in. An owner or dev can pass by giving their code. A mod's is not
         enough, because it is known to too many people. */
      let rank = '';
      const locks = this.rows(`SELECT l.id, l.until, l.lock_until FROM limits l JOIN limit_nets n ON n.limit_id=l.id
        WHERE n.net=? AND l.kind='ban' AND l.until>? AND l.lock_until>?`, peer.net, now, now);
      if (locks.length && !regular) {
        if (m.code) rank = await this.rankOfCode(peer, m.code);
        if (rank !== 'owner' && rank !== 'dev') {
          if (!m.again) this.sql.exec('UPDATE limits SET turned=turned+1 WHERE id=?', locks[0].id);
          return this.block(peer, 'network', Math.max(...locks.map(l => l.lock_until)), { badCode: !!m.code });
        }
      }
      if (!this.allow('new:' + peer.net, 300, 10e3)) throw new Refused('Too many new players at once. Try again in a minute.');
      if (!this.since) this.save('since', this.since = now);
      d = { id: free ? m.id : `idkgg-${randomText(7)}-${randomText(7)}`, name: '', rank };
      this.sql.exec('INSERT INTO devices (id, token, rank, first, last) VALUES (?,?,?,?,?)', d.id, hash, rank, now, now);
    }
    this.sql.exec('INSERT INTO device_nets VALUES (?,?,?) ON CONFLICT DO UPDATE SET at=excluded.at', d.id, peer.net, now);

    const ban = this.row(`SELECT * FROM limits WHERE device=? AND kind='ban' AND until>?`, d.id, now);
    if (ban) {
      // The ban follows them, so clearing the browser on another network fails too.
      if (ban.lock_until > now) this.sql.exec('INSERT OR IGNORE INTO limit_nets VALUES (?,?)', ban.id, peer.net);
      return this.block(peer, 'ban', ban.until);
    }
    const back = this.kicks.get(d.id) || 0;
    if (back > now) return this.block(peer, 'kick', back);
    if (this.tabs(d.id).length >= 10) throw new Refused('IDK.GG is open in too many tabs.');

    this.sql.exec('UPDATE devices SET last=? WHERE id=?', now, d.id);
    Object.assign(peer, { id: d.id, name: d.name, rank: d.rank, limits: this.limitsOf(d.id), token: hash });
    const { rev, tag } = this.saveOf(d.id);
    return { id: d.id, token, mine, rank: this.shown(d.rank), limits: this.left(peer), rev, tag, wall: this.wall };
  }

  /* ── what players keep here ──
     Each player has one copy, with a number that goes up by one with every save. A page says which number it
     last saw. If another of the player's browsers has saved since, it has to look before it may save, so an old
     page can never put back money that has been lost. Each save also carries a tag of the page's own, so a page
     that never heard back can tell if it arrived.
     Every bet is a save, which is far more than the free plan lets the database write. So they are held here
     and written about once a minute, and when the player leaves. */
  saveOf(id) {
    return this.unsaved.get(id) || this.row('SELECT rev, tag, body FROM saves WHERE device=?', id) || { rev: 0, tag: '', body: '{}' };
  }
  loadSave(peer) {
    if (!this.allow('load:' + peer.id, 10, 5e3)) throw new Refused('Slow down a little.');
    const { rev, tag, body } = this.saveOf(peer.id);
    return { rev, tag, data: JSON.parse(body) };
  }
  putSave(peer, m) {
    if (!this.allow('save:' + peer.id, 30, 400)) throw new Refused('Slow down a little.');
    const old = this.saveOf(peer.id);
    if (m.rev !== old.rev || m.was !== old.tag) return { stale: true };
    const all = JSON.parse(old.body), set = m.set && typeof m.set === 'object' ? m.set : {};
    for (const k of SAVED) if (Object.hasOwn(set, k)) { if (typeof set[k] === 'string') all[k] = set[k]; else delete all[k]; }
    const body = JSON.stringify(all);
    if (body.length > SAVE_MAX) throw new Refused('That is too much to save.', 'size');
    this.unsaved.set(peer.id, { rev: old.rev + 1, tag: String(m.tag || '').slice(0, 20), body, since: old.since || Date.now() });
    if (this.unsaved.size > 200) for (const id of [...this.unsaved.keys()]) this.writeSave(id);   // it has to fit in memory
    return { rev: old.rev + 1 };
  }
  writeSave(id) {
    const s = this.unsaved.get(id), day = Math.floor(Date.now() / DAY);
    if (!s) return;
    if (this.saves.day !== day) this.saves = { day, n: 0 };
    if (++this.saves.n > SAVES_A_DAY) return;                  // kept in memory until tomorrow
    try {
      this.sql.exec('INSERT INTO saves VALUES (?,?,?,?) ON CONFLICT(device) DO UPDATE SET rev=excluded.rev, tag=excluded.tag, body=excluded.body', id, s.rev, s.tag, s.body);
      this.unsaved.delete(id);
    } catch (e) { console.error(e); }                          // also kept, and tried again
  }
  /* A save code brings a player back on another browser. Only its fingerprint is kept, so nobody can read
     it from here. Making a new one stops the old one and signs out every browser but this one. */
  async newSaveCode(peer) {
    if (!this.allow('savecode:' + peer.id, 5, MIN)) throw new Refused('Slow down a little.');
    const code = randomText(12, CODE_LETTERS);
    const print = await this.secret('save:' + code);
    this.sql.exec('INSERT INTO save_codes VALUES (?,?) ON CONFLICT(device) DO UPDATE SET code=excluded.code', peer.id, print);
    this.sql.exec('UPDATE devices SET token=? WHERE id=?', peer.token, peer.id);
    this.sql.exec('DELETE FROM tokens WHERE device=?', peer.id);
    for (const p of this.tabs(peer.id)) if (p.token !== peer.token) this.leave(p);
    return { code: code.match(/.{4}/g).join('-') };
  }
  async ownerOfSaveCode(peer, typed) {
    const code = String(typed || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 12) return '';
    const key = 'savecodes:' + peer.net;
    if (!this.allow(key, 40, 10e3)) throw new Refused('Too many wrong codes. Try again later.');
    const r = this.row('SELECT device FROM save_codes WHERE code=?', await this.secret('save:' + code));
    if (r) this.buckets.get(key).n += 1;                       // only wrong ones count, as a whole school may share one network
    return r && this.row('SELECT 1 FROM devices WHERE id=?', r.device) ? r.device : '';
  }
  async addBrowser(id) {
    const token = randomText(32), hash = await sha256(token);
    this.sql.exec('INSERT INTO tokens VALUES (?,?,?)', hash, id, Date.now());
    this.sql.exec('DELETE FROM tokens WHERE device=? AND token NOT IN (SELECT token FROM tokens WHERE device=? ORDER BY at DESC, rowid DESC LIMIT ?)', id, id, BROWSERS_MAX);
    return { token, hash };
  }
  async login(peer, code) {
    const id = await this.ownerOfSaveCode(peer, code);
    if (!id) throw new Refused('That save code is not valid.');
    if (id === peer.id) throw new Refused('That is your own code, so you have everything already.');
    return { token: (await this.addBrowser(id)).token };
  }

  me(peer, m) {
    const name = String(m.name || '').trim().replace(/\s+/g, ' ').slice(0, 24);
    if (name.length < 2) throw new Refused('Use at least 2 characters.', 'name');
    const pfp = typeof m.pfp === 'string' && m.pfp.length <= 6100 && IMAGE.test(m.pfp) ? m.pfp : '';
    if (name === peer.name && pfp === peer.pfp) return {};
    if (name !== peer.name) {
      const taken = this.row(`SELECT 1 FROM limits WHERE kind='ban' AND until>? AND device<>? AND lower(name)=lower(?)`, Date.now(), peer.id, name);
      if (taken && !peer.rank) throw new Refused('That name belongs to a banned player. Please choose another.', 'name');
      this.sql.exec('UPDATE devices SET name=? WHERE id=?', name, peer.id);
    }
    for (const p of this.tabs(peer.id)) { p.name = name; p.pfp = pfp; }
    if (this.tabs(peer.id).some(p => p.online)) this.presence('state-change', peer);
    return {};
  }

  /* ── ranks ── */
  shown(rank) {                    // the rank if it still exists and is switched on, else nothing
    if (rank === 'owner' || rank === 'dev') return rank;
    if (rank === 'mod') return this.ranks.modEnabled ? rank : '';
    return this.ranks.defs.some(r => r.id === rank && r.enabled && !r.deleted) ? rank : '';
  }
  can(rank, command) {
    const r = this.shown(rank);
    if (r === 'owner') return true;
    if (r === 'dev') return DEV_CAN.includes(command);
    if (r === 'mod') return MOD_CAN.includes(command);
    const def = r && this.ranks.defs.find(d => d.id === r);
    return !!def && GRANTABLE.includes(command) && def.commands.includes(command);
  }
  must(peer, command) {
    if (!this.can(peer.rank, command)) throw new Refused("You don't have permission to use that command.");
  }
  mustOwn(peer) { if (peer.rank !== 'owner') throw new Refused('Only an owner can do that.'); }
  onTeam(peer) { return TEAM_RANKS.includes(this.shown(peer.rank)); }
  isStaff(peer) { return peer.rank === 'owner' || peer.rank === 'dev'; }

  async rankOfCode(peer, code) {
    // Slow enough that a code cannot be found by guessing.
    if (!this.allow('code:' + peer.net, 25, 30e3)) throw new Refused('Too many wrong codes. Try again later.');
    const typed = String(code || '').slice(0, 100);
    if (!typed) return '';
    if (this.env.OWNER_CODE && typed === this.env.OWNER_CODE) return 'owner';   // the way back in, set on Cloudflare
    const original = await codeDigest(typed);
    for (const [rank, digest] of [['owner', OWNER_DIGEST], ['dev', DEV_DIGEST]]) {
      const chosen = this.load(rank + '-code');
      if (chosen ? chosen === await this.secret(rank + ':' + typed) : original === digest) return rank;
    }
    if (this.ranks.modEnabled && typed === (this.load('mod-code') || DEFAULT_MOD_CODE)) return 'mod';
    const def = this.ranks.defs.find(r => r.enabled && !r.deleted && r.code && r.code === typed);
    return def ? def.id : '';
  }
  async enterCode(peer, code) {
    const rank = await this.rankOfCode(peer, code);
    if (!rank) throw new Refused('That code is not valid.');
    this.setRank(peer.id, rank);
    // Which codes are still the original ones, so the page can ask for new ones.
    return { rank, old: rank === 'owner' ? ['owner', 'dev', 'mod'].filter(r => !this.load(r + '-code')) : [] };
  }
  async changeCode(peer, which, code) {
    const next = String(code || '').trim().slice(0, 40), least = which === 'mod' ? 5 : 8;
    if (which === 'mod') this.must(peer, 'setmodcode'); else this.mustOwn(peer);
    if (!['owner', 'dev', 'mod'].includes(which)) throw new Refused('No such code.');
    if (next.length < least) throw new Refused(`Use at least ${least} characters for the ${which} code.`);
    if (await this.rankOfCode(peer, next)) throw new Refused('That code is already in use. Choose another.');
    // The mod code is shown to owners in the rank builder, so it is kept as it is.
    this.save(which + '-code', which === 'mod' ? next : await this.secret(which + ':' + next));
    // Whoever got in with the old code now needs the new one. Owners cannot remove each other, so
    // this is also how to be rid of somebody who worked the old code out. Mods can simply be removed.
    if (which !== 'mod') for (const d of this.rows('SELECT id FROM devices WHERE rank=? AND id<>?', which, peer.id)) this.setRank(d.id, '');
    return {};
  }
  setRank(id, rank) {
    this.sql.exec('UPDATE devices SET rank=? WHERE id=?', rank, id);
    const tabs = this.tabs(id);
    for (const p of tabs) { p.rank = rank; this.send(p, { t: 'rank', rank: this.shown(rank) }); }
    if (tabs.some(p => p.online)) this.presence('state-change', tabs[0]);
    this.cast(MOD, { id: `rank-${id}-${Date.now()}`, action: 'rank', targetId: id, rank: this.shown(rank), issuedAt: Date.now() });
  }
  /* Codes only ever go to an owner. Every visitor asks for this, and the free plan counts rows read,
     so the devices_rank index matters: without it each visit reads every player there has ever been. */
  ranksFor(peer) {
    const assign = {};
    for (const d of this.rows(`SELECT id, rank FROM devices WHERE rank<>'' AND rank NOT IN ('owner','dev')`)) assign[d.id] = { r: d.rank, t: 1 };
    return { action: 'ranks', id: 'ranks', issuedAt: this.ranks.at || 1, modEnabled: this.ranks.modEnabled, assign,
      defs: this.ranks.defs.map(r => (peer.rank === 'owner' ? r : { ...r, code: '' })) };
  }
  saveRanks(peer, m) {
    this.mustOwn(peer);
    const byId = new Map(this.ranks.defs.map(r => [r.id, r]));
    for (const r of (Array.isArray(m.defs) ? m.defs : []).slice(0, 200)) {
      if (!r || typeof r.id !== 'string' || !/^cr_[a-z0-9_]{1,40}$/i.test(r.id)) continue;
      const old = byId.get(r.id), at = Number(r.updatedAt) || 0;
      if (old && at <= old.updatedAt) continue;              // the newest edit wins
      byId.set(r.id, {
        id: r.id, name: String(r.name || '').slice(0, 18), color: /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : '#5ac8ff',
        commands: (Array.isArray(r.commands) ? r.commands : []).filter(c => GRANTABLE.includes(c)),
        code: String(r.code || (old && old.code) || '').slice(0, 40),
        enabled: r.enabled !== false, deleted: r.deleted === true, createdAt: Number(r.createdAt) || 0, updatedAt: at,
      });
    }
    this.ranks = { defs: [...byId.values()].slice(-100), modEnabled: m.modEnabled !== false, at: Date.now() };
    this.save('ranks', this.ranks);
    for (const p of [...this.peers]) if (p.subs.has(MOD)) this.send(p, { t: 'msg', ch: MOD, m: this.ranksFor(p) });
    return {};
  }

  /* ── limits: bans, mutes and the rest ── */
  limitsOf(id) {
    const out = {};
    for (const l of this.rows('SELECT kind, until FROM limits WHERE device=? AND until>?', id, Date.now())) out[l.kind] = l.until;
    return out;
  }
  limited(peer, kind) { return (peer.limits[kind] || 0) > Date.now(); }
  /* Sent as time left, so a player whose clock is wrong still counts it right. */
  left(peer) {
    const out = {};
    for (const k in peer.limits) out[k] = peer.limits[k] - Date.now();
    return out;
  }

  act(peer, m) {
    const action = m.action;
    this.must(peer, action);
    const target = this.row('SELECT id, name, rank FROM devices WHERE id=?', String(m.targetId || ''));
    if (!target) throw new Refused('That player has not been here since the server started.');
    if (target.id === peer.id && (peer.rank !== 'owner' || action === 'ban' || action === 'kick')) throw new Refused('You cannot do that to yourself.');
    if (target.rank === 'owner' && target.id !== peer.id) throw new Refused("You can't use that on an owner.");
    if (target.rank === 'dev' && peer.rank !== 'owner') throw new Refused("You can't use that on a dev.");
    const now = Date.now(), staff = this.isStaff(peer), tabs = this.tabs(target.id);
    const tell = extra => {
      for (const p of tabs) this.send(p, { t: 'msg', ch: MOD, m: { id: `act-${now}-${randomText(6)}`, action, targetId: target.id, issuedAt: now, ...extra } });
    };

    if (action === 'kick') {
      this.kicks.set(target.id, now + KICK_FOR);
      for (const p of tabs) this.block(p, 'kick', now + KICK_FOR);
    } else if (action === 'chat-kick') {
      if (!staff && !this.allow('chat-kick:' + peer.id, 1, MOD_KICK_EVERY)) throw new Refused('You can only kick someone from chat once every 10 minutes.');
      if (!tabs.length) throw new Refused(`${target.name || 'That player'} is not online.`);
      tell();
    } else if (action === 'unmute') {
      this.sql.exec(`DELETE FROM limits WHERE device=? AND kind='mute'`, target.id);
      for (const p of tabs) p.limits = this.limitsOf(target.id);
      tell();
    } else {
      const kind = LIMIT_OF[action];
      let ms = m.forever ? FOREVER : Number(m.until) - Number(m.issuedAt);
      if (!(ms >= MIN)) ms = m.until ? MIN : 10 * MIN;
      if (!staff) ms = Math.min(ms, action === 'chat-mute' ? MOD_MUTE_MAX : 7 * DAY);
      const until = Math.min(now + ms, FOREVER);
      this.sql.exec('DELETE FROM limits WHERE device=? AND kind=?', target.id, kind);
      const lockUntil = kind === 'ban' && m.lock !== false ? Math.min(until, now + LOCK_MAX) : 0;
      const id = this.row(`INSERT INTO limits (kind, device, name, until, lock_until, by_name, at) VALUES (?,?,?,?,?,?,?) RETURNING id`,
        kind, target.id, target.name, until, lockUntil, peer.name, now).id;
      if (kind === 'ban') {
        this.sql.exec('INSERT OR IGNORE INTO limit_nets SELECT ?, net FROM device_nets WHERE device=? AND at>?', id, target.id, now - 30 * DAY);
        for (const p of tabs) this.block(p, 'ban', until);
      } else {
        for (const p of tabs) p.limits = this.limitsOf(target.id);
        tell({ left: until - now });
      }
    }
    this.log(peer, action, target);
    return { name: target.name };
  }

  mayManage(peer, kind) { return this.can(peer.rank, kind) || (kind === 'mute' && this.can(peer.rank, 'unmute')); }
  listLimits(peer) {
    if (!['ban', 'chat-ban', 'mute', 'image'].some(kind => this.mayManage(peer, kind))) this.must(peer, 'ban');
    const now = Date.now();
    const list = this.rows('SELECT * FROM limits WHERE until>? ORDER BY at DESC LIMIT 200', now)
      .filter(l => this.mayManage(peer, l.kind))
      .map(l => ({ id: l.id, kind: l.kind, device: l.device, name: l.name || 'Guest', by: l.by_name, at: l.at,
        left: l.until - now, forever: l.until >= FOREVER, lock: l.lock_until > now, turned: l.turned }));
    return { list };
  }
  /* The last people here, so someone can still be banned after they leave. */
  listRecent(peer) {
    this.must(peer, 'ban');
    const list = this.rows(`SELECT id, name, rank, last FROM devices WHERE name<>'' AND id<>? ORDER BY last DESC LIMIT 60`, peer.id)
      .filter(d => d.rank !== 'owner' && !this.limitsOf(d.id).ban)
      .map(d => ({ id: d.id, name: d.name, rank: this.shown(d.rank), ago: Date.now() - d.last, online: this.tabs(d.id).some(p => p.online) }));
    return { list };
  }
  lift(peer, id) {
    const l = this.row('SELECT * FROM limits WHERE id=?', id);
    if (!l) throw new Refused('That has already ended.');
    if (!this.mayManage(peer, l.kind)) this.must(peer, l.kind);
    this.sql.exec('DELETE FROM limits WHERE id=?', id);
    this.sql.exec('DELETE FROM limit_nets WHERE limit_id=?', id);
    for (const p of this.tabs(l.device)) { p.limits = this.limitsOf(l.device); this.send(p, { t: 'limits', limits: this.left(p), lifted: l.kind }); }
    this.log(peer, l.kind === 'mute' ? 'unmute' : 'un' + l.kind, { id: l.device, name: l.name });
    return { name: l.name };
  }
  setLock(peer, id, on) {
    this.must(peer, 'ban');
    const l = this.row(`SELECT * FROM limits WHERE id=? AND kind='ban'`, id);
    if (!l) throw new Refused('That ban has already ended.');
    this.sql.exec('UPDATE limits SET lock_until=? WHERE id=?', on ? Math.min(l.until, Date.now() + LOCK_MAX) : 0, id);
    return {};
  }

  /* ── the action log, for owners and devs ── */
  log(peer, action, target) {
    const entry = { id: `log-${Date.now()}-${randomText(6)}`, action, targetId: target.id || '', targetName: target.name || 'Guest',
      actorId: peer.id, actorName: peer.name || 'Guest', at: Date.now() };
    this.keep(LOG, entry, 100);
    this.cast(MOD, { action: 'log', entry }, p => this.isStaff(p));
  }

  /* ── channels ── */
  keep(ch, m, most) {
    this.sql.exec('INSERT INTO messages (ch, id, at, body) VALUES (?,?,?,?)', ch, m.id, Date.now(), JSON.stringify(m));
    this.sql.exec('DELETE FROM messages WHERE ch=? AND seq<=(SELECT seq FROM messages WHERE ch=? ORDER BY seq DESC LIMIT 1 OFFSET ?)', ch, ch, most);
    this.tidyFiles(ch);
  }

  /* ── videos, GIFs and pictures ── */
  mayAnnounceFiles(peer) {
    this.mustOwn(peer);
    if (!this.load('owner-code')) throw new Refused('Choose a new owner code first: in chat, type /setownercode and then a new code. The original one can be worked out from the page, so somebody else could put things on every screen.', 'code');
  }
  takeFile(peer, m) {
    const f = peer.file, lost = () => new Refused('Part of the file was lost on the way. Please try again.');
    if (m.do === 'start') {
      if (m.for === 'announcement' || m.for === 'background') this.mayAnnounceFiles(peer);
      else {
        this.mayTalk(peer);
        if (this.limited(peer, 'image')) throw new Refused('Your image permissions are currently revoked.');
      }
      if (!peer.name) throw new Refused('Choose a name first.');
      if (!Object.hasOwn(FILE_TYPES, String(m.type))) throw new Refused('Only GIFs, MP4 and WebM videos can be sent.');
      if (!(Number.isInteger(m.size) && m.size > 0 && m.size <= FILE_MAX)) throw new Refused(`That file is too big. The most is ${FILE_MAX / 1048576} MB.`);
      if (!this.allow('file:' + peer.id, 4, MIN)) throw new Refused("You're sending files too quickly. Try again in a minute.");
      const day = Math.floor(Date.now() / DAY);
      if (this.sentToday.day !== day) this.sentToday = { day, bytes: 0 };
      if (this.sentToday.bytes + m.size > FILES_A_DAY) throw new Refused('No more files can be sent today. Text still works.');
      this.sentToday.bytes += m.size;
      if (f) this.dropFiles('tag=?', f.tag);
      let kept = this.row('SELECT SUM(size) n FROM files').n || 0;
      while (kept + m.size > FILES_KEPT) {
        const old = this.row('SELECT tag, size FROM files WHERE ch<>? ORDER BY at LIMIT 1', WALL);
        this.dropFiles('tag=?', old.tag);
        kept -= old.size;
      }
      peer.file = { tag: randomText(24), type: m.type, size: m.size, got: 0, n: 0 };
      this.sql.exec('INSERT INTO files (tag, type, size, at) VALUES (?,?,?,?)', peer.file.tag, m.type, m.size, Date.now());
      return { tag: peer.file.tag, piece: FILE_PIECE };
    }
    // Every piece but the last is the same size, so any part of the file can be found again.
    if (m.do !== 'piece' || !f || f.tag !== m.tag || m.n !== f.n) throw lost();
    let bytes;
    try { bytes = atob(String(m.data)); } catch { throw lost(); }
    if (bytes.length !== Math.min(FILE_PIECE, f.size - f.got) || !bytes.length) throw lost();
    if (!f.n && !FILE_TYPES[f.type](bytes)) throw new Refused('That is not a file this site can show.');
    this.sql.exec('INSERT INTO file_pieces VALUES (?,?,?)', f.tag, f.n, Uint8Array.from(bytes, x => x.charCodeAt(0)).buffer);
    f.n += 1;
    f.got += bytes.length;
    return {};
  }
  /* What a message may say about a file: only one this player has just sent, whole, and has not used yet. */
  sentFile(peer, m) {
    if (!m.file) return null;
    const f = peer.file;
    if (!f || f.tag !== m.file.tag || f.got !== f.size || !this.row('SELECT 1 FROM files WHERE tag=?', f.tag)) throw new Refused('The file did not arrive. Please try again.');
    const side = n => (Number.isInteger(n) && n > 0 && n < 20000 ? n : 0);
    return { tag: f.tag, type: f.type, size: f.size, w: side(m.file.w), h: side(m.file.h) };
  }
  useFile(peer, ch, id) {
    this.sql.exec('UPDATE files SET ch=?, msg=?, whole=1 WHERE tag=?', ch, id, peer.file.tag);
    peer.file = null;
  }
  /* The site's background: one at a time, for everybody. */
  setWall(peer, m) {
    this.mayAnnounceFiles(peer);
    const file = this.sentFile(peer, m);
    if (file) this.useFile(peer, WALL, file.tag);
    this.dropFiles('ch=? AND tag<>?', WALL, file ? file.tag : '');
    this.save('wall', this.wall = file);
    for (const p of [...this.peers]) if (p.id) this.send(p, { t: 'wall', wall: file });
    this.log(peer, file ? 'wall' : 'wall-off', { name: 'Site' });
    return {};
  }
  dropFiles(where, ...args) {
    for (const { tag } of this.rows('SELECT tag FROM files WHERE ' + where, ...args)) {
      this.sql.exec('DELETE FROM file_pieces WHERE tag=?', tag);
      this.sql.exec('DELETE FROM files WHERE tag=?', tag);
    }
  }
  /* A file goes when its message does. */
  tidyFiles(ch) { this.dropFiles('ch=? AND msg NOT IN (SELECT id FROM messages WHERE ch=?)', ch, ch); }
  /* Each file has an address that cannot be guessed. It is read a piece at a time, so many people at once do not
     fill the memory, and in part when asked, which is how a video skips ahead and how an iPhone plays one at all. */
  sendFile(tag, range) {
    const f = this.row('SELECT type, size, ch FROM files WHERE tag=? AND whole=1', tag);
    const headers = { 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff' };
    if (!f) return new Response('Not here.\n', { status: 404, headers: { ...headers, 'cache-control': 'no-store' } });
    Object.assign(headers, { 'content-type': f.type, 'cache-control': `private, max-age=${f.ch === WALL ? 2592000 : 86400}, immutable`, 'accept-ranges': 'bytes' });
    let from = 0, to = f.size - 1;
    const asked = /^bytes=(\d*)-(\d*)$/.exec(range || '');
    if (asked && (asked[1] || asked[2])) {
      if (asked[1]) { from = Number(asked[1]); if (asked[2]) to = Math.min(to, Number(asked[2])); }
      else from = Math.max(0, f.size - Number(asked[2]));
      if (from > to) return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${f.size}` } });
      headers['content-range'] = `bytes ${from}-${to}/${f.size}`;
    }
    const status = headers['content-range'] ? 206 : 200;
    const { readable, writable } = new FixedLengthStream(to - from + 1);
    new ReadableStream({
      pull: c => {
        if (from > to) return c.close();
        const n = Math.floor(from / FILE_PIECE), r = this.row('SELECT piece FROM file_pieces WHERE tag=? AND n=?', tag, n);
        if (!r) return c.error(new Error('deleted'));
        const part = new Uint8Array(r.piece).subarray(from - n * FILE_PIECE, to + 1 - n * FILE_PIECE);
        from += part.length;
        c.enqueue(part);
      },
    }).pipeTo(writable).catch(() => {});                     // they stopped watching
    return new Response(readable, { status, headers });
  }

  /* The other person in a private conversation, or refused if it isn't yours. */
  dmPartner(peer, ch) {
    const ids = ch.slice(DM.length).split('--');
    if (ids.length !== 2 || !ids.includes(peer.id)) throw new Refused('That conversation is not yours.');
    return ids[0] === peer.id ? ids[1] : ids[0];
  }
  subscribe(peer, ch) {
    if (ch.startsWith(DM)) this.dmPartner(peer, ch);
    else if (ch === TEAM) this.mustBeOnTeam(peer);
    else if (ch.startsWith(INBOX) ? ch !== INBOX + peer.id : ![CHAT, MOD, USERS, ANNOUNCE].includes(ch)) throw new Refused('No such channel.');
    if (ch === USERS && !peer.name) throw new Refused('Choose a name first.');
    if (peer.subs.size > 60) throw new Refused('Too many channels.');
    const fresh = !peer.subs.has(ch);
    peer.subs.add(ch);
    // Somebody new sees everyone's money and colours at once.
    if (ch === MOD && fresh) for (const { out } of this.shows.values()) this.send(peer, { t: 'msg', ch, m: { ...out, issuedAt: Date.now() } });
    if (ch.startsWith(INBOX) && fresh) {
      // Hand over any word left while they were away. The page then fetches the conversation.
      for (const r of this.rows('SELECT body FROM messages WHERE ch=? ORDER BY seq', ch)) this.send(peer, { t: 'msg', ch, m: JSON.parse(r.body) });
      this.sql.exec('DELETE FROM messages WHERE ch=?', ch);
    }
    if (ch !== USERS) return {};
    if (!peer.online) {
      const first = !this.tabs(peer.id).some(p => p.online);
      peer.online = true;
      if (first) this.presence('join', peer);
    }
    const seen = new Set();
    return { roster: [...this.peers].filter(p => p.online && !seen.has(p.id) && seen.add(p.id)).map(p => this.card(p)) };
  }
  unsubscribe(peer, ch) {
    peer.subs.delete(ch);
    if (ch === USERS) this.offline(peer);
    return {};
  }
  history(peer, ch, n) {
    if (ch === MOD) {
      const list = [this.ranksFor(peer)];
      if (peer.rank === 'owner') list.push({ action: 'modcode', id: 'modcode', code: this.load('mod-code') || DEFAULT_MOD_CODE, issuedAt: 1 });
      if (this.isStaff(peer)) for (const r of this.rows('SELECT body FROM messages WHERE ch=? ORDER BY seq', LOG)) list.push({ action: 'log', entry: JSON.parse(r.body) });
      return { list };
    }
    if (ch.startsWith(DM)) this.dmPartner(peer, ch);
    else if (ch === TEAM) this.mustBeOnTeam(peer);
    else if (ch !== CHAT || this.limited(peer, 'chat-ban')) return { list: [] };
    const most = Math.max(1, Math.min(100, Number(n) || 100));
    return { list: this.rows('SELECT body FROM messages WHERE ch=? ORDER BY seq DESC LIMIT ?', ch, most).reverse().map(r => JSON.parse(r.body)),
      ...(ch === TEAM && { locked: this.teamLocked }) };
  }

  /* ── the team room: mods, devs and owners, with the owners in charge ── */
  mustBeOnTeam(peer) { if (!this.onTeam(peer)) throw new Refused('The team room is for mods, devs and owners.'); }
  castTeam(m) { this.cast(TEAM, m, p => this.onTeam(p)); }   // asked every time, so losing a rank works at once
  runTeam(peer, m) {
    this.mustOwn(peer);
    const issuedAt = Date.now();
    if (m.action === 'delete') {
      this.sql.exec('DELETE FROM messages WHERE ch=? AND id=?', TEAM, String(m.messageId || ''));
      this.tidyFiles(TEAM);
      this.castTeam({ action: 'delete', messageId: String(m.messageId || ''), issuedAt });
    } else if (m.action === 'clear') {
      this.sql.exec('DELETE FROM messages WHERE ch=?', TEAM);
      this.tidyFiles(TEAM);
      this.castTeam({ action: 'clear', issuedAt });
    } else if (m.action === 'lock') {
      this.save('team-locked', this.teamLocked = !!m.on);
      this.castTeam({ action: 'lock', on: this.teamLocked, issuedAt });
    } else throw new Refused('Unknown command.');
    return {};
  }

  /* ── private messages, for owners only ──
     The original owner code can be worked out from the page, so it is not enough for this. */
  mustReadDms(peer) {
    this.mustOwn(peer);
    if (!this.load('owner-code')) throw new Refused('Choose a new owner code first. The original one can be worked out from the page, so somebody else could use it to read these.', 'code');
    if (!this.allow('dms:' + peer.id, 20, 500)) throw new Refused('Slow down a little.');
  }
  listDms(peer) {
    this.mustReadDms(peer);
    peer.watch = '';
    // The range is every channel name that starts with DM, found through the index.
    const list = this.rows(`SELECT ch, COUNT(*) n, MAX(at) at FROM messages WHERE ch>? AND ch<? AND at>=? GROUP BY ch ORDER BY at DESC LIMIT 100`, DM, DM + '{', this.dmsSince)
      .map(r => ({ ...r, who: r.ch.slice(DM.length).split('--') })).filter(r => !r.who.includes(peer.id))
      .map(r => ({ ch: r.ch, n: r.n, ago: Date.now() - r.at, who: r.who.map(id => this.row('SELECT id, name, rank FROM devices WHERE id=?', id) || { id, name: '', rank: '' })
        .map(d => ({ id: d.id, name: d.name || 'Guest', rank: this.shown(d.rank) })) }));
    return { list };
  }
  readDm(peer, ch) {
    this.mustReadDms(peer);
    if (!ch.startsWith(DM)) throw new Refused('No such conversation.');
    peer.watch = ch;                                         // and what is sent from now on, as it is sent
    return { list: this.rows('SELECT body FROM messages WHERE ch=? AND at>=? ORDER BY seq', ch, this.dmsSince).map(r => JSON.parse(r.body)) };
  }

  publish(peer, ch, m) {
    if (ch === MOD) return this.moderate(peer, m);
    if (ch === ANNOUNCE) {
      this.must(peer, 'announcement');
      const text = String(m.text || '').trim().slice(0, 200), id = String(m.id || randomText(10)).slice(0, 80);
      if (m.file) this.mayAnnounceFiles(peer);
      const file = this.sentFile(peer, m);
      if (!text && !file) throw new Refused('There is nothing to announce.');
      if (file) this.useFile(peer, ANNOUNCE, id);
      this.cast(ANNOUNCE, { id, from: peer.name, text, sentAt: Date.now(), ...(file && { file }) });
      return {};
    }
    if (ch === TEAM) {
      this.mustBeOnTeam(peer);
      if (m.action) return this.runTeam(peer, m);
      if (this.teamLocked && peer.rank !== 'owner') throw new Refused('An owner has locked the team room.');
    }
    if (ch === CHAT && m.action === 'chat-delete') return this.deleteChat(peer, String(m.messageId || ''));
    if (ch.startsWith(INBOX)) {
      this.mayTalk(peer);
      this.cast(ch, { fromId: peer.id, fromName: peer.name, fromRank: this.shown(peer.rank), fromPfp: peer.pfp, msgId: String(m.msgId || '').slice(0, 80), sentAt: Date.now() });
      return {};
    }
    const to = ch.startsWith(DM) ? this.dmPartner(peer, ch) : '';
    if (!to && ch !== CHAT && ch !== TEAM) throw new Refused('No such channel.');
    this.mayTalk(peer);
    const image = typeof m.image === 'string' && m.image.length <= 31000 && IMAGE.test(m.image) ? m.image : '';
    if ((image || m.file) && this.limited(peer, 'image')) throw new Refused('Your image permissions are currently revoked.');
    const text = String(m.text || '').trim().slice(0, 300);
    const file = this.sentFile(peer, m);
    if (!text && !image && !file) throw new Refused('There is nothing to send.');
    if (!this.allow('talk:' + peer.id, 6, 1200)) throw new Refused("You're sending messages too quickly.");
    // Who sent it comes from the connection, never from the message.
    const id = String(m.id || '').startsWith(peer.id + '-') ? String(m.id).slice(0, 80) : `${peer.id}-${randomText(10)}`;
    if (this.row('SELECT 1 FROM messages WHERE ch=? AND id=?', ch, id)) return {};
    const out = { id, fromId: peer.id, name: peer.name || 'Guest', rank: this.shown(peer.rank), pfp: peer.pfp, text, sentAt: Date.now(), api: 2 };
    if (to) out.toId = to;
    if (EFFECTS.includes(m.fx)) out.fx = m.fx;
    if (image) { out.image = image; out.imageName = String(m.imageName || 'image').slice(0, 80); }
    if (file) { out.file = file; this.useFile(peer, ch, id); }
    this.keep(ch, out, 100);
    if (to && !this.tabs(to).length) {
      // Nobody home, so leave word, once per sender. It says who wrote, never what.
      this.sql.exec('DELETE FROM messages WHERE ch=? AND id=?', INBOX + to, peer.id);
      this.keep(INBOX + to, { id: peer.id, fromId: peer.id, fromName: peer.name, fromRank: this.shown(peer.rank), fromPfp: peer.pfp, msgId: id, sentAt: out.sentAt }, 20);
    }
    if (ch === TEAM) this.castTeam(out);
    else this.cast(ch, out, to ? null : p => !this.limited(p, 'chat-ban'));
    if (to) for (const p of [...this.peers]) if (p.watch === ch && p.rank === 'owner') this.send(p, { t: 'msg', ch: 'dm-watch', m: out });
    return {};
  }
  mayTalk(peer) {
    if (this.limited(peer, 'chat-ban')) throw new Refused('You are banned from chat right now.');
    if (this.limited(peer, 'mute')) throw new Refused('You are muted in chat right now.');
  }
  deleteChat(peer, id) {
    this.must(peer, 'delmsg');
    const r = this.row('SELECT body FROM messages WHERE ch=? AND id=?', CHAT, id);
    const old = r ? JSON.parse(r.body) : null;
    if (old && (old.rank === 'owner' || old.rank === 'dev') && peer.rank !== 'owner') throw new Refused("You can't delete an owner's message.");
    this.sql.exec('DELETE FROM messages WHERE ch=? AND id=?', CHAT, id);
    this.tidyFiles(CHAT);
    this.cast(CHAT, { action: 'chat-delete', messageId: id, issuedAt: Date.now(), api: 2 });   // pages drop anything without the number
    this.log(peer, 'chat-delete', old ? { id: old.fromId, name: old.name } : {});
    return {};
  }

  moderate(peer, m) {
    const now = Date.now();
    switch (m.action) {
      case 'lb': case 'shop': {      // what a player's money and colours look like to others
        if (!peer.online || !this.allow(m.action + ':' + peer.id, 4, 4000)) return {};
        const { pfp, id, issuedAt, ...rest } = m;              // everyone already has the picture from the roster
        const looks = JSON.stringify({ ...rest, peerName: peer.name }), key = m.action + ':' + peer.id;
        if (looks.length > 2500) return {};
        // Pages repeat this every 20 seconds. Pass it on when it changes, and now and then so it stays fresh.
        const last = this.shows.get(key);
        if (last && last.looks === looks && now - last.at < 2 * MIN) return {};
        const out = { ...rest, id: `${key}-${now}`, issuedAt: now, peerId: peer.id, peerName: peer.name };
        this.shows.set(key, { looks, at: now, out });
        this.cast(MOD, out);
        return {};
      }
      case 'kick': case 'ban': case 'chat-ban': case 'chat-kick': case 'mute': case 'chat-mute': case 'unmute': case 'image':
        return this.act(peer, m);
      case 'clear':
        this.must(peer, 'clear');
        this.sql.exec('DELETE FROM messages WHERE ch=?', CHAT);
        this.tidyFiles(CHAT);
        this.cast(MOD, { id: String(m.id || now).slice(0, 80), action: 'clear', issuedAt: now });
        return {};
      case 'ranks': return this.saveRanks(peer, m);
      case 'rank': {
        const rank = String(m.rank || ''), id = String(m.targetId || '');
        if (!(id === peer.id && !rank)) this.mustOwn(peer);    // anyone may give up their own rank
        const target = this.row('SELECT id, name, rank FROM devices WHERE id=?', id);
        if (!target) throw new Refused('That player has not been here since the server started.');
        if (target.rank === 'owner' && id !== peer.id) throw new Refused("You can't use that on an owner.");
        if (rank && !this.shown(rank)) throw new Refused('That rank does not exist.');
        if (rank !== target.rank) {
          this.setRank(id, rank);
          this.log(peer, rank ? 'rank-give' : (id === peer.id ? 'dropowner' : 'rank-clear'), target);
        }
        return {};
      }
      case 'modcode': return this.changeCode(peer, 'mod', m.code);
      case 'money': {
        this.mustOwn(peer);
        if (m.targetId === peer.id) return {};                 // the owner's own page has already applied it
        const tabs = this.tabs(String(m.targetId));
        if (!tabs.length) throw new Refused('That player is not online.');
        const out = { id: `money-${now}-${randomText(6)}`, action: 'money', mode: String(m.mode), amount: m.amount, targetId: tabs[0].id,
          actorId: peer.id, actorName: peer.name, issuedAt: now };
        this.send(tabs[0], { t: 'msg', ch: MOD, m: out });     // one tab only: they share one wallet
        this.log(peer, 'money-' + out.mode, tabs[0]);
        return {};
      }
      case 'log':                    // the server logs everything it carries out; these two happen in the page
        this.mustOwn(peer);
        if (m.entry && ['rank-create', 'rank-delete'].includes(m.entry.action)) {
          this.log(peer, m.entry.action, { id: String(m.entry.targetId || ''), name: String(m.entry.targetName || '').slice(0, 40) });
        }
        return {};
      case 'log-clear':
        if (!this.isStaff(peer)) this.mustOwn(peer);
        this.sql.exec('DELETE FROM messages WHERE ch=?', LOG);
        this.cast(MOD, { id: `logclear-${now}`, action: 'log-clear', issuedAt: now }, p => this.isStaff(p));
        return {};
    }
    throw new Refused('Unknown command.');
  }
}

/* ── text and codes ── */
const hex = buffer => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join('');
async function sha256(text) { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))); }
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // none that look alike
function randomText(n, letters = 'abcdefghijklmnopqrstuvwxyz0123456789') {
  // Bytes past the last whole multiple are skipped, so every letter is equally likely.
  const fair = 256 - 256 % letters.length;
  let out = '';
  while (out.length < n) for (const b of crypto.getRandomValues(new Uint8Array(n * 2))) if (b < fair && out.length < n) out += letters[b % letters.length];
  return out;
}
async function codeDigest(code) {
  let bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(CODE_SALT + code));
  for (let i = 1; i < CODE_ROUNDS; i++) bytes = await crypto.subtle.digest('SHA-256', bytes);
  return hex(bytes);
}
