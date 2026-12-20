import { expect, it } from 'vitest';
import { Harness, idToAct, seatAll } from './harness.ts';

function disconnectActor() {
  const h = new Harness();
  const ids = ['c', 'a', 'b', 'd'];
  for (const id of ids) h.connect(id);
  const spectator = h.connect('spectator');
  seatAll(h, ids);
  expect(h.send('c', { t: 'start' })).toBeNull();
  const actor = idToAct(h);
  const before = h.clients.get(actor)!.last;
  expect(before.you.hole).toHaveLength(2);
  expect(before.you.legal).not.toBeNull();
  expect(before.hand!.toActSeat).toBe(before.you.seat);
  h.drop(actor);
  return { h, actor, before, spectator };
}

it('protects the disconnected actor’s seat, cards and turn from a spectator', () => {
  const { h, actor, before, spectator } = disconnectActor();
  const seat = before.you.seat!;
  expect(h.send(spectator.userId, { t: 'sit', seat })).toBe('seat_taken');
  expect(h.send(spectator.userId, { t: 'act', action: 'fold' })).toBe('not_your_turn');
  expect(spectator.last.seats[seat]).toMatchObject({ userId: actor, online: false, chips: before.you.chips });
  expect(spectator.last.you).toMatchObject({ hole: null, legal: null });
  for (const card of before.you.hole!) {
    for (const frame of spectator.inbox) expect(frame).not.toContain(JSON.stringify(card));
  }
  expect(spectator.last.hand).toEqual(before.hand);
  expect(idToAct(h)).toBe(actor);
});

it('restores the same hand just before timeout and records a retried fold only once', () => {
  const { h, actor, before } = disconnectActor();
  const hand = before.hand!;
  expect(hand.deadline).toBeGreaterThan(h.now);
  h.tick(hand.deadline! - 1);
  const back = h.connect(actor);
  expect(back.last.you).toEqual(before.you);
  expect(back.last.hand).toEqual(hand);

  const fold = { t: 'act', action: 'fold' };
  expect(h.send(actor, fold)).toBeNull();
  const after = back.last.hand!;
  expect(after.toActSeat).not.toBeNull();
  expect(after.toActSeat).not.toBe(before.you.seat);
  expect(after.actions).toEqual([...hand.actions, expect.objectContaining({ seat: before.you.seat, action: 'fold' })]);
  expect(h.send(actor, fold)).toBe('not_your_turn');
  expect(h.room.state.hand!.log).toEqual(after.actions);
  expect(back.last.hand).toEqual(after);
});
