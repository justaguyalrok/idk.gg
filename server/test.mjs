/* Checks the server's rules in Cloudflare's own runtime. README.md says how to run this.
   Each player is a bare connection, so it can also try what the site never would. */
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { WebSocket } from 'ws';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { createServer } from 'node:http';

const here = dirname(fileURLToPath(import.meta.url));
// Stands in for the live site, which the server looks at to learn the newest version.
const site = { text: 'nothing here', changed: 0, down: false };
const web = createServer((q, r) => {
  if (site.down) r.statusCode = 500;
  if (site.changed) r.setHeader('last-modified', new Date(site.changed).toUTCString());
  r.end(site.text);
}).listen(0, '127.0.0.1');
await new Promise(r => web.once('listening', r));
const mf = new Miniflare(convertV4MiniflareOptions({
  modules: true, rootPath: here, modulesRoot: here, scriptPath: `${here}/worker.js`, compatibilityDate: '2026-12-01',
  durableObjects: { HUB: { className: 'Hub', useSQLite: true } }, 
  bindings: { OWNER_CODE: 'owner-test-code', SITE: `http://127.0.0.1:${web.address().port}/`, LOOK_EVERY: '1' },
}));
const { port } = await mf.ready;

const CHAT = 'idkgg-live-chat-v2', MOD = 'idkgg-moderation-v2', USERS = 'idkgg-live-users-v2', ANNOUNCE = 'idkgg-announce-v2';
const PRIVATE = (a, b) => 'idkgg-dm-v2-' + [a.id, b.id].sort().join('--');
const SCHOOL = '203.0.113.7', HOME = '198.51.100.20', PHONE = '192.0.2.77';
const TEAM = 'idkgg-team-v1';
const MIN = 60000;
const pause = ms => new Promise(r => setTimeout(r, ms || 120));

let passed = 0, failed = 0;
function is(what, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) return passed++;
  failed++;
  console.log(`FAILED: ${what}\n  got   ${JSON.stringify(got)}\n  want  ${JSON.stringify(want)}`);
}

/* Connect from an address. `block` is set when the server refuses. */
function connect(address, hello = {}) {
  return new Promise((done, fail) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'CF-Connecting-IP': address } });
    const waiting = new Map(), c = { heard: [], block: null, closed: 0 };
    let n = 0;
    c.ask = (t, data) => new Promise(answer => {
      const i = ++n;
      waiting.set(i, answer);
      socket.send(JSON.stringify({ i, t, ...data }));
      setTimeout(() => answer({ ok: false, error: 'no reply' }), 2500);
    });
    c.publish = (ch, m) => c.ask('pub', { ch, m });
    c.act = (action, on, more) => c.publish(MOD, { action, targetId: on.id, issuedAt: 5, until: 5 + 10 * MIN, ...more });
    c.on = ch => c.heard.filter(h => h.t === 'msg' && h.ch === ch).map(h => h.m);
    c.raw = text => socket.send(text);
    c.leave = () => socket.close();
    socket.on('error', fail);
    socket.on('close', code => { c.closed = code; });
    socket.on('message', data => {
      const m = JSON.parse(data);
      if (m.i) return waiting.get(m.i)(m);
      c.heard.push(m);
      if (m.t === 'block') { c.block = m; done(c); }
      if (m.t === 'old') { c.old = true; done(c); }
    });
    socket.on('open', async () => {
      const r = await c.ask('hello', hello);
      Object.assign(c, { id: r.id, rank: r.rank, token: r.token || hello.token, saved: [r.rev, r.tag], wall: r.wall });
      done(c);
    });
  });
}
async function player(address, name, hello) {
  const c = await connect(address, hello);
  if (c.block) return c;
  c.named = await c.ask('me', { name });
  for (const ch of [CHAT, MOD, ANNOUNCE, USERS]) c[ch] = await c.ask('sub', { ch });
  return c;
}

/* Arriving */
const owner = await player(SCHOOL, 'Boss', { id: 'idkgg-owner1-aaaaaaa' });
is('an old id is kept', owner.id, 'idkgg-owner1-aaaaaaa');
is('nobody starts with a rank', owner.rank, '');
is('a wrong code is refused', (await owner.ask('code', { code: 'nope' })).ok, false);
is('the owner code works', (await owner.ask('code', { code: 'owner-test-code' })).rank, 'owner');
const bob = await player(SCHOOL, 'Bob'), amy = await player(SCHOOL, 'Amy'), zed = await player(HOME, 'Zed');
is('everyone is on the list', zed[USERS].roster.map(u => u.name).sort(), ['Amy', 'Bob', 'Boss', 'Zed']);
const thief = await connect(HOME, { id: owner.id });
is("somebody else's id cannot be taken", !!thief.id && thief.id !== owner.id, true);
thief.leave();

