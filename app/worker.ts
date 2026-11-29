import {
  RangeExhaustedError,
  analyze,
  equityVsHands,
  type Analysis,
  type Card,
  type EquityResult,
  type Query,
} from '../src/engine/index.ts';

export interface Versus {
  hero: Card[];
  villain: Card[];
  board: Card[];
  dead: Card[];
}

export type Request = { id: number; kind: 'random'; query: Query } | { id: number; kind: 'versus'; spot: Versus };

export type Response =
  | { id: number; kind: 'random'; analysis: Analysis; ms: number }
  | { id: number; kind: 'versus'; equity: EquityResult; ms: number }
  | { id: number; kind: 'error'; message: string; ms: number };

self.onmessage = (event: MessageEvent<Request>) => {
  const started = performance.now();
  const request = event.data;
  let response: Response;
  if (request.kind === 'random') {
    try {
      response = { id: request.id, kind: 'random', analysis: analyze(request.query), ms: 0 };
    } catch (e) {
      if (!(e instanceof RangeExhaustedError)) throw e;
      response = { id: request.id, kind: 'error', message: e.message, ms: 0 };
    }
  } else {
    const { hero, villain, board, dead } = request.spot;
    response = { id: request.id, kind: 'versus', equity: equityVsHands(hero, [villain], board, {}, dead), ms: 0 };
  }
  response.ms = performance.now() - started;
  self.postMessage(response);
};
