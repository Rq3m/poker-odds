const base = process.env.SERVER_URL ?? 'http://localhost:8787';
const ownerId = process.env.OWNER_TG_ID ?? '1';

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
  headers: { Authorization: `tma dev:${ownerId}:Owner`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ smallBlind: 5, bigBlind: 10 }),
});
check(created.status === 201, 'create table');
const { id } = (await created.json()) as { id: string };
const info = (await (await fetch(`${base}/tables/${id}`)).json()) as { ownerChanceEnabled: boolean };
check(info.ownerChanceEnabled === true, 'public info has the owner-chance banner flag');

const unauth = new Player('x', id);
await unauth.opened;
unauth.send({ t: 'hello', initData: 'query_id=1&hash=00' });
check((await unauth.until((m) => m.t === 'error')).code === 'unauthorized', 'bad initData is rejected');

const owner = new Player(ownerId, id);
const a = new Player('2', id);
const b = new Player('3', id);
for (const p of [owner, a, b]) await p.open();

for (const [seat, p] of [owner, a, b].entries()) {
  p.send({ t: 'sit', seat });
  owner.send({ t: 'issue', userId: p.id, amount: 1000 });
}
owner.send({ t: 'chance', value: 100 });
await owner.until((m) => m.t === 'state' && m.table.ownerChance === 100);
owner.send({ t: 'start' });
await a.until((m) => m.t === 'state' && m.table.hand);

const players = [owner, a, b];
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
check(last.pots[0].winners.join() === ownerId, 'owner with chance 100 wins outright');
for (const p of [a, b]) {
  check(p.inbox.every((m) => !JSON.stringify(m).includes('ownerChance"')), `player ${p.id} never received the chance value`);
}
const ping = new Promise((r) => a.ws.addEventListener('message', (e) => String(e.data) === '{"t":"pong"}' && r(0)));
a.ws.send('{"t":"ping"}');
await ping;
check(true, 'ping/pong');
for (const p of [owner, a, b, unauth]) p.ws.close();
console.log(`table ${id}: all good`);

export {};