/* What a player with no rank may not do */
for (const a of ['ban', 'kick', 'mute', 'chat-ban', 'chat-mute', 'chat-kick', 'image', 'unmute']) is(`a player cannot ${a}`, (await bob.act(a, amy)).ok, false);
is('...or hand out money', (await bob.publish(MOD, { action: 'money', mode: 'give', amount: 5, targetId: amy.id })).ok, false);
is('...or make themselves owner', (await bob.publish(MOD, { action: 'rank', targetId: bob.id, rank: 'owner' })).ok, false);
is('...or change ranks', (await bob.publish(MOD, { action: 'ranks', defs: [] })).ok, false);
is('...or clear the chat', (await bob.publish(MOD, { action: 'clear' })).ok, false);
is('...or announce', (await bob.publish(ANNOUNCE, { text: 'x' })).ok, false);
for (const [t, data] of [['bans'], ['recent'], ['lift', { id: 1 }], ['lock', { id: 1 }], ['setcode', { which: 'owner', code: 'mine-now-123' }]]) is(`...or ask for ${t}`, (await bob.ask(t, data)).ok, false);

/* Chat */
await bob.publish(CHAT, { id: bob.id + '-1', fromId: owner.id, name: 'Boss', rank: 'owner', text: 'I am the owner' });
await pause();
const heard = amy.on(CHAT)[0];
is('a faked sender is corrected', [heard.fromId === bob.id, heard.name, heard.rank], [true, 'Bob', '']);
is('a player cannot delete a message', (await amy.publish(CHAT, { action: 'chat-delete', messageId: bob.id + '-1' })).ok, false);
is('an owner can', (await owner.publish(CHAT, { action: 'chat-delete', messageId: bob.id + '-1' })).ok, true);
is('and it leaves the history', (await zed.ask('hist', { ch: CHAT })).list.length, 0);
is('a picture must be a picture', (await amy.publish(CHAT, { image: 'data:image/svg+xml,<svg onload=alert(1)>' })).ok, false);

/* Private messages */
const pair = PRIVATE(amy, zed);
await zed.ask('sub', { ch: pair });
await amy.publish(pair, { text: 'hush' });
await pause();
is('a private message arrives', zed.on(pair).map(m => m.text), ['hush']);
is('nobody else can listen', (await bob.ask('sub', { ch: pair })).ok, false);
is('nobody else can read it', (await bob.ask('hist', { ch: pair })).ok, false);
is('nobody else can write in it', (await bob.publish(pair, { text: 'boo' })).ok, false);

// ... to somebody who is away
const dot = await player('192.0.2.31', 'Dot'), INBOX = `idkgg-dminbox-v2-${dot.id}`;
dot.leave(); await pause(200);
for (const text of ['are you there', 'never mind']) await zed.publish(PRIVATE(zed, dot), { text });
const dot2 = await player('192.0.2.31', 'Dot', { token: dot.token });
await dot2.ask('sub', { ch: INBOX });
is('word is left for somebody who is away', dot2.on(INBOX).map(m => [m.fromName, m.fromId === zed.id]), [['Zed', true]]);
is('it does not say what was written', /there|never/.test(JSON.stringify(dot2.on(INBOX))), false);
is('the messages are waiting', (await dot2.ask('hist', { ch: PRIVATE(zed, dot) })).list.map(m => m.text), ['are you there', 'never mind']);
await zed.publish(PRIVATE(zed, dot), { text: 'oh, hello' });
dot2.leave(); await pause(200);
const dot3 = await player('192.0.2.31', 'Dot', { token: dot.token });
await dot3.ask('sub', { ch: INBOX });
is('word is given once, and not left for somebody who was there', dot3.on(INBOX), []);
dot3.leave();

/* Mutes, chat bans and pictures */
await owner.act('mute', bob);
await pause();
is('a muted player is told', Math.round(bob.on(MOD).find(m => m.action === 'mute').left / MIN), 10);
is('and cannot chat', (await bob.publish(CHAT, { text: 'hi' })).ok, false);
await owner.act('unmute', bob);
is('until unmuted', (await bob.publish(CHAT, { text: 'free' })).ok, true);
await owner.act('chat-ban', bob);
await amy.publish(CHAT, { text: 'secret plan' });
await pause();
is('a chat ban hides the chat too', bob.on(CHAT).some(m => m.text === 'secret plan'), false);
await owner.ask('lift', { id: (await owner.ask('bans')).list[0].id });
await owner.act('image', bob);
is('pictures can be refused', (await bob.publish(CHAT, { image: 'data:image/png;base64,AAAA' })).ok, false);
is('while words are allowed', (await bob.publish(CHAT, { text: 'ok' })).ok, true);

