import { describe, expect, it } from 'vitest';
import { TURN_MS, legal, type ActionKind } from '../src/hand.ts';
import { createTable, HAND_PAUSE_MS, Table, type TableState } from '../src/table.ts';
import { seeded } from './helpers.ts';

const CREATOR = 'c';

function makeTable(o: { players?: string[]; chips?: number; ownerId?: string | null; seed?: number } = {}) {
  const state = createTable({ id: 't', creatorId: CREATOR, creatorName: 'Host', smallBlind: 5, bigBlind: 10, now: 0 });
  const t = new Table(state, { ownerId: o.ownerId ?? null, random: seeded(o.seed ?? 1) });
  (o.players ?? []).forEach((id, seat) => {
    t.join(id, id.toUpperCase());
    t.sit(id, seat, 0);
    if (o.chips) t.issue(CREATOR, id, o.chips, 0);
  });
  return t;
}

const hand = (t: Table) => t.state.hand!;
const toAct = (t: Table) => hand(t).players[hand(t).toAct!]!.userId;
const chips = (s: TableState) => Object.values(s.members).reduce((sum, m) => sum + m.chips, 0);

describe('seats', () => {
  it('sit, seat taken, sit twice, leave', () => {
    const t = makeTable({ players: ['c'] });
    t.join('a', 'A');
    expect(() => t.sit('a', 0, 0)).toThrow('seat_taken');
    expect(() => t.sit('a', 9, 0)).toThrow('bad_seat');
    expect(() => t.sit('a', 1.5, 0)).toThrow('bad_seat');
    expect(() => t.sit('zz', 2, 0)).toThrow('not_a_member');
    t.sit('a', 4, 0);
    expect(() => t.sit('a', 5, 0)).toThrow('already_seated');
    expect(t.state.seats[4]).toBe('a');
    t.leave('a', 0);
    expect(t.state.seats[4]).toBeNull();
    expect(t.state.members.a!.seat).toBeNull();
    expect(() => t.leave('a', 0)).toThrow('not_seated');
  });

  it('leaving in the middle of a hand folds the player and frees the seat when the hand ends', () => {
    const t = makeTable({ players: ['c', 'a', 'b'], chips: 500 });
    t.start(CREATOR, 0);
    expect(hand(t).players.map((p) => p.userId)).toEqual(['c', 'a', 'b']);
    t.leave('b', 0);
    expect(t.state.seats[2]).toBe('b');
    expect(hand(t).players[2]!.folded).toBe(true);
    t.act(toAct(t), 'fold', undefined, 0);
    expect(t.state.hand).toBeNull();
    expect(t.state.seats[2]).toBeNull();
    expect(t.state.members.b!.chips).toBe(490);
  });

  it('a player keeps the chips after leaving and getting up does not refill them', () => {
    const t = makeTable({ players: ['c', 'a'], chips: 100 });
    t.leave('a', 0);
    t.sit('a', 5, 0);
    expect(t.state.members.a!.chips).toBe(100);
  });
});

