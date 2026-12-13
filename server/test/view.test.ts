import { describe, expect, it } from 'vitest';
import { createTable, Table } from '../src/table.ts';
import { viewFor } from '../src/view.ts';
import { seeded } from './helpers.ts';

describe('seat photo', () => {
  it('shows the photo the user logged in with, null without one, and follows a new login', () => {
    const t = new Table(createTable({ id: 't', creatorId: 'c', creatorName: 'Host', smallBlind: 5, bigBlind: 10, now: 0 }), seeded(1));
    t.join('c', 'Host', 'https://t.me/i/userpic/320/c.jpg');
    t.join('a', 'A');
    t.sit('c', 0, 0);
    t.sit('a', 3, 0);
    const seats = () => viewFor(t.state, 'a', new Set()).seats;
    expect(seats()[0]).toMatchObject({ userId: 'c', photo: 'https://t.me/i/userpic/320/c.jpg' });
    expect(seats()[3]).toMatchObject({ userId: 'a', photo: null });
    t.join('c', 'Host');
    t.join('a', 'A', 'https://t.me/i/userpic/320/a.jpg');
    expect(seats()[0]!.photo).toBeNull();
    expect(seats()[3]!.photo).toBe('https://t.me/i/userpic/320/a.jpg');
  });
});

it('projects only public seat identities, antes and completed actions after a fold', () => {
  const t = new Table(createTable({ id: 't', creatorId: 'c', creatorName: 'Host', smallBlind: 5, bigBlind: 10, now: 0 }), seeded(2));
  for (const [seat, id] of ['c', 'a'].entries()) {
    t.join(id, id);
    t.sit(id, seat, 0);
    t.issue('c', id, 100, 0);
  }
  t.start('c', 0);
  const h = t.state.hand!;
  t.act(h.players[h.toAct!]!.userId, 'fold', undefined, 1);
  const last = viewFor(t.state, 'a', new Set()).lastHand!;
  expect(last.replay).toEqual({ players: [{ seat: 0, userId: 'c', ante: 0 }, { seat: 1, userId: 'a', ante: 0 }], actions: h.log });
  expect(last.replay!.actions.at(-1)?.action).toBe('fold');
  expect(last.board).toEqual([]);
  expect(last.shown).toEqual({});
});
