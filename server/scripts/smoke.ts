import { createHmac } from 'node:crypto';

const fixture = './local-worker.mjs';
const { worker, origin, token } = await import(fixture);
function signed(n: string, start = '') {
  const auth_date = String(Math.floor(Date.now() / 1000));
  const user = JSON.stringify({ id: Number(n), first_name: 'Profile' + n });
  const key = createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = createHmac('sha256', key).update(`auth_date=${auth_date}\n${start ? 'start_param=' + start + '\n' : ''}user=${user}`).digest('hex');
  return new URLSearchParams({ auth_date, ...(start && { start_param: start }), user, hash }).toString();
}
const asUser = (n: string, start = '') => ({ Authorization: 'tma ' + signed(n, start), 'Content-Type': 'application/json', Origin: origin });

async function smoke(base: string) {
const infoFor = (id: string, user = '1') => fetch(`${base}/tables/${id}`, { headers: asUser(user) });
const access = (id: string, user: string, action: string, extra = {}, start = '') => fetch(`${base}/tables/${id}/access`, {
  method: 'POST', headers: asUser(user, start), body: JSON.stringify({ action, ...extra }),
});
const enter = (id: string, user: string, start: string) => access(id, user, 'join', {}, start);
async function invite(id: string) {
  return ((await (await access(id, '1', 'invite')).json()) as { link: string }).link;
}
async function admit(id: string, user: string) {
  if (!(await enter(id, user, await invite(id))).ok) throw Error('admission failed');
}
type Msg = { t: string; [k: string]: any };

class Player {
  readonly id: string;
  readonly tableId: string;
  readonly ws: WebSocket;
  readonly inbox: Msg[] = [];
  readonly opened: Promise<unknown>;
  readonly closed: Promise<number>;
  private waiters: (() => void)[] = [];

  constructor(id: string, tableId: string) {
    this.id = id;
    this.tableId = tableId;
    this.ws = new WebSocket(`${base.replace(/^http/, 'ws')}/tables/${tableId}/ws`);
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.closed = new Promise((resolve) => this.ws.addEventListener('close', (e) => resolve(e.code), { once: true }));
    this.ws.addEventListener('message', (e) => {
      this.inbox.push(JSON.parse(String(e.data)));
      for (const w of this.waiters.splice(0)) w();
    });
  }

  async open(autoAdmit = true): Promise<void> {
    if (autoAdmit && this.id !== '1' && !(await infoFor(this.tableId, this.id)).ok) await admit(this.tableId, this.id);
    await this.opened;
    this.send({ t: 'hello', initData: signed(this.id) });
    await this.until((m) => m.t === 'welcome');
  }

  send(msg: Msg): void {
    this.ws.send(JSON.stringify(msg));
  }

  async until(pred: (m: Msg) => boolean, from = 0, ms = 5000): Promise<Msg> {
    const deadline = Date.now() + ms;
    for (;;) {
      const hit = this.inbox.slice(from).find(pred);
      if (hit) return hit;
      if (Date.now() > deadline) throw new Error(`player ${this.id}: timed out`);
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 200);
      });
    }
  }

  get state(): any {
    return [...this.inbox].reverse().find((m) => m.t === 'state')?.table;
  }
}

function check(ok: unknown, what: string): void {
  if (!ok) throw new Error(`FAILED: ${what}`);
  console.log(`ok  ${what}`);
}

const created = await fetch(`${base}/tables`, {
  method: 'POST',
  headers: asUser('1'),
  body: JSON.stringify({ smallBlind: 5, bigBlind: 10 }),
});
check(created.status === 201, 'create table');
const { id } = (await created.json()) as { id: string };
const info = (await (await infoFor(id)).json()) as { bigBlind: number; maxSeats: number };
check(info.bigBlind === 10 && info.maxSeats === 9, 'owner table info');

const unauth = new Player('x', id);
await unauth.opened;
unauth.send({ t: 'hello', initData: 'query_id=1&hash=00' });
check((await unauth.until((m) => m.t === 'error')).code === 'unauthorized', 'bad initData is rejected');