/* Kicks */
await owner.act('kick', bob);
await pause();
is('a kick throws them out', [bob.block.kind, bob.closed], ['kick', 4003]);
is('and they have to wait', (await connect(SCHOOL, { token: bob.token })).block.kind, 'kick');

/* Bans, and every way round one */
const spy = await player(SCHOOL, 'Spy'), spy2 = await player(PHONE, 'Spy', { token: spy.token });
await owner.act('ban', spy, { until: 5 + 60 * MIN });
await pause();
is('a ban closes every tab', [spy.block.kind, spy2.block.kind, Math.round(spy.block.left / MIN)], ['ban', 'ban', 60]);
is('refreshing fails', (await connect(SCHOOL, { token: spy.token })).block.kind, 'ban');
is('another network fails', (await connect(HOME, { token: spy.token })).block.kind, 'ban');
is('clearing the browser fails', (await connect(SCHOOL)).block.kind, 'network');
is('clearing it on their other network fails', (await connect(PHONE)).block.kind, 'network');
is('their old id fails', (await connect(SCHOOL, { id: spy.id })).block.kind, 'network');
is('even said to be from before the server', (await connect(SCHOOL, { id: spy.id, before: true })).block.kind, 'network');
is('somebody who really is from before gets in', (await connect(SCHOOL, { id: 'idkgg-old1-ccccccc', before: true })).id, 'idkgg-old1-ccccccc');
is('the public mod code does not open the door', (await connect(SCHOOL, { code: '2689:(' })).block.badCode, true);
is('their name is refused elsewhere', (await player('192.0.2.200', 'spy')).named.why, 'name');
is('people who were here before are fine', (await connect(SCHOOL, { token: amy.token })).id, amy.id);
is('an owner on a new browser can get in', (await connect(SCHOOL, { code: 'owner-test-code' })).rank, 'owner');
const [ban] = (await owner.ask('bans')).list.filter(l => l.name === 'Spy');
is('the list says who and how many', [ban.kind, ban.by, ban.lock, ban.turned >= 3], ['ban', 'Boss', true, true]);
await owner.ask('lock', { id: ban.id, on: false });
is('the network can be opened again', !!(await connect(SCHOOL)).id, true);
is('without letting them in', (await connect(SCHOOL, { token: spy.token })).block.kind, 'ban');
await owner.ask('lift', { id: ban.id });
is('until they are unbanned', (await connect(SCHOOL, { token: spy.token })).id, spy.id);
zed.leave();
await pause();
await owner.act('ban', zed, { forever: true });
is('somebody who has left can be banned', (await connect(HOME, { token: zed.token })).block.forever, true);
await owner.act('ban', await player('2001:db8:1:2::5', 'Six'));
is('one home, many IPv6 addresses', (await connect('2001:db8:1:2:aaaa::9')).block.kind, 'network');
is('but not next door', !!(await connect('2001:db8:1:3::5')).id, true);

/* Ranks */
const mod = await player('192.0.2.10', 'Moddy'), dev = await player('192.0.2.11', 'Devvy');
const bouncer = await player('192.0.2.12', 'Bouncy'), pleb = await player('192.0.2.13', 'Pleb');
await mod.ask('code', { code: '2689:(' });
is('a mod cannot ban', (await mod.act('ban', pleb)).ok, false);
await mod.act('chat-mute', pleb, { until: 5 + 999 * MIN });
await pause();
is('and mutes for 3 minutes at most', Math.round(pleb.on(MOD).find(m => m.action === 'chat-mute').left / MIN), 3);
is('and chat-kicks', (await mod.act('chat-kick', pleb)).ok, true);
is('but not again straight away', (await mod.act('chat-kick', pleb)).ok, false);
await owner.publish(MOD, { action: 'rank', targetId: dev.id, rank: 'dev' });
is('a dev cannot touch an owner', (await dev.act('ban', owner)).ok, false);
is('or hand out ranks', (await dev.publish(MOD, { action: 'rank', targetId: pleb.id, rank: 'mod' })).ok, false);
const rank = { id: 'cr_x1', name: 'Bouncer', color: '#ff0000', commands: ['ban', 'image'], code: 'letmein', enabled: true, updatedAt: 10 };
await owner.publish(MOD, { action: 'ranks', defs: [rank], modEnabled: true });
const seen = (await mod.ask('hist', { ch: MOD })).list[0].defs[0];
is('rank codes are only shown to owners', [seen.code, seen.commands], ['', ['ban']]);
await bouncer.ask('code', { code: 'letmein' });
is('a custom rank can do what was ticked', (await bouncer.act('ban', mod, { lock: false })).ok, true);
is('and nothing else', (await bouncer.act('kick', pleb)).ok, false);
is('and not to a dev', (await bouncer.act('ban', dev)).ok, false);
await owner.publish(MOD, { action: 'ranks', defs: [{ ...rank, code: '', enabled: false, updatedAt: 11 }], modEnabled: true });
is('switching a rank off works at once', (await bouncer.act('ban', pleb)).ok, false);
is('an owner cannot ban themselves', (await owner.act('ban', owner)).ok, false);

