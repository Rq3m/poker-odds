import { describe, expect, it } from 'vitest';
import { TURN_MS } from '../src/hand.ts';
import { Room, type Peer } from '../src/room.ts';
import { createTable } from '../src/table.ts';
import type { TableView } from '../src/view.ts';
import { seeded } from './helpers.ts';

class Client implements Peer {
  readonly inbox: string[] = [];
  constructor(readonly userId: string) {}
  send(text: string): void {
    this.inbox.push(text);
  }
  get last(): TableView {
    const msg = JSON.parse(this.inbox.at(-1)!);
    expect(msg.t).toBe('state');
    return msg.table;
  }
}

class Harness {
  readonly room: Room;
  readonly clients = new Map<string, Client>();
  now = 0;

  constructor(ownerId: string | null, seed = 5) {
    this.room = new Room(
      createTable({ id: 'tbl', creatorId: 'c', creatorName: 'Host', smallBlind: 5, bigBlind: 10, now: 0 }),
      ownerId,
      seeded(seed),
    );
  }

  connect(id: string): Client {
    const c = new Client(id);
    this.clients.set(id, c);
    this.room.table.join(id, id.toUpperCase());
    this.room.broadcast([...this.clients.values()]);
    return c;
  }

  drop(id: string): void {
    this.clients.delete(id);
    this.room.broadcast([...this.clients.values()]);
  }

  send(id: string, msg: object): string | null {
    const error = this.room.command(id, JSON.stringify(msg), this.now);
    if (!error) this.room.broadcast([...this.clients.values()]);
    return error;
  }

  tick(now: number): void {
    this.now = now;
    this.room.tick(now);
    this.room.broadcast([...this.clients.values()]);
  }
}

function seatAll(h: Harness, ids: string[], chips = 1000): void {
  ids.forEach((id, seat) => {
    expect(h.send(id, { t: 'sit', seat })).toBeNull();
    expect(h.send('c', { t: 'issue', userId: id, amount: chips })).toBeNull();
  });
}

const hasKey = (value: unknown, key: string): boolean =>
  typeof value === 'object' && value !== null &&
  (Object.hasOwn(value, key) || Object.values(value).some((v) => hasKey(v, key)));