async function denied(table: string, user: string) {
  const guest = new Player(user, table);
  await guest.opened;
  guest.send({ t: 'hello', initData: signed(user), isCreator: true });
  check(await guest.closed === 4004 && !guest.inbox.length, 'no welcome, state or chat without grant');
}
await denied(id, '2');
check((await infoFor(id, '2')).status === 403 && (await fetch(`${base}/tables/${id}`)).status === 401, 'metadata protected');
check((await fetch(`${base}/tables`, { method: 'POST', headers: asUser('2'), body: '{"creatorId":"2"}' })).status === 403,
  'no self-assignment');
for (const action of ['invite', 'replace', 'disable', 'finish']) {
  check((await access(id, '2', action, { confirm: true })).status === 403, 'owner only: ' + action);
}
const issue = await access(id, '1', 'invite');
check(issue.headers.get('Cache-Control') === 'no-store' && issue.headers.get('Access-Control-Allow-Origin') === origin,
  'private response headers');
const { link } = await issue.json() as { link: string };
check(!!link && await invite(id) === link, 'copy again');
check((await fetch(base + '/tables/' + id + '/access', {
  method: 'POST', headers: { ...asUser('1'), Origin: 'https://other.invalid' }, body: '{"action":"invite"}',
})).status === 403, 'foreign origin denied');
check((await access(id, '7', 'join', { start_param: link })).status === 403, 'unsigned body ignored');
check((await enter(id, '7', id)).status === 403 && (await enter(id, '7', link + '0')).status === 403, 'number and bad link denied');
const forged = asUser('7');
forged.Authorization += '&start_param=' + link;
check((await fetch(base + '/tables/' + id + '/access', {
  method: 'POST', headers: forged, body: '{"action":"join"}',
})).status === 401, 'start parameter must be signed');
const race = await Promise.all(['2', '3'].map(user => enter(id, user, link)));
check(race.every(r => r.ok), 'two concurrent signed guests share one link');
const rotated = await access(id, '1', 'replace');
const replacement = (await rotated.json() as { link: string }).link;
check((await enter(id, '7', link)).status === 403 && (await enter(id, '7', replacement)).ok, 'replacement invalidates old link');
check((await access(id, '1', 'disable')).ok && (await enter(id, '8', replacement)).status === 403, 'disabled link rejected');
check((await infoFor(id, '2')).ok && (await infoFor(id, '3')).ok, 'identity persists after rotation and disable');

const host = new Player('1', id);
const a = new Player('2', id);
const b = new Player('3', id);
for (const p of [host, a, b]) await p.open();

for (const [seat, p] of [host, a, b].entries()) {
  p.send({ t: 'sit', seat });
  host.send({ t: 'issue', userId: p.id, amount: 1000 });
}
a.send({ t: 'issue', userId: a.id, amount: 1000 });
check((await a.until((m) => m.t === 'error')).code === 'forbidden', 'only the creator issues chips');
host.send({ t: 'start' });

const players = [host, a, b];
const holes = new Map<Player, string[]>();
for (const p of players) holes.set(p, (await p.until((m) => m.t === 'state' && m.table.you.hole)).table.you.hole);
const finish = (table: string) => access(table, '1', 'finish', { confirm: true });
check((await finish(id)).status === 409, 'active hand cannot be closed');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 200 && !players.every((p) => p.state.lastHand); i++) {
  const p = players.find((q) => q.state.you.legal);
  if (!p) {
    await sleep(25);
    continue;
  }
  const from = p.inbox.length;
  p.send({ t: 'act', action: p.state.you.legal.canCheck ? 'check' : 'call' });
  await p.until((m) => m.t === 'state', from);
  await sleep(25);
}
const last = a.state.lastHand;
check(last && !last.byFold, 'hand played to showdown');
check(Object.values(last.delta as Record<string, number>).reduce((x, y) => x + y, 0) === 0, 'chips conserved');
for (const p of players) {
  const before = p.inbox.filter((m) => m.t === 'state' && !m.table.lastHand).map((m) => JSON.stringify(m)).join();
  const others = players.filter((q) => q !== p).flatMap((q) => holes.get(q)!);
  check(others.every((c) => !before.includes(`"${c}"`)), `player ${p.id} saw no other hole cards before the showdown`);
}
const ping = new Promise((r) => a.ws.addEventListener('message', (e) => String(e.data) === '{"t":"pong"}' && r(0)));
a.ws.send('{"t":"ping"}');
await ping;
check(true, 'ping/pong');
const activeLink = await invite(id);
host.send({ t: 'pause' });
await host.until(m => m.t === 'state' && !m.table.running && m.table.lastHand);
check((await enter(id, '8', activeLink)).ok, 'pause after showdown keeps admission open');
check(players.every(p => !JSON.stringify(p.inbox).includes(link)), 'no invitation in socket frames');
for (const p of [host, a, b, unauth]) p.ws.close();
console.log(`table ${id}: all good`);