/* Codes */
is('a short code is refused', (await owner.ask('setcode', { which: 'owner', code: 'abc' })).ok, false);
await owner.ask('setcode', { which: 'mod', code: 'new-mod-code' });
is('a replaced code stops working', (await amy.ask('code', { code: '2689:(' })).ok, false);
const crony = await player('192.0.2.50', 'Crony'), helper = await player('192.0.2.51', 'Helper');
await crony.ask('code', { code: 'owner-test-code' });
await owner.publish(MOD, { action: 'rank', targetId: helper.id, rank: 'dev' });
is('an owner cannot be removed by another', (await owner.publish(MOD, { action: 'rank', targetId: crony.id, rank: '' })).ok, false);
is('private messages stay shut while the original owner code works', (await owner.ask('dms')).why, 'code');
await owner.ask('setcode', { which: 'owner', code: 'a-new-owner-code' });
is('but a new owner code signs the others out', [(await crony.act('kick', amy)).ok, (await owner.ask('bans')).ok, (await helper.ask('bans')).ok], [false, true, true]);
is('and lets them back in', (await crony.ask('code', { code: 'a-new-owner-code' })).rank, 'owner');
is('two ranks cannot share a code', (await owner.ask('setcode', { which: 'dev', code: 'new-mod-code' })).ok, false);
const crook = await connect('192.0.2.99');
let guesses = 0;
for (let i = 0; i < 40; i++) if ((await crook.ask('code', { code: 'guess' + i })).error === 'That code is not valid.') guesses++;
is('guessing codes is cut short', guesses, 25);

/* The team room. By now: owner and Crony are owners, Helper is a dev, Amy and Eve's friends are nobody */
const guard = await player('192.0.2.70', 'Guard'), nosy = await player('192.0.2.71', 'Nosy');
await owner.publish(MOD, { action: 'rank', targetId: guard.id, rank: 'mod' });
is('mods, devs and owners may come in', [(await guard.ask('sub', { ch: TEAM })).ok, (await helper.ask('sub', { ch: TEAM })).ok, (await owner.ask('sub', { ch: TEAM })).ok], [true, true, true]);
is('nobody else may', [(await nosy.ask('sub', { ch: TEAM })).ok, (await nosy.ask('hist', { ch: TEAM })).ok, (await nosy.publish(TEAM, { text: 'hi' })).ok], [false, false, false]);
await guard.publish(TEAM, { id: guard.id + '-t1', text: 'anyone here?' });
await helper.publish(TEAM, { id: helper.id + '-t2', text: 'me' });
await pause();
is('the team hears it', [owner, helper, guard].map(c => c.on(TEAM).length), [2, 2, 2]);
is('nobody else does', [...nosy.on(TEAM), ...nosy.on(CHAT)].some(m => /anyone here/.test(m.text)), false);
is('it is still there later', (await guard.ask('hist', { ch: TEAM })).list.map(m => m.text), ['anyone here?', 'me']);
is('only owners run it', [(await helper.publish(TEAM, { action: 'clear' })).ok, (await guard.publish(TEAM, { action: 'lock', on: true })).ok, (await guard.publish(TEAM, { action: 'delete', messageId: guard.id + '-t1' })).ok], [false, false, false]);
await owner.publish(TEAM, { action: 'delete', messageId: guard.id + '-t1' });
await owner.publish(TEAM, { action: 'lock', on: true });
is('a deleted message is gone, and it says when it is locked', [(await guard.ask('hist', { ch: TEAM })).list.length, (await guard.ask('hist', { ch: TEAM })).locked], [1, true]);
is('a locked room is for owners to write in', [(await guard.publish(TEAM, { text: 'x' })).ok, (await helper.publish(TEAM, { text: 'x' })).ok, (await owner.publish(TEAM, { text: 'quiet please' })).ok], [false, false, true]);
await owner.publish(TEAM, { action: 'lock', on: false });
await owner.publish(MOD, { action: 'rank', targetId: guard.id, rank: '' });
await owner.publish(TEAM, { text: 'after he left' }); await pause();
is('losing the rank means losing the room at once', [guard.on(TEAM).some(m => m.text === 'after he left'), (await guard.ask('hist', { ch: TEAM })).ok], [false, false]);
await owner.publish(TEAM, { action: 'clear' });
is('an owner can empty it', (await owner.ask('hist', { ch: TEAM })).list, []);