describe('hands start and the button moves', () => {
  it('nothing is dealt until the creator starts the table and two players have chips', () => {
    const t = makeTable({ players: ['c', 'a'] });
    expect(() => t.start('a', 0)).toThrow('forbidden');
    t.start(CREATOR, 0);
    expect(t.state.hand).toBeNull();
    t.issue(CREATOR, 'c', 100, 0);
    expect(t.state.hand).toBeNull();
    t.issue(CREATOR, 'a', 100, 0);
    expect(t.state.hand).not.toBeNull();
  });

  it('the button moves to the next player with chips and empty seats are skipped', () => {
    const t = makeTable({ players: ['c', 'a', 'b'], chips: 1000 });
    t.start(CREATOR, 0);
    const buttons: number[] = [];
    let now = 0;
    for (let i = 0; i < 4; i++) {
      buttons.push(hand(t).button);
      while (t.state.hand) t.act(toAct(t), 'fold', undefined, now);
      now += HAND_PAUSE_MS;
      t.tick(now);
    }
    expect(buttons).toEqual([0, 1, 2, 0]);
  });

  it('the next hand waits for the pause after a hand', () => {
    const t = makeTable({ players: ['c', 'a'], chips: 100 });
    t.start(CREATOR, 0);
    t.act(toAct(t), 'fold', undefined, 1000);
    expect(t.state.hand).toBeNull();
    expect(t.nextWake()).toBe(1000 + HAND_PAUSE_MS);
    t.tick(1000 + HAND_PAUSE_MS - 1);
    expect(t.state.hand).toBeNull();
    t.tick(1000 + HAND_PAUSE_MS);
    expect(t.state.hand!.id).toBe(2);
  });

  it('pause lets the current hand finish and deals no more', () => {
    const t = makeTable({ players: ['c', 'a'], chips: 100 });
    t.start(CREATOR, 0);
    t.pause(CREATOR);
    expect(t.state.hand).not.toBeNull();
    t.act(toAct(t), 'fold', undefined, 0);
    expect(t.nextWake()).toBeNull();
    t.tick(HAND_PAUSE_MS * 10);
    expect(t.state.hand).toBeNull();
  });

  it('a busted player is not dealt in until the creator issues more chips', () => {
    const t = makeTable({ players: ['c', 'a', 'b'], chips: 10 });
    t.state.members.b!.chips = 0;
    t.start(CREATOR, 0);
    expect(hand(t).players.map((p) => p.userId)).toEqual(['c', 'a']);
  });

  it('blinds are set by the creator and apply from the next hand', () => {
    const t = makeTable({ players: ['c', 'a'], chips: 1000 });
    expect(() => t.setBlinds('a', 50, 100)).toThrow('forbidden');
    expect(() => t.setBlinds(CREATOR, 20, 10)).toThrow('bad_blinds');
    expect(() => t.setBlinds(CREATOR, 0, 10)).toThrow('bad_blinds');
    t.start(CREATOR, 0);
    t.setBlinds(CREATOR, 50, 100);
    expect(hand(t).currentBet).toBe(10);
    t.act(toAct(t), 'fold', undefined, 0);
    t.tick(HAND_PAUSE_MS);
    expect(hand(t).currentBet).toBe(100);
  });

  it('sit out skips the player from the next hand, sit in brings them back', () => {
    const t = makeTable({ players: ['c', 'a', 'b'], chips: 1000 });
    t.sitOut('b');
    t.start(CREATOR, 0);
    expect(hand(t).players.map((p) => p.userId)).toEqual(['c', 'a']);
    t.sitIn('b', 0);
    t.act(toAct(t), 'fold', undefined, 0);
    t.tick(HAND_PAUSE_MS);
    expect(hand(t).players.map((p) => p.userId)).toEqual(['c', 'a', 'b']);
  });
});

describe('chips', () => {
  it('only the creator issues chips, positive whole amounts only', () => {
    const t = makeTable({ players: ['c', 'a'] });
    expect(() => t.issue('a', 'a', 100, 0)).toThrow('forbidden');
    expect(() => t.issue(CREATOR, 'a', 0, 0)).toThrow('bad_amount');
    expect(() => t.issue(CREATOR, 'a', -5, 0)).toThrow('bad_amount');
    expect(() => t.issue(CREATOR, 'a', 2.5, 0)).toThrow('bad_amount');
    expect(() => t.issue(CREATOR, 'a', '100', 0)).toThrow('bad_amount');
    expect(() => t.issue(CREATOR, 'nobody', 100, 0)).toThrow('not_a_member');
    t.issue(CREATOR, 'a', 100, 7);
    t.issue(CREATOR, 'c', 300, 8);
    expect(t.state.members.a!.chips).toBe(100);
    expect(t.state.issued).toEqual([
      { to: 'a', amount: 100, at: 7 },
      { to: 'c', amount: 300, at: 8 },
    ]);
  });

  it('no chips to a player dealt into the current hand; others at the table can get them', () => {
    const t = makeTable({ players: ['c', 'a'], chips: 100 });
    t.join('s', 'Spectator');
    t.start(CREATOR, 0);
    expect(() => t.issue(CREATOR, 'a', 50, 0)).toThrow('in_hand');
    expect(() => t.issue(CREATOR, 'c', 50, 0)).toThrow('in_hand');
    t.issue(CREATOR, 's', 50, 0);
    expect(t.state.members.s!.chips).toBe(50);
    t.act(toAct(t), 'fold', undefined, 0);
    t.issue(CREATOR, 'a', 50, 0);
  });

  it('chips are conserved over many random hands', () => {
    const players = ['c', 'a', 'b', 'd', 'e', 'f'];
    const t = makeTable({ players, seed: 7 });
    const issuedStacks = [40, 100, 250, 600, 1000, 25];
    players.forEach((id, i) => t.issue(CREATOR, id, issuedStacks[i]!, 0));
    const r = seeded(99);
    t.start(CREATOR, 0);
    let total = chips(t.state);
    let now = 0;
    let hands = 0;
    for (let step = 0; step < 40_000 && hands < 1500; step++) {
      const h = t.state.hand;
      if (!h) {
        hands++;
        const broke = Object.values(t.state.members).filter((m) => m.chips === 0);
        for (const m of broke) {
          const amount = 1 + r.int(300);
          t.issue(CREATOR, m.id, amount, now);
          total += amount;
        }
        now += HAND_PAUSE_MS;
        t.tick(now);
        continue;
      }
      const i = h.toAct!;
      const l = legal(h, i);
      const options: [ActionKind, number?][] = [['fold']];
      if (l.canCheck) options.push(['check'], ['check']);
      else options.push(['call'], ['call']);
      if (l.canRaise) {
        options.push(['raise', l.minRaiseTo], ['allin']);
        options.push(['raise', l.minRaiseTo + r.int(l.maxRaiseTo - l.minRaiseTo + 1)]);
      }
      const [kind, amount] = options[r.int(options.length)]!;
      if (r.int(50) === 0) t.tick(h.deadline!);
      else t.act(h.players[i]!.userId, kind, amount, now);
      for (const p of t.state.hand?.players ?? []) {
        expect(p.stack).toBeGreaterThanOrEqual(0);
        expect(p.bet).toBeGreaterThanOrEqual(0);
      }
      const inPlay = t.state.hand ? t.state.hand.players.reduce((s, p) => s + p.committed, 0) : 0;
      const outside = Object.values(t.state.members).reduce((s, m) => {
        const p = t.state.hand?.players.find((q) => q.userId === m.id);
        return s + (p ? p.stack : m.chips);
      }, 0);
      expect(inPlay + outside).toBe(total);
    }
    expect(hands).toBeGreaterThan(300);
  });
});

