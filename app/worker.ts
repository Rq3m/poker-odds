import {
  RangeExhaustedError,
  analyze,
  equityVsHands,
  makeQuestion,
  nextCardEquities,
  rangesFor,
  variantEquity,
  villainHands,
  type Analysis,
  type Card,
  type EquityResult,
  type NextCardResult,
  type Query,
  type TrainerQuestion,
  type Variant,
  type VillainHands,
} from '../src/engine/index.ts';
import { showdownOdds, variantOdds } from './online/odds.ts';

export interface Versus {
  hero: Card[];
  villain: Card[];
  board: Card[];
  dead: Card[];
}

export type Request =
  | { id: number; kind: 'random'; query: Query }
  | { id: number; kind: 'versus'; spot: Versus }
  | { id: number; kind: 'next'; query: Query }
  | { id: number; kind: 'villain'; query: Query }
  | { id: number; kind: 'train'; seed: number }
  | { id: number; kind: 'odds'; hands: Card[][]; boards: Card[][]; dead?: Card[]; variant?: Variant }
  | { id: number; kind: 'variant'; variant: Variant; hero: Card[]; board: Card[]; opponents: number };

export type Response =
  | { id: number; kind: 'random'; analysis: Analysis; ms: number }
  | { id: number; kind: 'versus'; equity: EquityResult; ms: number }
  | { id: number; kind: 'next'; grid: NextCardResult; ms: number }
  | { id: number; kind: 'villain'; villain: VillainHands; ms: number }
  | { id: number; kind: 'train'; question: TrainerQuestion; ms: number }
  | { id: number; kind: 'odds'; odds: number[][]; ms: number }
  | { id: number; kind: 'variant'; equity: number; ms: number }
  | { id: number; kind: 'error'; message: string; ms: number };

const spotOf = (q: Query) => {
  const { opponentRange, opponentRanges } = rangesFor(q);
  return { hero: q.hero, board: q.board, opponents: q.opponents, opponentRange, opponentRanges, dead: q.dead };
};

function answer(request: Request): Response {
  const { id } = request;
  switch (request.kind) {
    case 'random':
      return { id, kind: 'random', analysis: analyze(request.query), ms: 0 };
    case 'versus': {
      const { hero, villain, board, dead } = request.spot;
      return { id, kind: 'versus', equity: equityVsHands(hero, [villain], board, {}, dead), ms: 0 };
    }
    case 'next':
      return { id, kind: 'next', grid: nextCardEquities(spotOf(request.query)), ms: 0 };
    case 'villain':
      return { id, kind: 'villain', villain: villainHands(spotOf(request.query)), ms: 0 };
    case 'train':
      return { id, kind: 'train', question: makeQuestion(request.seed), ms: 0 };
    case 'odds': {
      const { variant = 'holdem', hands, boards } = request;
      const odds = boards.map((b) => (variant === 'holdem' ? showdownOdds(hands, b, request.dead) : variantOdds(variant, hands, b, undefined, request.dead)));
      return { id, kind: 'odds', odds, ms: 0 };
    }
    case 'variant': {
      const { variant, hero, board, opponents } = request;
      const { equity } = variantEquity(variant, { hero, board, randomOpponents: opponents }, { iterations: 40_000 });
      return { id, kind: 'variant', equity, ms: 0 };
    }
  }
}

self.onmessage = (event: MessageEvent<Request>) => {
  const started = performance.now();
  let response: Response;
  try {
    response = answer(event.data);
  } catch (e) {
    if (!(e instanceof RangeExhaustedError)) throw e;
    response = { id: event.data.id, kind: 'error', message: e.message, ms: 0 };
  }
  response.ms = performance.now() - started;
  self.postMessage(response);
};