const tCreated = await fetch(`${base}/tables`, {
  method: 'POST',
  headers: asUser('1'),
  body: JSON.stringify({ tournament: { preset: 'fast', startingStack: 1000, levelHands: 1 } }),
});
check(tCreated.status === 201, 'create tournament');
const tid = ((await tCreated.json()) as { id: string }).id;
const tInfo = (await (await infoFor(tid)).json()) as { mode: string; tournament: { status: string } };
check(tInfo.mode === 'tournament' && tInfo.tournament.status === 'registering', 'tournament info: registering');

check((await enter(tid, '9', activeLink)).status === 403, 'cross-table invitation denied');
const tournamentLink = await invite(tid);
const entrants = ['1', '2', '3'].map((n) => new Player(n, tid));
for (const p of entrants) await p.open();
for (const [seat, p] of entrants.entries()) p.send({ t: 'sit', seat });
const [th] = entrants as [Player, ...Player[]];
const from = th.inbox.length;
th.send({ t: 'issue', userId: '2', amount: 100 });
check((await th.until((m) => m.t === 'error', from)).code === 'cash_only', 'no chip issuing in a tournament');
th.send({ t: 'start' });
const started = await th.until((m) => m.t === 'state' && m.table.tournament?.status === 'running');
check(
  started.table.seats.filter(Boolean).every((s: any) => s.chips + s.bet === 1000 - (started.table.hand?.ante ?? 0)),
  'everyone starts with the same stack',
);
for (let i = 0; i < 2000 && th.state.tournament.status !== 'finished'; i++) {
  const p = entrants.find((q) => q.state.you.legal);
  if (!p) {
    await sleep(50);
    continue;
  }
  const n = p.inbox.length;
  p.send({ t: 'act', action: 'allin' });
  await p.until((m) => m.t === 'state', n, 10_000);
}
for (const p of entrants) await p.until((m) => m.t === 'state' && m.table.tournament.status === 'finished', 0, 30_000);
const standings = entrants[1]!.state.tournament.standings as { place: number; userId: string }[];
check(standings.length === 3 && standings[0]!.place === 1, 'final standings sent to everyone');
const winner = entrants[0]!.state.members.find((m: any) => m.userId === standings[0]!.userId);
check(winner.chips === 3000, 'the winner has all the chips');
const late = entrants[2]!.inbox.length;
entrants[2]!.send({ t: 'sit', seat: 7 });
check((await entrants[2]!.until((m) => m.t === 'error', late)).code === 'tournament_over', 'the finished table is read-only');
check((await enter(tid, '8', tournamentLink)).status === 403 && (await access(tid, '1', 'invite')).status === 403,
  'tournament final seals invitations');
await denied(tid, '8');
for (const p of entrants) p.ws.close();
const review = new Player('2', tid);
await review.open(false);
check((await review.until(m => m.t === 'state')).table.tournament.standings.length === 3, 'return for final standings');
review.ws.close();
console.log(`tournament ${tid}: all good`);

const rCreated = await fetch(`${base}/tables`, {
  method: 'POST',
  headers: asUser('1'),
  body: JSON.stringify({ smallBlind: 5, bigBlind: 10 }),
});
const rid = ((await rCreated.json()) as { id: string }).id;
const [rh, ra, rb, rs] = ['1', '2', '3', '4'].map((n) => new Player(n, rid)) as [Player, Player, Player, Player];
for (const p of [rh, ra, rb, rs]) await p.open();
const errorFrom = async (p: Player, msg: Msg) => {
  const n = p.inbox.length;
  p.send(msg);
  return (await p.until((m) => m.t === 'error', n)).code;
};

