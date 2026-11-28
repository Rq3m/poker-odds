import { analyze, type Analysis, type Query } from '../src/engine/index.ts';

export interface Request {
  id: number;
  query: Query;
}

export interface Response {
  id: number;
  analysis: Analysis;
  ms: number;
}

self.onmessage = (event: MessageEvent<Request>) => {
  const started = performance.now();
  const analysis = analyze(event.data.query);
  const response: Response = { id: event.data.id, analysis, ms: performance.now() - started };
  self.postMessage(response);
};
