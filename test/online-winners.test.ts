import { expect, it } from 'vitest';
import { winningFives } from '../app/online/winners.ts';
import type { LastHandView } from '../app/online/protocol.ts';

function result(board: string, cards: string, category: number): LastHandView {
  return { id: 1, byFold: false, board: board.split(' '), shown: { me: { cards: cards.split(' '), category } },
    delta: {}, pots: [{ amount: 40, winners: ['me'], eligible: ['me','p'] }], runs: null };
}
it('uses exactly two Omaha cards even with a royal on the board', () => {
  const r = result('Ts Js Qs Ks As','8s 9s 2d 2c',8);
  expect(winningFives(r,'omaha')).toEqual([{ userId:'me', run:0, category:8, cards:['Ts','Js','Qs','8s','9s'], effect:'straight-flush' }]);
});
it('finds A6789 in 6+ and rejects missing, duplicate and folded cards', () => {
  const r = result('6s 7s 8s Qd Kh','9s As',8);
  expect(winningFives(r,'shortdeck')[0]?.effect).toBe('straight-flush');
  expect(winningFives(r,'holdem')).toEqual([]);
  expect(winningFives({...r, byFold:true},'shortdeck')).toEqual([]);
  expect(winningFives(result('6s 7s 8s Qd Kh','9s',8),'shortdeck')).toEqual([]);
  expect(winningFives(result('6s 7s 8s Qd Kh','6s As',8),'shortdeck')).toEqual([]);
});
it('tracks both tied winners on the board and the correct second-run quads kicker', () => {
  const r = result('Ts Js Qs Ks As','9c 9d',8);
  r.shown.p = { cards:['Ad','Ac'], category:8 };
  r.pots[0]!.winners.push('p');
  r.runs = [{board:r.board,pots:r.pots},{board:['9s','9h','3c','Kd','5s'],pots:[{winners:['me'],amount:20}]}];
  const f = winningFives(r,'holdem');
  expect(f.map(x => x.effect)).toEqual(['royal','royal','quads']);
  expect(f[1]?.cards).toEqual(r.board);
  expect(f[2]?.category).toBe(7);
  expect(f[2]?.cards).toEqual(['9s','9h','Kd','9c','9d']);
});