check((await errorFrom(rs, { t: 'chat', text: 'startapp=' + activeLink })) === 'bad_text', 'invitation rejected in chat');
rh.send({ t: 'group', link: 'https://t.me/+smokeTest' });
await rs.until((m) => m.t === 'state' && m.table.groupLink === 'https://t.me/+smokeTest');
check(rs.state.rules.runItTwice && !rs.state.rules.straddle, 'group link and default rules reach a spectator');

rs.send({ t: 'chat', text: 'Всем привет' });
for (const p of [rh, ra, rb, rs]) await p.until((m) => m.t === 'chat' && m.lines[0]?.text === 'Всем привет');
check(true, 'a spectator chat line reaches everyone');
check((await errorFrom(rs, { t: 'react', emoji: '😂' })) === 'not_seated', 'spectators cannot react');

for (const [seat, p] of [rh, ra, rb].entries()) {
  p.send({ t: 'sit', seat });
  rh.send({ t: 'issue', userId: p.id, amount: 1000 });
}
rh.send({ t: 'take', userId: '2', amount: 100 });
await rs.until((m) => m.t === 'state' && m.table.issued.some((x: any) => x.to === '2' && x.amount === -100));
check(true, 'the creator takes chips back, logged as a negative issue');
ra.send({ t: 'throw', item: 'tomato', to: '3' });
await rs.until((m) => m.t === 'throw' && m.from === '2' && m.to === '3');
check(true, 'a thrown tomato reaches a spectator');

rh.send({ t: 'kick', userId: '3' });
check((await rb.closed) === 4002 && rb.inbox.some((m) => m.t === 'kicked'), 'the kicked player is told and dropped');
await rs.until((m) => m.t === 'state' && m.table.seats[2] === null && !m.table.members.some((x: any) => x.userId === '3'));
check(true, 'the kicked seat is free');

rh.send({ t: 'start' });
for (let i = 0; i < 20 && !rs.state.hand?.runItTwice; i++) {
  const p = [rh, ra].find((q) => q.state.you.legal);
  if (p) p.send({ t: 'act', action: p.state.hand.currentBet > 10 ? 'call' : 'allin' });
  await sleep(100);
}
check(rs.state.hand?.runItTwice, 'all-in before the river asks to run it twice');
rh.send({ t: 'runTwice', agree: true });
ra.send({ t: 'runTwice', agree: true });
const twice = await rs.until((m) => m.t === 'state' && m.table.lastHand?.runs);
check(twice.table.lastHand.runs.length === 2, 'the board is run twice for everyone');
const cardRe = /"[2-9TJQKA][cdhs]"/;
check(
  rs.inbox
    .filter((m) => m.t === 'state')
    .every((m) => !m.table.you.hole && !cardRe.test(JSON.stringify({ ...m.table, hand: { ...m.table.hand, board: [] }, lastHand: null }))),
  'the spectator never got a hole card',
);

rh.send({ t: 'pause' });
for (const p of [rh, ra]) rh.send({ t: 'issue', userId: p.id, amount: 1000 });
rh.send({ t: 'start' });
await rs.until((m) => m.t === 'state' && m.table.hand && m.table.hand.id === 2);
rh.send({ t: 'pause' });
await rs.until((m) => m.t === 'state' && m.table.hand?.pausedLeft > 0 && m.table.hand.deadline === null);
check((await finish(rid)).status === 409, 'paused hand cannot be closed');
const mover = [rh, ra].find((q) => q.state.hand.toActSeat === q.state.you.seat)!;
check((await errorFrom(mover, { t: 'act', action: 'fold' })) === 'paused', 'a paused hand takes no action');
await access(rid, '1', 'disable');
const paused = (await ra.until(m => m.t === 'state' && m.table.hand?.pausedLeft > 0)).table;
ra.ws.close();
await ra.closed;
const returned = new Player('2', rid);
await returned.open(false);
const resumed = (await returned.until(m => m.t === 'state')).table;
check(resumed.you.seat === paused.you.seat && resumed.you.chips === paused.you.chips &&
  resumed.hand.id === paused.hand.id && resumed.hand.toActSeat === paused.hand.toActSeat &&
  JSON.stringify(resumed.hand.actions) === JSON.stringify(paused.hand.actions), 'mid-hand reconnect preserves seat, stack and turn');
