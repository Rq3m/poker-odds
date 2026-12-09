import { expect } from 'vitest';
import type { Variant } from '../../src/engine/variants.ts';
import type { Random } from '../src/random.ts';
import { Room, type Peer } from '../src/room.ts';
import { createTable } from '../src/table.ts';
import type { TableView } from '../src/view.ts';
import { seeded } from './helpers.ts';

export class Client implements Peer {
  readonly inbox: string[] = [];
  constructor(readonly userId: string) {}
  send(text: string): void {
    this.inbox.push(text);
  }
  frames(t: string): Record<string, any>[] {
    return this.inbox.map((x) => JSON.parse(x)).filter((m) => m.t === t);
  }
  get last(): TableView {
    const states = this.frames('state');
    expect(states.length).toBeGreaterThan(0);
    return states.at(-1)!.table;
  }
}

export class Harness {
  readonly room: Room;
  readonly clients = new Map<string, Client>();
  now = 0;

  constructor(random: Random | number = 5, variant?: Variant) {
    this.room = new Room(
      createTable({ id: 'tbl', creatorId: 'c', creatorName: 'Host', variant, smallBlind: 5, bigBlind: 10, now: 0 }),
      typeof random === 'number' ? seeded(random) : random,
    );
  }

  get peers(): Client[] {
    return [...this.clients.values()];
  }

  get online(): Set<string> {
    return new Set(this.peers.map((c) => c.userId));
  }

  connect(id: string): Client {
    const c = new Client(id);
    this.clients.set(id, c);
    this.room.table.join(id, id.toUpperCase());
    this.room.broadcast(this.peers);
    return c;
  }

  drop(id: string): void {
    this.clients.delete(id);
    this.room.broadcast(this.peers);
  }

  send(id: string, msg: object): string | null {
    const error = this.room.command(id, JSON.stringify(msg), this.now);
    this.room.flush(this.peers);
    return error;
  }

  tick(now: number): void {
    this.now = now;
    this.room.tick(now, this.online);
    this.room.flush(this.peers);
  }
}

export function seatAll(h: Harness, ids: string[], chips = 1000): void {
  ids.forEach((id, seat) => {
    expect(h.send(id, { t: 'sit', seat })).toBeNull();
    expect(h.send('c', { t: 'issue', userId: id, amount: chips })).toBeNull();
  });
}

export function idToAct(h: Harness): string {
  const hand = h.room.state.hand!;
  return hand.players[hand.toAct!]!.userId;
}