describe('owner chance privacy', () => {
  it('every client sees the banner flag; only the owner receives the value', () => {
    const h = new Harness('o');
    const clients = ['c', 'o', 'a', 'b'].map((id) => h.connect(id));
    seatAll(h, ['c', 'o', 'a', 'b']);
    expect(h.send('o', { t: 'chance', value: 73 })).toBeNull();
    expect(h.send('c', { t: 'start' })).toBeNull();
    for (let i = 0; i < 3; i++) h.send(h.room.state.hand ? idToAct(h) : 'c', { t: 'act', action: 'fold' });

    for (const c of clients) {
      expect(c.inbox.length).toBeGreaterThan(5);
      for (const raw of c.inbox) {
        const msg = JSON.parse(raw);
        expect(msg.table.ownerChanceEnabled).toBe(true);
        if (c.userId === 'o') continue;
        expect(hasKey(msg, 'ownerChance')).toBe(false);
        expect(raw).not.toMatch(/ownerChance"/);
        expect(raw).not.toContain('73');
      }
    }
    expect(clients[1]!.last.ownerChance).toBe(73);
    expect(clients[1]!.last.you.isOwner).toBe(true);
    expect(clients[2]!.last.you.isOwner).toBe(false);
  });

  it('nobody else can set or clear it', () => {
    const h = new Harness('o');
    h.connect('c');
    h.connect('o');
    expect(h.send('c', { t: 'chance', value: 0 })).toBe('forbidden');
    expect(h.send('o', { t: 'chance', value: 101 })).toBe('bad_value');
    expect(h.send('o', { t: 'chance', value: null })).toBeNull();
  });

  it('a table without a configured owner shows no banner and no value', () => {
    const h = new Harness(null);
    const c = h.connect('c');
    const o = h.connect('o');
    expect(h.send('o', { t: 'chance', value: 50 })).toBe('forbidden');
    for (const client of [c, o]) {
      expect(client.last.ownerChanceEnabled).toBe(false);
      expect(hasKey(client.last, 'ownerChance')).toBe(false);
    }
  });
});

function idToAct(h: Harness): string {
  const hand = h.room.state.hand!;
  return hand.players[hand.toAct!]!.userId;
}

describe('hole cards', () => {
  it('each client gets only its own cards until the showdown', () => {
    const h = new Harness(null);
    const clients = ['c', 'a', 'b'].map((id) => h.connect(id));
    seatAll(h, ['c', 'a', 'b']);
    h.send('c', { t: 'start' });
    const holes = Object.fromEntries(clients.map((c) => [c.userId, c.last.you.hole!]));
    expect(Object.values(holes).flat()).toHaveLength(6);
    expect(new Set(Object.values(holes).flat()).size).toBe(6);
    for (const c of clients) {
      const others = Object.entries(holes).filter(([id]) => id !== c.userId).flatMap(([, cards]) => cards);
      for (const raw of c.inbox) for (const card of others) expect(raw).not.toContain(`"${card}"`);
    }

    while (h.room.state.hand) {
      const id = idToAct(h);
      const l = h.room.state.hand.players[h.room.state.hand.toAct!]!;
      h.send(id, { t: 'act', action: l.bet < h.room.state.hand.currentBet ? 'call' : 'check' });
    }
    for (const c of clients) {
      const shown = c.last.lastHand!.shown;
      expect(Object.keys(shown).sort()).toEqual(['a', 'b', 'c']);
      for (const [id, cards] of Object.entries(holes)) expect(shown[id]!.cards).toEqual(cards);
      expect(c.last.you.hole).toBeNull();
    }
  });

  it('folded hands are never shown, a hand won by folds shows nothing', () => {
    const h = new Harness(null);
    const clients = ['c', 'a', 'b'].map((id) => h.connect(id));
    seatAll(h, ['c', 'a', 'b']);
    h.send('c', { t: 'start' });
    h.send(idToAct(h), { t: 'act', action: 'fold' });
    h.send(idToAct(h), { t: 'act', action: 'fold' });
    for (const c of clients) expect(c.last.lastHand).toMatchObject({ byFold: true, shown: {} });
  });

  it('the acting player is told what is legal; others are not', () => {
    const h = new Harness(null);
    const clients = ['c', 'a', 'b'].map((id) => h.connect(id));
    seatAll(h, ['c', 'a', 'b']);
    h.send('c', { t: 'start' });
    const [c, a, b] = clients;
    expect(c!.last.hand!.toActSeat).toBe(0);
    expect(c!.last.you.legal).toEqual({ canCheck: false, toCall: 10, canRaise: true, minRaiseTo: 20, maxRaiseTo: 1000 });
    expect(a!.last.you.legal).toBeNull();
    expect(b!.last.you.legal).toBeNull();
    expect(c!.last.hand!.deadline).toBe(TURN_MS);
  });
});

describe('connections', () => {
  it('disconnect keeps the seat, the timer acts for the player, reconnect restores the cards', () => {
    const h = new Harness(null);
    h.connect('c');
    const a = h.connect('a');
    const b = h.connect('b');
    seatAll(h, ['c', 'a', 'b']);
    h.send('c', { t: 'start' });
    const hole = a.last.you.hole;
    h.drop('a');
    expect(b.last.seats[1]).toMatchObject({ userId: 'a', online: false, inHand: true });
    expect(b.last.members.find((m) => m.userId === 'a')!.online).toBe(false);

    h.send('c', { t: 'act', action: 'call' });
    expect(idToAct(h)).toBe('a');
    h.tick(TURN_MS);
    expect(b.last.hand!.actions.at(-1)).toMatchObject({ seat: 1, action: 'fold', auto: true });

    const back = h.connect('a');
    expect(back.last.you.hole).toEqual(hole);
    expect(back.last.seats[1]).toMatchObject({ online: true, folded: true });
    expect(b.last.seats[1]!.online).toBe(true);
  });

  it('two connections of the same user both get that user’s view', () => {
    const h = new Harness(null);
    h.connect('c');
    h.connect('a');
    seatAll(h, ['c', 'a']);
    const second = new Client('a');
    h.clients.set('a2', second);
    h.send('c', { t: 'start' });
    expect(second.last.you.hole).toHaveLength(2);
    expect(second.last.you.userId).toBe('a');
  });
});

describe('messages', () => {
  it('rejects malformed and unknown messages with an error code', () => {
    const h = new Harness(null);
    h.connect('c');
    expect(h.room.command('c', 'not json', 0)).toBe('bad_message');
    expect(h.room.command('c', '[]', 0)).toBe('bad_message');
    expect(h.room.command('c', JSON.stringify({ t: 'dance' }), 0)).toBe('unknown_message');
    expect(h.room.command('c', 'x'.repeat(5000), 0)).toBe('bad_message');
    expect(h.room.command('c', JSON.stringify({ t: 'act', action: 'steal' }), 0)).toBe('bad_action');
    expect(h.room.command('c', JSON.stringify({ t: 'act', action: 'raise', amount: '9' }), 0)).toBe('bad_amount');
    expect(h.room.command('c', JSON.stringify({ t: 'act', action: 'fold' }), 0)).toBe('no_hand');
    expect(h.room.command('c', JSON.stringify({ t: 'issue', amount: 5 }), 0)).toBe('bad_message');
  });

  it('the creator flags the equity helper for everyone', () => {
    const h = new Harness(null);
    const c = h.connect('c');
    const a = h.connect('a');
    expect(h.send('a', { t: 'helper', on: true })).toBe('forbidden');
    expect(h.send('c', { t: 'helper', on: true })).toBeNull();
    expect(a.last.helper).toBe(true);
    expect(c.last.helper).toBe(true);
  });

  it('issued chips are visible to everyone', () => {
    const h = new Harness(null);
    h.connect('c');
    const a = h.connect('a');
    h.send('c', { t: 'issue', userId: 'a', amount: 250 });
    expect(a.last.issued).toEqual([{ to: 'a', amount: 250, at: 0 }]);
    expect(a.last.you.chips).toBe(250);
  });
});