const resumeFrom = rs.inbox.length;
rh.send({ t: 'start' });
await rs.until((m) => m.t === 'state' && m.table.hand?.id === 2 && m.table.running && m.table.hand?.deadline, resumeFrom);
check(true, 'resume restarts the clock');

rs.ws.close();
const back = new Player('4', rid);
await back.open();
const log = await back.until((m) => m.t === 'chat');
check(log.lines.some((l: any) => l.text === 'Всем привет'), 'a reconnecting client gets the recent chat');
for (const p of [rh, returned, back]) p.ws.close();
console.log(`rules table ${rid}: all good`);

const create = (body: object) =>
  fetch(`${base}/tables`, {
    method: 'POST',
    headers: asUser('1'),
    body: JSON.stringify(body),
  });
const badVariant = await create({ variant: 'razz' });
check(badVariant.status === 400 && ((await badVariant.json()) as any).error === 'bad_variant', 'an unknown variant is refused');

const oid = ((await (await create({ variant: 'omaha', smallBlind: 5, bigBlind: 10 })).json()) as { id: string }).id;
const oInfo = (await (await infoFor(oid)).json()) as { variant: string };
check(oInfo.variant === 'omaha', 'Omaha table info');
const [oh, oa] = ['1', '2'].map((n) => new Player(n, oid)) as [Player, Player];
for (const [seat, p] of [oh, oa].entries()) {
  await p.open();
  p.send({ t: 'sit', seat });
  oh.send({ t: 'issue', userId: p.id, amount: 1000 });
}
oh.send({ t: 'bomb', next: true });
await oa.until((m) => m.t === 'state' && m.table.bomb.marked);
oh.send({ t: 'start' });
const bombed = (await oa.until((m) => m.t === 'state' && m.table.hand)).table;
check(bombed.limit === 'pot-limit' && bombed.you.hole.length === 4, 'Omaha deals four hole cards, pot limit');
check(bombed.hand.bomb === 20 && bombed.hand.street === 'flop' && bombed.hand.board.length === 3, 'bomb pot opens on the flop');
const oFirst = [oh, oa].find((p) => p.state.you.legal)!;
check(oFirst.state.you.legal.maxRaiseTo === 40, 'the first bet is capped at the pot');
check((await errorFrom(oFirst, { t: 'act', action: 'bet', amount: 41 })) === 'amount_too_big', 'a bet over the pot is refused');
for (let i = 0; i < 50 && !oa.state.lastHand; i++) {
  const p = [oh, oa].find((q) => q.state.you.legal);
  if (p) p.send({ t: 'act', action: p.state.you.legal.canCheck ? 'check' : 'call' });
  await sleep(50);
}
const oLast = oa.state.lastHand;
check(oLast && Object.values(oLast.shown as Record<string, { cards: string[] }>).every((x) => x.cards.length === 4), 'Omaha showdown shows four cards');
check(Object.values(oLast.delta as Record<string, number>).reduce((x, y) => x + y, 0) === 0, 'Omaha chips conserved');
for (const p of [oh, oa]) p.ws.close();
console.log(`Omaha table ${oid}: all good`);

const sid = ((await (await create({ variant: 'shortdeck', smallBlind: 5, bigBlind: 10 })).json()) as { id: string }).id;
const [sh, sa] = ['1', '2'].map((n) => new Player(n, sid)) as [Player, Player];
for (const [seat, p] of [sh, sa].entries()) {
  await p.open();
  p.send({ t: 'sit', seat });
  sh.send({ t: 'issue', userId: p.id, amount: 1000 });
}
sh.send({ t: 'start' });
const sState = (await sa.until((m) => m.t === 'state' && m.table.you.hole)).table;
check(sState.variant === 'shortdeck' && sState.limit === 'no-limit', 'short deck table, no limit');
check(sState.you.hole.every((c: string) => !'2345'.includes(c[0]!)), 'short deck deals six to ace');
check(sState.hand.bomb === null && sState.hand.actions.map((x: any) => x.action).join() === 'sb,bb', 'short deck keeps the blinds');
for (const p of [sh, sa]) p.ws.close();
console.log(`short deck table ${sid}: all good`);

