import { expect, it } from 'vitest';
import { replayFrames } from '../app/online/replay.ts';
import type { LastHandView } from '../app/online/protocol.ts';

const last: LastHandView = {
  id: 8, board: ['Ah','Kc','Qd','Jh','Th'], pots: [{ amount: 40, winners: ['a'], eligible: ['a','b'] }],
  delta: {}, shown: {}, byFold: false, runs: null,
  replay: { players: [{ seat: 0, userId: 'a', ante: 2 }, { seat: 1, userId: 'b', ante: 2 }], actions: [
    { seat: 0, action: 'sb', to: 5, street: 'preflop' },
    { seat: 1, action: 'bb', to: 10, street: 'preflop' },
    { seat: 0, action: 'call', to: 10, street: 'preflop' },
    { seat: 0, action: 'bet', to: 8, street: 'flop' },
    { seat: 1, action: 'call', to: 8, street: 'flop' },
  ] },
};
it('counts only increments, reveals each street in sequence and never fabricates missing actions', () => {
  const frames = replayFrames(last);
  expect(frames.map(f => f.pot)).toEqual([4,9,19,24,24,32,40,40,40,40]);
  expect(frames.map(f => f.board.length)).toEqual([0,0,0,0,3,3,3,4,5,5]);
  expect(replayFrames({ ...last, replay: undefined })).toEqual([expect.objectContaining({ final: true })]);
});

it('resolves the original actor by ID, falling back to the original seat', () => {
  const frames = replayFrames(last, id => id === 'a' ? 'Иван' : undefined);
  expect(frames[1]!.title).toBe('Иван · МБ 5');
  expect(frames[2]!.title).toBe('Место 2 · ББ 10');
});
