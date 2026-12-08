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

1. Done (PR #1): engine + tests against known equities, dead cards, top-pair outs.
2. Done (PR #1, #2): Telegram Mini App on GitHub Pages (`rq3m.github.io/poker-odds`), «Против случайных» and «Рука против руки» tabs.
3. Done (PR #3): opponent style: тайт / обычный / луз switch (default обычный, `любые` keeps any two cards); villains drawn from preflop ranges (top 15 / 30 / 55% by equity vs a random hand). Tested like the engine.
4. Done: input and redesign in concept «Стикер» (picked from three in `design/concepts/`):
   - rank-then-suit card picker, haptic feedback on every tap, swipe = new hand (opponents kept);
   - outs highlighted in the deck; history of recent hands;
   - colored verdict plate: green «Колл», yellow «На грани», red «Фолд»;
   - bright, playful look; classic red/black cards; noticeable animations that never delay input; equity as the big number; sound off by default with a toggle.
5. Done: offline and board analysis: works without network after first load (service worker); next-card grid with hero equity after each possible turn/river card; villain hand distribution (made hands, flush draw, straight draws) given style and board.
6. Done: villain actions after the flop: check / bet / raise per street narrows the ranges (aggressor keeps his strongest share, callers drop their weakest, checks neutral); equity, outs/odds, next-card grid and «Что у соперника» use the narrowed ranges. Tested like the engine.
7. Done: session stats and trainer:
   - «Вечер»: starts by itself on the first hand after 6 hours without hands, or by «Новый вечер»; the last 30 are kept. Optional mark per hand on the result card: «Фолд · Колл · Ва-банк»; an all-in takes the pot in chips and «выиграл / проиграл / делёж» (share ½, ⅓, ¼). Stats: hands, calls and all-ins vs folds, how often the verdict was followed, «Везение» = Σ chips won − Σ equity × pot over all-ins with a pot and a result, equity as shown when the all-in was marked.
   - Storage: one versioned localStorage document (`poker-odds:data`, v2) with the history and the evenings; the slice 4–6 history array is migrated on first load and left in place. No Telegram CloudStorage: nothing leaves the phone.
   - «Тренажёр»: seeded random spots (hero from the loose range, 1–4 opponents, street, sometimes dead cards and villain actions, pot and call for call/fold questions), obvious spots mostly filtered out; guess the equity (slider, ±1) or call/fold; exact answer from the engine, error in pp, points, streak per sitting, all-time average error.
8. Later: text input in bot chat (the bot is @TERN_TUAPSE_BOT, backend belongs to the Tern project), server deployment.

## Online poker with friends (agreed 2026-12-08)

Multiplayer Texas Hold'em inside the same Mini App. Virtual chips only: no money, no buying or withdrawing chips.

- Up to 9 players per table; join by invite link (Mini App `startapp` parameter). Players are identified by their Telegram account (`initData` checked on the server), no registration.
- Server-authoritative: the server shuffles and deals, each client receives only its own hole cards. Betting, main and side pots, showdown with our evaluator.
- Chips: only the table creator can issue chips to players. No free rebuys.
- Blinds set by the creator. Turn timer 30 s, auto-fold (auto-check when checking is free).
- Equity helper at the table: on or off for everyone, chosen by the creator.
- Owner win chance: before each hand Sergey's Telegram account (and only it, by user id from server config) may set his chance to win the hand, or leave it off for a fair deal; the server picks the deck accordingly. Sergey has told his friends. Every player sees «На этом столе Сергей может задавать свой шанс» when joining such a table; the value itself is never sent to other clients. The banner is shown in each player's Telegram language (`language_code` from initData): Chinese for zh, Russian for ru, English otherwise.
- Hosting: Cloudflare Workers + one Durable Object per table, WebSocket, free tier. Bot token as a Cloudflare secret entered by Sergey himself.

Slices:

9. Game server: Worker + Durable Object, table state machine, dealing, betting, side pots, showdown, owner win chance, chips issued by the creator, initData auth. Runs locally with `wrangler dev`; heavy tests incl. all-ins and side pots.
10. Table UI in the Mini App: lobby, create table, invite link, seats, «Фолд · Чек/Колл · Рейз», timer, helper, chip issuing for the creator, owner chance control for Sergey, banner for everyone.
11. Launch: Sergey creates a free Cloudflare account and enters the token himself; deploy; test with friends.
12. Tournament: equal stacks, rising blinds, play to the last player, final standings.

