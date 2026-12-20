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

- Up to 9 players per table; join via the [shared invitation](../server/PROTOCOL.md#private-table-access) in signed Telegram launch data. Players are identified by their Telegram account (`initData` checked on the server), no registration.
- Server-authoritative: the server shuffles and deals, each client receives only its own hole cards. Betting, main and side pots, showdown with our evaluator.
- Chips: only the table creator can issue chips to players. No free rebuys.
- Blinds set by the creator. Turn timer 30 s, auto-fold (auto-check when checking is free).
- Equity helper at the table: on or off for everyone, chosen by the creator.
- Owner win chance: on hold until Sergey decides after testing; not built. If it comes back, it comes together with a notice visible to every player at the table.
- Hosting: Cloudflare Workers + one Durable Object per table, WebSocket, free tier. Bot token as a Cloudflare secret entered by Sergey himself.

Slices:

9. Done: game server: Worker + Durable Object, table state machine, dealing, betting, side pots, showdown, chips issued by the creator, initData auth. Runs locally with `wrangler dev`; heavy tests incl. all-ins and side pots.
10. Done: table UI in the Mini App: lobby, create table, invite link, seats, «Фолд · Чек/Колл · Рейз», timer, helper, chip issuing for the creator.
11. Done (2026-12-08): server at `poker-server.rq3m-poker.workers.dev`, bot token as a Cloudflare secret, bot's main Mini App set in BotFather, original table-number links (now for returning players only). First test with friends: works, but feels static and jerky.
12. Done (server; UI pending): tournament: equal stacks, rising blinds, play to the last player, final standings.

## Online, round 2 (agreed 2026-12-08, from Sergey's two surveys)

Russian only for now. Sergey plays on new and old iPhones and on Mac.

13. Live table (Mini App, plus a photo field from the server):
    - smooth animations at a calm pace;
    - cards fly from the deck; own cards lie face down, a tap flips them, another tap hides them;
    - flop lands as a fan; bets fly from the player as chips coloured by value; street bets slide into the pot; the pot slides to the winner;
    - all-in: every hand is revealed, each player's chance in % updates card by card, the screen dims with a pulse and vibration;
    - turn timer as a ring around the avatar; haptics on my turn, in the last 5 s, and on bets; sounds on by default;
    - dark premium table; Telegram photos as avatars; online is the first screen and the calculator second;
    - raise with ½ pot / pot / all-in buttons plus a slider; label of my current hand; pre-actions «Чек/Фолд» and «Колл любой»; evening summary;
    - a few card backs and felts to choose from; portrait and landscape; the helper at the table shows only the %; hand-rankings cheat sheet.
14. Table rules:
    - run it twice by agreement; straddle if the creator enabled it; show one or both cards or muck after winning; rabbit hunt for the player who folded;
    - join from the next hand; spectators see only the board; players pick a free seat;
    - creator can pause, kick a player and take back chips;
    - on disconnect: check/fold and keep the seat; «Отошёл»; time bank; «Твой ход» from the bot.
15. Talk: emoji reactions, quick phrases, chat, throwing items (tomato, flower…), button to call the Telegram group.
16. Modes: Omaha (4 cards), short deck (6+), bomb pot.
17. Memory: list of my tables, standing Friday table, rating all-time and monthly, achievements (rare hands, win streaks, successful bluff, funny ones), player stats visible to everyone, send a hand to a Telegram chat.

Running in parallel: 13 (Mini App), server part of 14 and 15, engine rules of 16. UI of 14–16 and all of 17 follow.

