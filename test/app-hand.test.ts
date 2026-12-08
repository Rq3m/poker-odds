import { describe, expect, it } from 'vitest';
import { Latest, emptyHand, nextHand, type Hand } from '../app/hand.ts';

interface Table extends Hand {
  mode: 'random' | 'versus';
  opponents: number;
  style: 'tight' | 'normal' | 'loose';
  target: { zone: string; index: number };
}

const played = (): Table => ({
  mode: 'versus',
  opponents: 4,
  style: 'tight',
  target: { zone: 'board', index: 4 },
  hero: [50, 46],
  villain: [12, 25],
  board: [42, 38, 0, 7, null],
  dead: [21, 16, 3],
  actions: { flop: 'bet', turn: 'raise' },
  street: 'flop',
  pot: '120',
  bet: '40',
  pickRank: 9,
});

describe('nextHand', () => {
  it('clears every field of the hand', () => {
    const next = nextHand(played());
    expect(next.hero).toEqual([null, null]);
    expect(next.villain).toEqual([null, null]);
    expect(next.board).toEqual([null, null, null, null, null]);
    expect(next.dead).toEqual([]);
    expect(next.actions).toEqual({});
    expect(next.street).toBeNull();
    expect(next.pot).toBe('');
    expect(next.bet).toBe('');
    expect(next.pickRank).toBeNull();
  });

  it('leaves nothing of the hand that emptyHand does not reset', () => {
    const next = nextHand(played());
    for (const key of Object.keys(emptyHand()) as (keyof Hand)[]) expect(next[key]).toEqual(emptyHand()[key]);
  });

  it('keeps the table: mode, opponents, style', () => {
    const next = nextHand(played());
    expect(next.mode).toBe('versus');
    expect(next.opponents).toBe(4);
    expect(next.style).toBe('tight');
  });

  it('does not share lists with the old hand or with the next one', () => {
    const old = played();
    const a = nextHand(old);
    a.hero[0] = 1;
    a.board[0] = 2;
    a.dead.push(3);
    a.actions.flop = 'check';
    const b = nextHand(old);
    expect(b.hero).toEqual([null, null]);
    expect(b.board[0]).toBeNull();
    expect(b.dead).toEqual([]);
    expect(b.actions).toEqual({});
    expect(old.hero).toEqual([50, 46]);
  });
});

describe('Latest', () => {
  it('posts at once when idle and shows the answer', () => {
    const q = new Latest<string>();
    const p = q.submit('a')!;
    expect(p.job).toBe('a');
    expect(q.settle(p.id)).toEqual({ fresh: true, next: null });
  });

  it('keeps only the newest job while one runs', () => {
    const q = new Latest<string>();
    const a = q.submit('a')!;
    expect(q.submit('b')).toBeNull();
    expect(q.submit('c')).toBeNull();
    const { fresh, next } = q.settle(a.id);
    expect(fresh).toBe(true);
    expect(next!.job).toBe('c');
    expect(q.settle(next!.id)).toEqual({ fresh: true, next: null });
  });

  it('after drop, the running job comes back stale and the waiting one is never posted', () => {
    const q = new Latest<string>();
    const old = q.submit('old hand')!;
    q.submit('old hand, more opponents');
    q.drop();
    expect(q.settle(old.id)).toEqual({ fresh: false, next: null });
  });

  it('after drop, a job for the new hand waits for the stale one and then counts', () => {
    const q = new Latest<string>();
    const old = q.submit('old hand')!;
    q.submit('old hand, more opponents');
    q.drop();
    expect(q.submit('new hand')).toBeNull();
    const first = q.settle(old.id);
    expect(first.fresh).toBe(false);
    expect(first.next!.job).toBe('new hand');
    expect(q.settle(first.next!.id).fresh).toBe(true);
  });

  it('drop when idle makes no later result stale', () => {
    const q = new Latest<string>();
    q.drop();
    const p = q.submit('new hand')!;
    expect(q.settle(p.id).fresh).toBe(true);
  });
});