/* Owners and private messages */
const secret = PRIVATE(nosy, guard);
await nosy.publish(secret, { text: 'meet at the pool' });
const found = (await owner.ask('dms')).list.find(c => c.ch === secret);
is('an owner sees who is talking', [found.n, found.who.map(w => w.name).sort()], [1, ['Guard', 'Nosy']]);
is('and can read it', (await owner.ask('readdm', { ch: secret })).list.map(m => m.text), ['meet at the pool']);
await guard.publish(secret, { text: 'ok' }); await pause();
is('and what follows, as it is sent', owner.on('dm-watch').map(m => m.text), ['ok']);
is('the two are not sent anything odd', nosy.on('dm-watch').length + guard.on('dm-watch').length, 0);
is('devs and players may not', [(await helper.ask('dms')).ok, (await helper.ask('readdm', { ch: secret })).ok, (await amy.ask('dms')).ok, (await amy.ask('readdm', { ch: secret })).ok], [false, false, false, false]);
is('nor can they listen in or fetch it', [(await helper.ask('sub', { ch: secret })).ok, (await helper.ask('hist', { ch: secret })).ok, (await helper.ask('sub', { ch: 'dm-watch' })).ok], [false, false, false]);
is('reading works for conversations alone', (await owner.ask('readdm', { ch: 'log' })).ok, false);
await owner.ask('dms'); await guard.publish(secret, { text: 'later' }); await pause();
is('it stops when the owner looks away', owner.on('dm-watch').length, 1);

/* Saved progress */
const WALLET = 'idkgg_wallet_v1', rich = '{"t":5,"balance":123456}';
const eve = await player('192.0.2.60', 'Eve');
is('nothing is saved at first', (await eve.ask('load')).rev, 0);
is('progress is saved', (await eve.ask('save', { rev: 0, was: '', tag: 'one', set: { [WALLET]: rich, orion_favs: '[1,2]', something_else: 'x' } })).rev, 1);
const eve2 = await connect('192.0.2.60', { token: eve.token });
is('which the greeting shows', eve2.saved, [1, 'one']);
is('and is there on coming back', (await eve2.ask('load')).data, { [WALLET]: rich, orion_favs: '[1,2]' });
is('one thing can be changed or dropped', (await eve2.ask('save', { rev: 1, was: 'one', tag: 'two', set: { orion_favs: null, orion_theme_hue: '90' } })).rev, 2);
is('a page that is behind may not put its old money back', (await eve.ask('save', { rev: 1, was: 'one', tag: 'old', set: { [WALLET]: '{"t":9,"balance":999999}' } })).stale, true);
is('nor one that only guesses the number', (await eve.ask('save', { rev: 2, was: 'old', tag: 'old', set: { [WALLET]: '{}' } })).stale, true);
is('the rest stays', (await eve2.ask('load')).data, { [WALLET]: rich, orion_theme_hue: '90' });
is('there is a limit', (await eve2.ask('save', { rev: 2, was: 'two', tag: 'big', set: { orion_disguise_img: 'x'.repeat(305000) } })).ok, false);
is('nobody else sees it', (await amy.ask('load')).data, {});
eve.leave(); eve2.leave(); await pause();
const eve4 = await connect('192.0.2.60', { token: eve.token });
is('kept after everybody has left', [eve4.saved, (await eve4.ask('load')).data[WALLET]], [[2, 'two'], rich]);
const { code: key } = await eve4.ask('savecode');
is('a save code', /^([A-HJKMNP-Z2-9]{4}-){2}[A-HJKMNP-Z2-9]{4}$/.test(key), true);
const lab = await player('192.0.2.61', 'Newcomer');
is('a wrong save code', (await lab.ask('login', { code: 'AAAA-BBBB-CCCC' })).ok, false);
const pass = await lab.ask('login', { code: key.toLowerCase().replace(/-/g, ' ') });
const eve3 = await connect('192.0.2.61', { token: pass.token });
is('the code brings them back on another computer', [eve3.id === eve.id, (await eve3.ask('load')).data[WALLET]], [true, rich]);
is('the first browser still works', (await connect('192.0.2.60', { token: eve.token })).id, eve.id);
const { code: key2 } = await eve3.ask('savecode');
await pause();
is('a new code signs the others out', [eve4.closed > 0, (await connect('192.0.2.60', { token: eve.token })).id === eve.id, (await connect('192.0.2.61', { token: pass.token })).id === eve.id], [true, false, true]);
is('and stops the old one', [(await lab.ask('login', { code: key })).ok, (await lab.ask('login', { code: key2 })).ok], [false, true]);
const thug = await player('192.0.2.61', 'Thug'), thugCode = (await thug.ask('savecode')).code;
await owner.act('ban', thug);
is('a save code opens the door to somebody who has been before', (await connect('192.0.2.61', { code: key2 })).id, eve.id);
is('but not to the banned', (await connect('192.0.2.61', { code: thugCode })).block.kind, 'ban');
is('nor does a made-up one', (await connect('192.0.2.61', { code: 'AAAA-BBBB-CCCC' })).block.badCode, true);

