import { expect, it } from 'vitest';
import { localProfile, sample, startClass } from '../app/online/profile.ts';
import type { LastHandView, TableView } from '../app/online/protocol.ts';

const last: LastHandView = { id: 8, board: [], delta: {}, shown: {}, byFold: false, runs: null,
  pots: [{ winners: ['me','p'], eligible: ['me','p'], amount: 80 }],
  replay: { players: [{ seat: 3, userId: 'me', ante: 0 }], actions: [
    {seat:3, street:'preflop', action:'bb', to:10},
    {seat:3, street:'preflop', action:'raise', to:20},
    {seat:3, street:'flop', action:'check', to:0, auto:true},
    {seat:1, street:'turn', action:'bet', to:20},
    {seat:3, street:'turn', action:'allin', to:20},
  ] },
};
it('counts a split once and distinguishes an all-in call from a raise', () => {
  expect(sample(last,'me','AKs')).toEqual({id:8,win:true,moves:2,aggressive:1,start:'AKs'});
  expect(sample(last,'spectator','AKs')).toBeNull();
  expect(startClass(['Td','Ad','Ah','Tc'])).toBe('AATT');
  expect(startClass(['6d','Ac'])).toBe('A6o');
  const blind = {...last, replay:{...last.replay!,actions:last.replay!.actions.slice(0,1)}};
  expect(sample(blind,'me','AA')).toMatchObject({moves:0,start:null});
});
it('stores no exact cards, skips unseen hands, deduplicates and isolates viewers', () => {
  const data = new Map<string,string>();
  const store = {read:(k:string) => data.get(k) ?? null,write:(k:string,v:string) => data.set(k,v)};
  const profile = localProfile(store);
  const t = {id:'test', you:{userId:'me',hole:null},lastHand:last,hand:null} as TableView;
  profile.observe(t);
  expect(profile.view(false)).toContain('Пока нет данных');
  for(let i=0;i<2;i++){
    profile.observe({...t,hand:{id:8},you:{userId:'me',hole:['Kh','Ah']}} as TableView);
    profile.observe(t);
  }
  expect(profile.view(false)).toContain('AKs × 1');
  expect([...data.values()].join('')).not.toMatch(/Kh|Ah/);
  const restored = localProfile(store);
  restored.observe(t);
  expect(restored.view(false)).toContain('50% · 1/2');
  restored.observe({...t,you:{...t.you,userId:'p'}});
  expect(restored.view(false)).not.toContain('AKs');
});
