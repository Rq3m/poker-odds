export interface Totals {
  hands: number;
  vpip: number;
  pfr: number;
  aggr: number;
  calls: number;
  sawFlop: number;
  showdown: number;
  wonShowdown: number;
  biggestPot: number;
}

export interface PlayerStats {
  userId: string;
  hands: number;
  vpip: number | null;
  pfr: number | null;
  af: number | null;
  wtsd: number | null;
  wsd: number | null;
  biggestPot: number;
}

const percent = (n: number, of: number): number | null => (of === 0 ? null : Math.round((1000 * n) / of) / 10);

export function statsOf(userId: string, t: Totals): PlayerStats {
  return {
    userId,
    hands: t.hands,
    vpip: percent(t.vpip, t.hands),
    pfr: percent(t.pfr, t.hands),
    af: t.calls === 0 ? null : Math.round((100 * t.aggr) / t.calls) / 100,
    wtsd: percent(t.showdown, t.sawFlop),
    wsd: percent(t.wonShowdown, t.showdown),
    biggestPot: t.biggestPot,
  };
}