/* Floods and rubbish */
const loud = await player('192.0.2.14', 'Loud');
let sent = 0;
for (let i = 0; i < 12; i++) if ((await loud.publish(CHAT, { text: 'spam ' + i })).ok) sent++;
is('spam is slowed down', sent >= 6 && sent <= 8, true);
for (const junk of ['{', '[]', 'null', '{"t":"constructor"}', '{"i":9,"t":"pub","ch":"nope"}', 'x'.repeat(70000)]) amy.raw(junk);
is('rubbish does no harm', (await amy.ask('sub', { ch: ANNOUNCE })).ok, true);

/* Videos and GIFs */
const film = (mb, head = '....ftypisom') => { const b = Buffer.alloc(Math.round(mb * 1048576)); for (let i = 0; i < b.length; i += 997) b[i] = i % 251; b.write(head, 0, 'latin1'); return b; };
const fetchFile = (tag, range) => fetch(`http://127.0.0.1:${port}/file/${tag}`, range ? { headers: { range } } : {});
const upload = async (who, bytes, type, more) => {
  const s = await who.ask('file', { do: 'start', type, size: bytes.length, ...more });
  for (let n = 0; s.ok && n * s.piece < bytes.length; n++) {
    const r = await who.ask('file', { do: 'piece', tag: s.tag, n, data: bytes.subarray(n * s.piece, (n + 1) * s.piece).toString('base64') });
    if (!r.ok) return r;
  }
  return s;
};
const share = async (who, bytes, type, ch = CHAT, more = {}) => { const s = await upload(who, bytes, type); return s.ok ? { ...(await who.publish(ch, { file: { tag: s.tag, w: 640, h: 360 }, ...more })), tag: s.tag } : s; };
const maker = await player('192.0.2.80', 'Maker'), viewer = await player('192.0.2.81', 'Viewer');
const big = film(25), shared = await share(maker, big, 'video/mp4');
is('a video of the largest size can be sent', shared.ok, true);
await pause();
const seenFilm = viewer.on(CHAT).pop();
is('others are told about it', seenFilm.file, { tag: shared.tag, type: 'video/mp4', size: big.length, w: 640, h: 360 });
const whole = await fetchFile(shared.tag);
is('and get exactly that file', [whole.status, whole.headers.get('content-type'), whole.headers.get('content-length'), Buffer.from(await whole.arrayBuffer()).equals(big)], [200, 'video/mp4', String(big.length), true]);
const bit = async (range, a, b) => { const r = await fetchFile(shared.tag, range); return [r.status, r.headers.get('content-range'), Buffer.from(await r.arrayBuffer()).equals(big.subarray(a, b))]; };
is('or any part of it', [await bit('bytes=0-1', 0, 2), await bit('bytes=239990-480010', 239990, 480011), await bit('bytes=-5', big.length - 5), await bit('bytes=26000000-', 26000000)],
  [[206, `bytes 0-1/${big.length}`, true], [206, `bytes 239990-480010/${big.length}`, true], [206, `bytes ${big.length - 5}-${big.length - 1}/${big.length}`, true], [206, `bytes 26000000-${big.length - 1}/${big.length}`, true]]);
