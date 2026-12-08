const base = process.env.SERVER_URL ?? 'http://localhost:8787';

type Msg = { t: string; [k: string]: any };

class Player {
  readonly id: string;
  readonly ws: WebSocket;
  readonly inbox: Msg[] = [];
  readonly opened: Promise<unknown>;
  private waiters: (() => void)[] = [];

  constructor(id: string, tableId: string) {
    this.id = id;
    this.ws = new WebSocket(`${base.replace(/^http/, 'ws')}/tables/${tableId}/ws`);
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (e) => {
      this.inbox.push(JSON.parse(String(e.data)));
      for (const w of this.waiters.splice(0)) w();
    });
  }

  async open(): Promise<void> {
    await this.opened;
    this.send({ t: 'hello', initData: `dev:${this.id}:Player${this.id}` });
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
  headers: { Authorization: 'tma dev:1:Host', 'Content-Type': 'application/json' },
  body: JSON.stringify({ smallBlind: 5, bigBlind: 10 }),
});
check(created.status === 201, 'create table');
const { id } = (await created.json()) as { id: string };
const info = (await (await fetch(`${base}/tables/${id}`)).json()) as { bigBlind: number; maxSeats: number };
check(info.bigBlind === 10 && info.maxSeats === 9, 'public table info');

const unauth = new Player('x', id);
await unauth.opened;
unauth.send({ t: 'hello', initData: 'query_id=1&hash=00' });
check((await unauth.until((m) => m.t === 'error')).code === 'unauthorized', 'bad initData is rejected');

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
for (const p of [host, a, b, unauth]) p.ws.close();
console.log(`table ${id}: all good`);

const tCreated = await fetch(`${base}/tables`, {
  method: 'POST',
  headers: { Authorization: 'tma dev:1:Host', 'Content-Type': 'application/json' },
  body: JSON.stringify({ tournament: { preset: 'fast', startingStack: 1000, levelHands: 1 } }),
});
check(tCreated.status === 201, 'create tournament');
const tid = ((await tCreated.json()) as { id: string }).id;
const tInfo = (await (await fetch(`${base}/tables/${tid}`)).json()) as { mode: string; tournament: { status: string } };
check(tInfo.mode === 'tournament' && tInfo.tournament.status === 'registering', 'tournament info: registering');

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
for (const p of entrants) p.ws.close();
console.log(`tournament ${tid}: all good`);

export {};