const memory = async (path: string, user = '2', init: RequestInit = {}) => {
  const res = await fetch(`${base}/memory${path}`, { ...init, headers: asUser(user) });
  return { status: res.status, body: (await res.json()) as any };
};
check((await fetch(`${base}/memory/tables`)).status === 401, 'memory needs initData');
let mine: any[] = [];
for (let i = 0; i < 40 && ![id, oid].every((tid) => mine.some((t) => t.id === tid && t.hands >= 1)); i++) {
  mine = (await memory('/tables')).body.tables;
  await sleep(100);
}
check(mine.some((t) => t.id === id && t.players.length === 3), 'the ledger lists a played table with its players');
check(mine.some((t) => t.id === oid && t.variant === 'omaha' && t.hands >= 1), 'an Omaha bomb pot is recorded');
check((await memory(`/tables/${oid}/hands/1/share`)).body.text.startsWith('Раздача №1 · омаха 5/10'), 'Omaha share text');
const stats = (await memory('/stats?users=1,2,3')).body.players;
check(stats.every((p: any) => p.hands >= 1 && p.vpip !== null), 'stats for everyone at the table');
const rating = (await memory('/rating')).body;
check(
  ['1', '2', '3'].every((u) => rating.allTime.some((r: any) => r.id === u)) &&
    rating.allTime.reduce((x: number, r: any) => x + r.net, 0) === 0,
  'rating among friends',
);
const shared = (await memory(`/tables/${id}/hands/1/share`)).body;
check(shared.text.startsWith('Раздача №1') && shared.text.includes('Борд:'), 'share text of the first hand');
check((await memory('/achievements')).body.catalogue.length > 0, 'achievements answer');
check((await memory(`/tables/${id}/standing`, '2', { method: 'POST', body: '{"title":"Пятница"}' })).status === 403, 'only the creator marks a standing table');
check((await memory(`/tables/${id}/standing`, '1', { method: 'POST', body: '{"title":"Пятница"}' })).status === 200, 'the creator marks a standing table');
const reopened = await memory(`/tables/${id}/reopen`, '1', { method: 'POST' });
check(reopened.status === 201 && reopened.body.name === 'Пятница', 'a standing table reopens');
const again = new Player('1', reopened.body.id);
await again.open();
const seeded = await again.until((m) => m.t === 'state');
check(['2', '3'].every((u) => seeded.table.members.some((m: any) => m.userId === u)), 'the reopened table has the same players');
await denied(reopened.body.id, '2');
check((await memory(`/tables/${id}/reopen`, '2', { method: 'POST' })).status === 403, 'guest cannot reopen');
const active = new Player('2', id);
await active.open();
const before = (await active.until(m => m.t === 'state')).table.you;
await access(id, '1', 'disable');
check((await infoFor(id, '2')).ok, 'disabled link keeps seated guest');
check(!JSON.stringify([mine, shared, stats, rating, info]).includes(activeLink), 'no invitation in history, share, stats or metadata');
active.ws.close();
await active.closed;
const restored = new Player('2', id);
await restored.open(false);
const after = (await restored.until(m => m.t === 'state')).table.you;
check(before.seat !== null && before.seat === after.seat && before.chips === after.chips, 'seat and stack intact');
const ownerBack = new Player('1', id);
await ownerBack.open();
check((await access(id, '1', 'finish')).status === 403, 'explicit confirmation required');
check((await access(id, '2', 'finish', { confirm: true })).status === 403, 'admitted guest cannot finish');
const finalLink = await invite(id);
check((await finish(id)).ok, 'confirmed end between hands');
check((await restored.closed) === 4004 && (await ownerBack.closed) === 4004, 'all sockets closed');
check(!(await infoFor(id)).ok && !(await infoFor(id, '2')).ok && !(await enter(id, '9', finalLink)).ok, 'closed for owner and guests');
await denied(id, '2');
check(!(await memory('/tables')).body.tables.some((row: any) => row.id === id), 'finished table hidden');
check((await memory('/tables/' + id + '/hands/1/share')).status === 403, 'hand history protected');
again.ws.close();
console.log(`memory: all good`);

}

try {
  await smoke((await worker.ready).origin);
} finally {
  await worker.dispose();
}