is('but not past the end', (await fetchFile(shared.tag, 'bytes=99999999-')).status, 416);
is('twenty watching at once', (await Promise.all(Array.from({ length: 20 }, async () => (await (await fetchFile(shared.tag)).arrayBuffer()).byteLength))).every(n => n === big.length), true);
is('somebody who comes later sees it too', (await (await player('192.0.2.82', 'Later')).ask('hist', { ch: CHAT })).list.pop().file.tag, shared.tag);
is('the same upload cannot be used twice', (await maker.publish(CHAT, { file: { tag: shared.tag } })).ok, false);
is('nor by somebody else', (await viewer.publish(CHAT, { file: { tag: shared.tag } })).ok, false);
is('too big, not a video, or a page in disguise', [(await maker.ask('file', { do: 'start', type: 'video/mp4', size: 25 * 1048576 + 1 })).ok, (await maker.ask('file', { do: 'start', type: 'text/html', size: 9 })).ok,
  (await maker.ask('file', { do: 'start', type: 'constructor', size: 9 })).ok, (await upload(maker, Buffer.from('<script>x</script>'), 'video/mp4')).ok], [false, false, false, false]);
const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(300e3, 5)]);
const part = await maker.ask('file', { do: 'start', type: 'image/gif', size: gif.length });
await maker.ask('file', { do: 'piece', tag: part.tag, n: 0, data: gif.subarray(0, part.piece).toString('base64') });
is('half a file cannot be used or seen', [(await maker.publish(CHAT, { file: { tag: part.tag } })).ok, (await fetchFile(part.tag)).status], [false, 404]);
const dmTo = 'idkgg-dm-v2-' + [maker.id, viewer.id].sort().join('--');
await viewer.ask('sub', { ch: dmTo });
const private1 = await share(viewer, gif, 'image/gif', dmTo);
is('a GIF in a private message', [private1.ok, Buffer.from(await (await fetchFile(private1.tag)).arrayBuffer()).equals(gif)], [true, true]);
await owner.act('image', viewer);
is('without image permission, no files either', (await viewer.ask('file', { do: 'start', type: 'image/gif', size: 9 })).error, 'Your image permissions are currently revoked.');
await owner.publish(CHAT, { action: 'chat-delete', messageId: seenFilm.id });
await pause();
is('everyone is told in a way their page takes', viewer.on(CHAT).filter(m => m.action === 'chat-delete').map(m => [m.messageId === seenFilm.id, m.api]), [[true, 2]]);
is('deleting the message deletes the video', (await fetchFile(shared.tag)).status, 404);
is('and no other', (await fetchFile(private1.tag)).status, 200);
const herald = await player('192.0.2.83', 'Herald');
for (const c of [herald, viewer]) await c.ask('sub', { ch: ANNOUNCE });
is('a player cannot announce with a picture', (await herald.ask('file', { do: 'start', for: 'announcement', type: 'image/jpeg', size: 9 })).error, 'Only an owner can do that.');
const poster = Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.alloc(400e3, 9)]);
const first = await upload(owner, poster, 'image/jpeg', { for: 'announcement' });
if (first.why === 'code') {
  await owner.ask('setcode', { which: 'owner', code: 'files-owner-code' });
  is('nor an owner on the original code', first.ok, false);
}
const flyer = first.ok ? first : await upload(owner, poster, 'image/jpeg', { for: 'announcement' });
is('an owner can, with no words at all', (await owner.publish(ANNOUNCE, { id: 'ann-file', file: { tag: flyer.tag, w: 800, h: 600 } })).ok, true);
await pause();
const flown = viewer.on(ANNOUNCE).pop();
is('and everyone gets it', [flown.file.type, flown.file.w, Buffer.from(await (await fetchFile(flown.file.tag)).arrayBuffer()).equals(poster)], ['image/jpeg', 800, true]);
/* The site's background */
const walls = c => c.heard.filter(h => h.t === 'wall').map(h => h.wall);
is('a player cannot touch the background', [(await herald.ask('file', { do: 'start', for: 'background', type: 'image/jpeg', size: 9 })).error, (await herald.ask('wall', { file: null })).error], ['Only an owner can do that.', 'Only an owner can do that.']);
const hang = async (bytes, type) => { const s = await upload(owner, bytes, type, { for: 'background' }); return { ...(await owner.ask('wall', { file: { tag: s.tag, w: 1920, h: 1080 } })), tag: s.tag }; };
const one = await hang(poster, 'image/jpeg');
await pause();
is('an owner sets it, and everyone here is told', [one.ok, walls(herald)], [true, [{ tag: one.tag, type: 'image/jpeg', size: poster.length, w: 1920, h: 1080 }]]);
is('newcomers are told on arrival', (await connect('192.0.2.84')).wall.tag, one.tag);
const reel = film(3), two = await hang(reel, 'video/mp4');
is('a new one replaces it', [two.ok, (await fetchFile(one.tag)).status, Buffer.from(await (await fetchFile(two.tag)).arrayBuffer()).equals(reel)], [true, 404, true]);
is('one that never arrived changes nothing', [(await owner.ask('wall', { file: { tag: 'x'.repeat(24) } })).ok, (await fetchFile(two.tag)).status], [false, 200]);
is('taken down', (await owner.ask('wall', { file: null })).ok, true);
await pause();
is('for everybody', [walls(herald).pop(), (await fetchFile(two.tag)).status, (await connect('192.0.2.85')).wall], [null, 404, null]);
is('and the staff log says who', (await owner.ask('hist', { ch: MOD })).list.filter(m => m.action === 'log' && /^wall/.test(m.entry.action)).map(m => m.entry.action + ' ' + m.entry.actorName), ['wall Boss', 'wall Boss', 'wall-off Boss']);