describe('turn timer', () => {
  it('times out: auto-check, then auto-fold, two misses in a row sit the player out', () => {
    const t = makeTable({ players: ['c', 'a', 'b'], chips: 1000 });
    t.start(CREATOR, 0);
    expect(t.nextWake()).toBe(TURN_MS);
    t.act('c', 'call', undefined, 0);
    t.act('a', 'call', undefined, 0);
    expect(toAct(t)).toBe('b');
    t.tick(TURN_MS - 1);
    expect(toAct(t)).toBe('b');
    t.tick(TURN_MS);
    expect(hand(t).log.at(-1)).toMatchObject({ seat: 2, action: 'check', auto: true });
    expect(t.state.members.b!.missed).toBe(1);
    t.act('a', 'bet', 10, TURN_MS);
    t.tick(2 * TURN_MS);
    expect(hand(t).log.at(-1)).toMatchObject({ seat: 2, action: 'fold', auto: true });
    expect(t.state.members.b!.sittingOut).toBe(true);
  });

  it('acting resets the missed-turn count', () => {
    const t = makeTable({ players: ['c', 'a'], chips: 1000 });
    t.start(CREATOR, 0);
    t.tick(TURN_MS);
    expect(t.state.members.c!.missed).toBe(1);
    const now = TURN_MS + HAND_PAUSE_MS;
    t.tick(now);
    t.act('a', 'call', undefined, now);
    t.act('c', 'check', undefined, now);
    expect(t.state.members.c!.missed).toBe(0);
  });
});

describe('creator and owner settings', () => {
  it('equity helper flag is set by the creator only', () => {
    const t = makeTable({ players: ['c', 'a'] });
    expect(() => t.setHelper('a', true)).toThrow('forbidden');
    expect(() => t.setHelper(CREATOR, 'yes')).toThrow('bad_value');
    t.setHelper(CREATOR, true);
    expect(t.state.helper).toBe(true);
  });

  it('owner chance can be set only by the configured owner, 0–100 or off', () => {
    const t = makeTable({ players: ['c', 'o'], ownerId: 'o' });
    expect(() => t.setOwnerChance('c', 50)).toThrow('forbidden');
    for (const bad of [-1, 101, 50.5, '50', true]) expect(() => t.setOwnerChance('o', bad)).toThrow('bad_value');
    t.setOwnerChance('o', 0);
    expect(t.state.ownerChance).toBe(0);
    t.setOwnerChance('o', 100);
    t.setOwnerChance('o', null);
    expect(t.state.ownerChance).toBeNull();
    const fair = makeTable({ players: ['c', 'o'] });
    expect(() => fair.setOwnerChance('o', 50)).toThrow('forbidden');
  });
});
