# Poker odds bot — plan

Personal Telegram tool for a home Texas Hold'em game among friends who all openly use helpers.
Only Sergey uses it. No real money features, no poker-site integration, no screen reading.

## Agreed (2026-11-29)

- Input: hole cards, board, number of opponents (1–8, default 1), optional pot and bet.
- Notation: Russian suits ч б т п (hearts, diamonds, clubs, spades), ranks Т К Д В 10/Т…2. Suit always follows rank: «Тт» = ace of clubs. English (A K Q J T, h d c s) and ♥♦♣♠ accepted too.
- Dead cards: cards known to be out of the deck (`нет Кп 7ч`), excluded from equity and outs. Mini App gets a way to mark them.
- Output: equity vs N random hands, outs with chance to hit by turn / by river (strong outs, plus top-pair outs as a separate line), pot odds when pot and bet are given, one-line hint.
- Engine in TypeScript so it runs inside the Mini App with no backend.
- Bot token only in local `.env` (git-ignored), entered by Sergey. Never in chat or logs.

## Slices

1. Engine + tests against known equities (AA vs KK preflop ≈ 82%). Pure library, CLI for manual checks.
2. Telegram Mini App: card picker buttons, opponents stepper, pot/bet inputs, result card. Hosting and BotFather bot agreed with Sergey before the slice.
3. Later: text input in bot chat, server deployment.