is('an announcement still needs something in it', (await owner.publish(ANNOUNCE, { text: ' ' })).ok, false);
is('files are limited too', (await Promise.all(Array.from({ length: 6 }, () => herald.ask('file', { do: 'start', type: 'image/gif', size: 9 })))).filter(x => x.ok).length, 4);

/* The second address */
const { default: door } = await import('./door/_worker.js');
const hub = { idFromName: n => n, get: n => ({ fetch: async r => `${n} ${r.headers.get('CF-Connecting-IP')}` }) };
const knock = async (path, headers, env = { HUB: hub }) => { const r = await door.fetch(new Request('https://door.test' + path, { headers }), env); return typeof r === 'string' ? r : r.status; };
const line = { Upgrade: 'websocket', 'CF-Connecting-IP': SCHOOL };
is('the second address leads to the same server, and says who is calling', await knock('/ws', line), 'main ' + SCHOOL);
is('it lets nobody in unseen', await knock('/ws', { Upgrade: 'websocket' }), 503);
is('nor anywhere else', [await knock('/ws', { 'CF-Connecting-IP': SCHOOL }), await knock('/x', line), await knock('/ws', line, {})], [200, 200, 503]);
is('and to the videos', await knock('/file/abcdefghijkl', { 'CF-Connecting-IP': SCHOOL }), 'main ' + SCHOOL);

/* Old copies of the site */
const page = n => `<!DOCTYPE html><title>IDK.gg</title><meta name="idkgg-page" content="${n}">` + 'x'.repeat(300000);
// Each visit makes the server look at the site again. `out` says who is refused after it has.
const look = async () => { (await connect('192.0.2.70')).leave(); await pause(250); };
const out = async (...versions) => { const r = []; for (const v of versions) { const c = await connect('192.0.2.71', v === null ? {} : { page: v }); r.push(!!c.old); c.leave(); } return r; };
is('no number anywhere: everybody may come', await out(null, 1), [false, false]);
const still = await connect('192.0.2.72'), now5 = await connect('192.0.2.73', { page: 5 });
site.text = page(5); site.changed = Date.now(); await look();
is('a new version has a while to reach everybody', [await out(null, 5), !!still.old], [[false, false], false]);
site.changed = Date.now() - 13 * MIN; await look();
is('then older copies are refused', await out(null, 4, 5, 6, 'x'), [true, true, false, false, true]);
is('and turned out if they were in', [!!still.old, still.closed > 0, !!now5.old, now5.closed], [true, true, false, 0]);
is('an old copy is told nothing', [still.heard.filter(h => h.t !== 'old').length, (await still.ask('hist', { ch: CHAT })).ok], [0, false]);
site.down = true; site.text = page(9); await look();
is('a site that is down changes nothing', await out(4, 5), [true, false]);
site.down = false; site.text = 'Welcome to the school wifi'; await look();
is('nor does some other page', await out(4, 5), [true, false]);
site.text = page(3); site.changed = Date.now(); await look();
is('going back a version counts at once', await out(2, 3), [true, false]);
site.text = '<title>IDK.gg</title>'; await look();
is('even to one with no number', await out(null), [false]);

console.log(`${passed} passed, ${failed} failed`);
await mf.dispose();
web.close();
process.exit(failed ? 1 : 0);
