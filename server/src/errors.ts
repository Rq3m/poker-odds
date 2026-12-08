export class GameError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
