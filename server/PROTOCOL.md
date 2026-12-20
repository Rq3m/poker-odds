# Game server protocol

Cloudflare Worker + one Durable Object per table. Virtual chips only.
All bodies and WebSocket frames are JSON. Times are Unix milliseconds of the server clock. Cards are two-letter codes: rank `23456789TJQKA`, suit `cdhs` (`Ah`, `Tc`).

## Auth

Every request is made as a Telegram user. The client sends the Mini App's raw `Telegram.WebApp.initData` string; the server checks its HMAC-SHA256 against `BOT_TOKEN` (Telegram's Web App rules) and that `auth_date` is no older than 24 hours.
User id = `user.id` as a string; the name is `first_name last_name`, else `username`, cut to 32 characters. The photo is `user.photo_url` when it is a plain `https://` link of up to 500 characters, else none; a dev login has none.

## Private table access

Server prerequisites are a verified bot token, `OWNER_TELEGRAM_ID` (one positive decimal Telegram user ID), and `APP_ORIGIN` (the Mini App's exact HTTPS origin without a path or trailing slash). Leave `DEV_AUTH` unset. Missing configuration, development login mode, changed ownership and tables predating the private access record fail closed. No automatic adoption or migration. No values are shipped here. Configure separately before a coordinated Worker and Mini App release. Never log request bodies, authorization headers or access responses at the edge.

Only the configured Telegram owner creates, reopens, manages or ends a table. The invitation uses the bot's main or named Mini App with `startapp=<id>_<32 lowercase hex characters>` (43 characters, 128 random bits). Anyone who receives or forwards it can enter with a verified Telegram login. A table id, roster entry, group membership or client role flag alone grants nothing.

Use `POST /tables/:id/access` with the exact configured Origin, the same Authorization header as creation and JSON. Responses use `Cache-Control: no-store` and origin-specific CORS. The table serializes management and admission. Invalid authentication gets 401 and denied actions get 403.

| JSON body | Result |
|---|---|
| `{"action":"invite"}` | Owner retrieves the current `{link}` start parameter, creating one if absent. Only the owner's temporary dialog builds the full invitation for manual copying. |
| `{"action":"disable"}` | Owner removes the current invitation. Existing identity grants, sockets and stacks are unaffected. |
| `{"action":"replace"}` | Owner replaces the invitation atomically and receives the new `{link}`. |
| `{"action":"join"}` | Guest launch. The server reads only the HMAC-verified `start_param` from initData and matches the current invitation of this table. Success binds this Telegram ID until game end. No secret is returned. |
| `{"action":"finish","confirm":true}` | Owner only, between hands. A live hand, including a paused one, returns 409. Stops play, persists closure, removes the alarm and closes all sockets. Even the owner loses admission to that table. |

The client checks metadata before connecting. Returning guests can use their existing identity grant even via a stale link. A disconnect, pause or individual showdown leaves the invitation valid. Normal game clocks and stack changes continue. A tournament final seals admission while existing users can reconnect to see results. A rematch starts a separate table with fresh access. Close 4004 stops automatic reconnect and hides the table.

Existing #27 identity grants retain their ticket and original expiry. Entering with the shared link upgrades that identity through game end without invalidating active sockets. Unused codes cannot be redeemed. Tables without an access record stay inaccessible. No state reset or data conversion is required.

The retrievable invitation lives in the private access record, separate from table state, history, notifications and shared frames. The app adds no invitation to its storage. Signed Telegram initData can itself contain the invitation. Keep the SDK session intact for reloads, use HTTPS/WSS, and exclude launch query strings (including `tgWebAppStartParam`), authentication headers, WebSocket greetings and private responses from logs and analytics. The app removes invitation launch fields from browser history after SDK initialization and uses a no-referrer policy. Initial hosting requests and Telegram's own storage are outside the app's control.

History lists include only admitted tables. Rating, statistics and awards are scoped to that list (50 recent plus standing tables) and an optional admitted current table supplied as `table`. Hand sharing requires current access. Reopen copies the roster and settings but starts with fresh admissions. The optional group link has no authorization role.

## HTTP

| Request | Answer |
|---|---|
| `POST /tables`, header `Authorization: tma <initData>`, body `{ "variant": "omaha", "smallBlind": 5, "bigBlind": 10 }` (blinds default 1 / 2; whole numbers, 1 ≤ small ≤ big ≤ 1 000 000) | `201 { "id": "k3m9x2pq7a" }`. Only the configured owner may create (403 otherwise). The id routes returning users only. `variant`: `"holdem"` (default), `"omaha"` or `"shortdeck"`, see [Variants](#variants); fixed for the life of the table. Anything else: `400 { "error": "bad_variant" }`. |
| `POST /tables` with `{ "tournament": { … } }` | A tournament table, see [Tournament](#tournament). `variant` works the same; `smallBlind` / `bigBlind` are ignored, the first level sets them. Bad settings: `400 { "error": "bad_tournament" }`. |
| `GET /tables/:id` | `200 { id, mode, variant, smallBlind, bigBlind, seated, maxSeats, tournament }`, or 401 without signed authorization, 403 without access. `mode` is `"cash"` or `"tournament"`; `tournament` is `null` for cash, else `{ status: "registering" \| "running" \| "finished", startingStack, entrants }` (`entrants` = seated players while registering). |
| `GET /tables/:id/ws` with `Upgrade: websocket` | the table's socket, see below. `404` for an unknown table. |
| `/memory/…` | history, my tables, rating, achievements, stats, share a hand, see [Memory](#memory). |

Errors: `{ "error": "unauthorized" | "bad_blinds" | "bad_variant" | "bad_tournament" | "bad_message" | "not_found" | "method_not_allowed" }`. Outside the access endpoint CORS is open (`*`); auth is in the header, not in cookies.

## WebSocket

The first frame must be `{"t":"hello","initData":"…"}`. The answer is `{"t":"welcome","userId":"…","name":"…"}` followed by a `state` and the recent chat (`{"t":"chat","lines":[…]}`, see [Talk](#talk)). A bad `initData` gets `{"t":"error","code":"unauthorized"}` and the socket is closed with code 4001; a user kicked from a hand still in progress gets `kicked` and code 4003.
Joining makes the user a member of the table (up to 40 members, 9 seats). A member with no seat is a spectator: sees the seats, board, pot, actions and chat, never a hole card that was not shown, and can be given chips.

After every change the server sends each connected user `{"t":"state","table":{…}}`, built for that user. Errors go only to the sender: `{"t":"error","code":"…"}`.
`{"t":"ping"}` → `{"t":"pong"}`, answered without waking the table.
`{"t":"visible","on":false|true}`: the Mini App went to the background or came back (send it on `visibilitychange`). Only for the «your turn» message; a fresh socket counts as visible.

### Client → server

| Frame | Who | Notes |
|---|---|---|
| `{"t":"sit","seat":0..8}` | anyone | `seat_taken`, `already_seated`, `bad_seat` |
| `{"t":"leave"}` | seated | Folds a live hand at once; the seat is freed when the hand ends. Chips stay with the player at this table. |
| `{"t":"sitOut"}` / `{"t":"sitIn"}` | seated | «Отошёл»: keeps the seat, not dealt from the next hand until `sitIn`. See [missed blind](#sitting-out-and-the-missed-blind). |
| `{"t":"act","action":"fold"\|"check"\|"call"\|"bet"\|"raise"\|"allin","amount":n}` | player to act | `amount` (for `bet`/`raise`) is the total the player's bet on this street becomes ("raise to"). `bet` and `raise` are the same thing. `paused` while the table is paused. At a pot-limit table `allin` is a raise like any other: `amount_too_big` when the stack is more than the pot allows. |
| `{"t":"runTwice","agree":true\|false}` | player in the vote | Answer to the run-it-twice question, see [Run it twice](#run-it-twice). `no_vote`, `not_in_hand`. |
| `{"t":"show","cards":[0]\|[1]\|[0,1]}` | player dealt into the last hand | Turns up some or all hole cards of `lastHand` (distinct indexes into the player's `hole`: 0–1, at Omaha 0–3). Allowed until the next hand ends; adds to what is already shown. Counts as the player's [choice](#between-hands). `not_in_hand`, `bad_value`. |
| `{"t":"muck"}` | player dealt into the last hand | «Не показывать»: the player's [choice](#between-hands) not to show; nothing is turned up and `show` stays possible until the next hand ends. `no_hand`, `not_in_hand`. |
| `{"t":"rabbit"}` | player who folded in the last hand | Rabbit hunt: the board cards that would have come go to this player only (`you.rabbit`). `not_folded`, `no_rabbit` (the hand reached the river or ran out). |
| `{"t":"straddle","on":true\|false}` | seated | Post a straddle whenever this player is left of the big blind. Kept until turned off; `straddle_off` when the table rule is off. |
| `{"t":"start"}` / `{"t":"pause"}` | creator | Start deals at once when two seated players have chips, then a new hand after each one ends (see [Between hands](#between-hands)); after a pause it resumes at once. Pause: between hands nothing more is dealt; in a hand the clock (turn, time bank, vote) stops and nobody may act (`paused`) until `start`, which gives back exactly the time that was left. |
| `{"t":"issue","userId":"…","amount":n}` | creator | Adds chips (1 … 10⁹) to a member. Not to a player dealt into the hand in progress (`in_hand`). The only way chips appear. |
| `{"t":"take","userId":"…","amount":n}` | creator | Takes chips back from a member's stack (1 … the stack, else `amount_too_big`). Not from a player dealt into the hand in progress (`in_hand`). Written to `issued` with a negative amount. |
| `{"t":"kick","userId":"…"}` | creator | Removes a member. Not yourself (`bad_value`). In a hand: folded at once (an all-in hand stays live), removed with what is left of the stack when the hand ends; until then the user cannot rejoin (`kicked`). Between hands: removed at once. The removed stack goes to `issued` as a negative amount. The user gets `{"t":"kicked"}` and the socket is closed with code 4002. Nothing stops them from opening the invite link again: they come back as a spectator with no chips. |
| `{"t":"blinds","small":n,"big":n}` | creator | From the next hand. |
| `{"t":"helper","on":true\|false}` | creator | Equity helper flag for everyone. |
| `{"t":"rules","straddle":bool,"runItTwice":bool}` | creator | Either field or both. `straddle` (default off) from the next hand; turning it off clears every player's `straddle`. `runItTwice` (default on at a cash table, off at a tournament) from the next vote. |
| `{"t":"bomb","next":bool,"every":n\|null,"blinds":n}` | creator | Any of the fields, at least one. `next`: mark (or unmark) the next hand as a bomb pot. `every`: 1 … 100, a bomb pot every that many hands, `null` = off (default); setting it starts the count again. `blinds`: 1 … 20, what each player puts in, in big blinds (default 2). Else `bad_value`; at a tournament `cash_only`. See [Bomb pot](#bomb-pot). |
| `{"t":"group","link":"https://t.me/…"\|null}` | creator | The table's Telegram group, for a «Позвонить в группу» button. `https://t.me/` and up to 128 of `A–Z a–z 0–9 _ + / -`, else `bad_link`; `null` removes it. |
| `{"t":"chat","text":"…"}`, `{"t":"phrase","id":"…"}`, `{"t":"react","emoji":"…"}`, `{"t":"throw","item":"…","to":"userId"}` | see [Talk](#talk) | |

Error codes: `bad_message`, `unknown_message`, `forbidden`, `not_a_member`, `table_full`, `bad_seat`, `seat_taken`, `already_seated`, `not_seated`, `no_hand`, `no_action_pending`, `not_your_turn`, `bad_action`, `bad_amount`, `amount_too_small`, `amount_too_big`, `cannot_check`, `nothing_to_call`, `cannot_raise`, `in_hand`, `bad_blinds`, `bad_value`, `paused`, `no_vote`, `not_in_hand`, `not_folded`, `no_rabbit`, `straddle_off`, `bad_link`, `kicked`, `bad_text`, `bad_phrase`, `bad_emoji`, `bad_item`, `bad_target`, `rate_limited`.
Tournament tables only: `cash_only`, `registration_closed`, `busted`, `not_enough_players`, `tournament_over`, `not_finished`; `tournament_only` for a `rematch` at a cash table (see [Tournament](#tournament)).

The frames are the same at a tournament table; what some of them mean there is in [Tournament](#tournament).

### `state.table`

```jsonc
{
  "id": "k3m9x2pq7a",
  "mode": "cash",                  // "cash" | "tournament"
  "variant": "holdem",             // "holdem" | "omaha" | "shortdeck", fixed for the table
  "limit": "no-limit",             // "pot-limit" at Omaha, "no-limit" otherwise
  "creatorId": "123",
  "smallBlind": 5, "bigBlind": 10,
  "helper": false,
  "running": true,
  "seats": [                       // 9 entries, null = empty
    { "userId": "123", "name": "Сергей", "photo": "https://t.me/i/userpic/320/….jpg",   // null when Telegram gave none
      "chips": 990, "online": true, "sittingOut": false,
      "inHand": true, "folded": false, "allIn": false, "bet": 10 },
    null
  ],
  "members": [{ "userId": "123", "name": "Сергей", "chips": 990, "seat": 0, "online": true }],
  "hand": {                        // null between hands
    "id": 7, "street": "flop", "button": 0, "sbSeat": 1, "bbSeat": 2,
    "ante": 0,                     // posted by every player dealt in, before the blinds; counted in pot, not in bet
    "bomb": null,                  // bomb pot: what each player put in before the flop; null in a normal hand
    "board": ["Ah", "Tc", "4d"],
    "pot": 60,                     // everything put in this hand, bets on the current street included
    "currentBet": 20,
    "toActSeat": 2,
    "deadline": 1765190000000,     // the turn (or the run-it-twice vote) ends at this time; null while paused
    "timeBank": false,             // true: the player to act is on the time bank, deadline includes it
    "pausedLeft": null,            // while paused: ms that were left on the clock
    "straddleSeat": null,          // seat that posted a straddle this hand
    "runItTwice": null,            // during the vote: { "123": true, "456": null } (null = not answered yet)
    "actions": [{ "seat": 1, "street": "preflop", "action": "sb", "to": 5 }, { "seat": 2, "street": "flop", "action": "bet", "to": 20, "auto": true }]
  },                               // action: fold check call bet raise allin, blinds sb bb straddle post bomb
  "lastHand": {                    // the hand that ended last
    "id": 6, "board": ["…"], "byFold": false,
    "replay": {                    // optional public history of this completed hand
      "players": [{ "seat": 1, "userId": "123", "ante": 0 }, { "seat": 2, "userId": "456", "ante": 0 }],
      "actions": [{ "seat": 1, "street": "preflop", "action": "sb", "to": 5 } /* … */]
    },
    "pots": [{ "amount": 300, "eligible": ["123", "456"], "winners": ["123"] }],   // main pot first, then side pots
    "delta": { "123": 150, "456": -150 },
    "shown": { "123": { "cards": ["Ks", "Kd"], "category": 3 } },  // see Show or muck; category null unless both cards and a full board
    "runs": null,                  // run twice: [{ "board": […], "pots": [{ "amount": 150, "winners": ["123"] }] }, { … }]
    "deciding": ["456"]            // online players still choosing to show or muck, see Between hands
  },
  "nextHandAt": 1765190010000,     // the earliest the next hand is dealt; null when not running
  "waitUntil": 1765190015000,      // past nextHandAt the table waits for `deciding`, but not beyond this; null when nobody is deciding
  "issued": [{ "to": "456", "amount": 1000, "at": 1765180000000 }],  // last 30 chip issues (negative: taken or kicked), visible to all
  "tournament": null,              // cash table; for a tournament see below
  "rules": { "straddle": false, "runItTwice": true },
  "bomb": { "every": null, "blinds": 2, "marked": false, "handsLeft": null },  // see Bomb pot
  "groupLink": null,               // "https://t.me/+…" when the creator set one
  "you": {
    "userId": "123", "isCreator": true, "seat": 0, "chips": 990,
    "hole": ["Ks", "Kd"],          // only your own cards (four at Omaha); null when not dealt in
    "legal": { "canCheck": false, "toCall": 10, "canRaise": true, "minRaiseTo": 40, "maxRaiseTo": 990 },  // only on your turn, null while paused; maxRaiseTo is the pot-limit cap at Omaha
    "canRabbit": false,            // you folded in lastHand and it ended before the river
    "rabbit": null                 // after a `rabbit` request: the cards that would have come; only you get them
  }
}
```

Each seat also has `timeBank` (ms left in the player's time bank), `straddle` (posts a straddle when left of the big blind) and `owesBlind` (will post a big blind on the first hand back).

`category`: 0 high card, 1 pair, 2 two pair, 3 trips, 4 straight, 5 flush, 6 full house, 7 quads, 8 straight flush; `null` until every hole card of the player is shown. The numbers are the same in every variant; at short deck they still order differently (see [Variants](#variants)).

`bomb`: `every` and `blinds` as set with the `bomb` frame, `marked` = the creator marked the next hand, `handsLeft` = hands before the next bomb pot (0: the next hand is one), `null` when none is coming; always `null` at a tournament.

`lastHand.pots[].winners` with a board run twice: everyone who won either half.

`lastHand.replay` is optional. Older clients can ignore it. Older servers and hands saved before this addition may omit it. In that case only the known result is available. Each player entry preserves the original seat, participant ID and ante actually paid. Actions follow `hand.actions` in order, including the final action. Each `to` is the seat's total bet on that street, excluding antes. The optional `auto: true` marks a timeout. The replay contains no cards. Use public board prefixes by street, completed `runs` and only `lastHand.shown` at the result. Private `you.hole` and `you.rabbit` are never replay inputs.

### Server → client

| Frame | When |
|---|---|
| `{"t":"state","table":{…}}` | After every change of the game, built for each user. |
| `{"t":"chat","lines":[{ "id": 12, "userId": "123", "name": "Сергей", "text": "Блеф!", "phrase": "bluff", "at": 1765190000000 }]}` | A new chat line (one), and right after joining the last 50 (oldest first). `phrase` is the quick phrase id or `null` for free text. Ids grow by one; a client can drop lines it already has. |
| `{"t":"reaction","from":"123","emoji":"😂","at":…}` | Shown above the player; not kept. |
| `{"t":"throw","from":"123","to":"456","item":"tomato","at":…}` | Flies from one seat to the other; not kept. |
| `{"t":"kicked"}` | To the kicked user only, then the socket closes (4002). |
| `{"t":"error","code":"…"}` | To the sender only. |

## Rules

- Button moves to the next seated player with chips each hand. Heads-up the button posts the small blind and acts first preflop, last after the flop.
- No limit (pot limit at Omaha, see [Variants](#variants)). Minimum bet = big blind; minimum raise = the last full raise. A short all-in may be smaller; an all-in that is less than a full raise does not reopen the betting for players who already acted, unless such all-ins add up to a full raise. Nobody may raise when every opponent is all-in.
- A short big blind still makes the full big blind the amount to call.
- The part of a bet nobody called goes back to the bettor before pots are formed. Main and side pots by contribution; folded chips stay in. Ties split; an odd chip goes to the first winner left of the button.
- When betting is over (all but one all-in) the rest of the board is dealt at once.
- Turn timer 30 s: auto-check when free, else auto-fold. Two timeouts in a row sit the player out.
- A player who sits down while a hand runs is dealt in from the next hand, with no blind to post. Players pick a free seat themselves.

### Variants

The creator picks the game when making the table (`variant`); it never changes. Every variant deals from its own deck with the same CSPRNG shuffle, the hole cards one at a time around the table.

- `holdem`: Texas Hold'em, 2 hole cards, 52 cards, no limit.
- `omaha`: 4 hole cards, 52 cards. A hand is made of exactly two hole cards and exactly three board cards: one spade in hand with four on the board is no flush, a straight or quads on the board alone count for nothing. Pot limit: the most a player may bet or raise to is the current bet + every chip in the middle (all streets, bets on this street and side pots included) + what the player has to call. First in preflop with 5/10 that is 35; with nothing to call on a later street it is the pot. A stack under the cap may go all in. Minimum raise and the short all-in rule are as in no limit.
- `shortdeck`: 36 cards (six to ace), 2 hole cards, no limit. Triton ranking: trips beat a straight, a flush beats a full house, A-6-7-8-9 is the lowest straight (and straight flush). Blinds work as at Hold'em, as the table sets them; there is no ante-only or button-blind structure.

Showdown, side pots, run it twice, show or muck and rabbit hunt all follow the variant's rules.

### Bomb pot

Cash tables only. The creator marks the next hand (`{"t":"bomb","next":true}`) or sets a bomb pot every N hands (`every`); the count is of hands dealt and starts again after every bomb pot and whenever `every` is changed. In a bomb pot every player dealt in puts `blinds` × big blind (default 2) into the pot before the cards (`"action": "bomb"`, dead money: in `pot`, not in `bet`); no blinds, straddle or missed blind are posted, and a missed blind owed is forgiven. There is no preflop betting: the flop is dealt at once and the first live player left of the button acts, with nothing to call. A stack smaller than the amount puts in what it has and is all in; side pots as usual. If nobody can bet after that (everyone but one all in), the rest of the board runs out at once, with the run-it-twice vote when the rule is on. Pot limit at Omaha: the first bet may be the whole pot.

### Time bank and disconnects

Every player has a time bank: 60 s at the start, +5 s for every hand dealt in, never above 60 s. When the 30 s run out and the player has a socket open, the bank starts at once (`hand.timeBank` true, `hand.deadline` moved by the whole bank); acting charges the time used, an empty bank ends in the usual auto-check / auto-fold. A player with no open socket gets no time bank: at 30 s the turn is checked if free, else folded, and the seat is kept. Two timeouts in a row sit the player out.

### Sitting out and the missed blind

A player who sits out (or is sat out by two timeouts) keeps the seat and is skipped. Rule for blinds: a seated player with chips who sits out while a hand is dealt owes one big blind (`owesBlind`). In the first hand back it is posted before the cards as a live bet (`"action": "post"`), like a second big blind: it counts towards the call and the player still gets the option to check or raise. A player who is in the small or big blind in that hand posts nothing extra. Leaving the seat clears the debt. Not at tournament tables, where a sat-out player is dealt in anyway.

### Straddle

Table rule `straddle`, off by default. When it is on, a player who sent `{"t":"straddle","on":true}` and is the first seat left of the big blind posts 2 × big blind before the cards, if the stack covers it and at least three players are dealt in. The straddle is the bet to call, the minimum raise is to 4 × big blind, the action starts left of the straddler and the straddler acts last preflop (with the option to raise if everyone calls).

### Run it twice

Table rule `runItTwice`, on by default at cash tables, off at tournaments. When the betting is over before the river because every live player but at most one is all-in, nothing more is dealt and every live player is asked (`hand.runItTwice`). The vote ends after 10 s or at the first `false`: then the board is dealt once. When everyone agrees, the rest of the board is dealt twice: the first run takes the next cards of the deck, the second run the cards after those, the cards already out stay on both boards. Every pot, side pots too, is cut in two halves (an odd chip to the first run) and each half goes to the best hand among that pot's players on its own board, with the usual ties and odd chip rule. Leaving or being kicked during the vote counts as `false`.

### Show or muck

- With an all-in at showdown every live hand is turned up.
- Otherwise the last player who bet or raised on the river shows first; with no river bet, the first live player left of the button. Then, going left, a player shows only a hand that beats or ties the best one shown so far; the others are mucked and never sent.
- A hand won without a showdown is mucked by default.
- After the hand anyone who was dealt in may still show one card or both with `show` (a winner without showdown, a mucked loser, a player who folded), until the next hand ends. How long the table waits for that choice: [Between hands](#between-hands).

### Between hands

The next hand is dealt 10 s after a hand ends (`nextHandAt`). A player who reached the end with cards nobody saw (the winner of an uncontested pot, a loser who mucked at showdown) has a choice to make: `show` (one card or all) or `muck`. If such a player is online and has not chosen by `nextHandAt`, the table waits for the choice, at most 15 s after the hand ended (`waitUntil`); the hand is dealt as soon as the last of them chooses. A choice made earlier never brings the hand forward: 10 s is the least. Players who folded, and players with every card face up (an all-in showdown), are not waited for; nor is a player with no open socket. `lastHand.deciding` lists who the table is still waiting for, among those online. A tournament pauses the same way; its level clock runs on as usual. Resuming after a pause deals at once.

### Rabbit hunt

When a hand ends before the river, a player who folded in it may send `rabbit` and gets the board cards that would have come (`you.rabbit`), from the same deck the hand was dealt from. Nobody else, spectators included, ever gets them.

### «Твой ход» in Telegram

When it is an admitted player's turn and that player has no open socket, or every socket reported `visible: false`, the server sends a Telegram message from the bot: «Твой ход за столом 5/10» with a button «Открыть стол» → `https://t.me/<BOT_NAME>?startapp=<tableId>`. At most one message per player every 3 minutes, never while the table is paused. A user who never pressed Start in the bot (Telegram answers 403) is skipped quietly. Needs `BOT_TOKEN` (secret) and `BOT_NAME` (`wrangler.toml` var); without them nothing is sent.

## Talk

Everything is relayed to every socket at the table, spectators included.

| Frame | Who | Rule |
|---|---|---|
| `{"t":"chat","text":"…"}` | member | Control characters and runs of spaces become one space, then trimmed; 1 … 200 characters, else `bad_text`. |
| `{"t":"phrase","id":"bluff"}` | member | Quick phrase, sent as a chat line. Ids: `bluff` «Блеф!», `lucky` «Ну ты и везунчик», `nice` «Красиво сыграно», `hurry` «Давай быстрее», `think` «Дай подумать», `wow` «Вот это раздача!», `oops` «Упс…», `gg` «Хорошая игра», `thanks` «Спасибо», `sorry` «Извини». Else `bad_phrase`. |
| `{"t":"react","emoji":"😂"}` | seated | One of 👍 👏 😂 😎 😮 🤔 😢 😡 🔥 💪 🙏 🤡, else `bad_emoji`. |
| `{"t":"throw","item":"tomato","to":"456"}` | seated | Items: `tomato`, `egg`, `flower`, `beer`, `coffee`, `heart`, `cake`, `fish`, `slipper`, `confetti` and free gifts `duck`, `crown`, `crystal` (else `bad_item`), at another seated player (else `bad_target`). |

Gifts use the same ephemeral `throw` broadcast to all clients including the recipient. They do not change stacks or balances. Older servers reject unknown items with `bad_item`.

Rate limit: 5 of these frames per user in any 10 s, all kinds together; more gets `rate_limited`. The table keeps the last 50 chat lines (text and phrases); reactions and throws are not kept.
- Every deal is fair: CSPRNG (`crypto.getRandomValues`) Fisher–Yates shuffle, nothing else touches the deck. Hole cards and the board are fixed at the deal.

## Tournament

A table is created either as a cash table or as a tournament; the mode never changes. Everything above holds at a tournament table, with the differences below.

### Creating

`POST /tables` body:

```jsonc
// preset
{ "tournament": { "preset": "normal", "startingStack": 1500, "lateRegLevels": 0 } }
// custom
{ "tournament": {
    "startingStack": 3000,
    "levels": [{ "small": 10, "big": 20 }, { "small": 20, "big": 40 }, { "small": 50, "big": 100, "ante": 10 }],
    "levelMinutes": 8,             // or "levelHands": 12, never both
    "lateRegLevels": 1
} }
```

| Field | Rule |
|---|---|
| `startingStack` | 1 … 10 000 000, default 1 500. Everyone gets exactly this, at the start or on late registration. |
| `preset` | `"fast"` (5 min levels), `"normal"` (10 min), `"long"` (15 min). Not together with `levels`. The schedule is made for 1 500 chips (10/20, 15/30, 25/50, 50/100, 75/150, 100/200 ante 25, … up to 10 000/20 000 ante 2 500) and scaled to `startingStack` with round numbers. `levelMinutes` or `levelHands` may replace the preset's duration. |
| `levels` | 1 … 40 levels `{ small, big, ante? }`: whole numbers, 1 ≤ small ≤ big ≤ 1 000 000, 0 ≤ ante ≤ big (default 0). Needs `levelMinutes` or `levelHands`. |
| `levelMinutes` | 1 … 120. The level goes up on the server clock while the tournament runs (not while paused). |
| `levelHands` | 1 … 200. The level goes up after this many hands dealt at the table. |
| `lateRegLevels` | 0 … number of levels, default 0 = no late registration. Otherwise players may still register while the level index is below this number. |

A new level applies from the next hand; a hand in progress keeps its blinds and ante. After the last level the blinds stay.

### Frames at a tournament table

| Frame | Meaning |
|---|---|
| `sit` | Registers. Before the start: takes the seat, no chips yet. After the start: only while late registration is open (`registration_closed` otherwise), the seat comes with `startingStack` chips and is dealt in from the next hand. A player who busted cannot come back (`busted`). |
| `leave` | Before the start: unregisters. After the start: the player stays seated and is sat out until busted (a live hand is folded at once); the chips stay in play. |
| `sitOut` / `sitIn` | After the start a sat-out player is still dealt in: posts blinds and antes, and every turn is played at once (check if free, else fold). Two turn timeouts in a row sit a player out, so a disconnected player is blinded away. `sitIn` returns to normal play. |
| `start` | Creator. First time: starts the tournament with every seated player (`not_enough_players` if fewer than 2), gives each `startingStack`, starts level 1 and deals at once. After a `pause`: resumes, the level clock runs again. |
| `pause` | Creator. As at a cash table, and the level clock stops. |
| `issue`, `blinds`, `bomb` | `cash_only`. Nobody gets chips other than the starting stack; there are no rebuys. |
| `take` | `cash_only`. |
| `kick` | Removes a spectator, or a registered player before the start. A seated player after the start: `cash_only`. |
| `{"t":"rematch","table":"<id>"}` | Owner only, after the end. Points everyone at the next tournament: the client creates the table with `POST /tables` first, then sends its id here. The first one sent stays, later ones are ignored. `not_finished` before the end, `forbidden` for any other user, `bad_value` for a malformed id or this table's own; `tournament_only` at a cash table. |
| anything else after the end | `tournament_over`. The table only shows the results. |

### Eliminations and the end

A player left with no chips after a hand is out: the seat is freed and the player gets a place. Places go from the bottom: with `n` players still in after the hand, the players busted in it take places `n + 1`, `n + 2`, …; the one who started the hand with more chips finishes higher, players who started it with equal chips share the place (two players sharing 2nd: the next place is 4th). When one player has all the chips the tournament is over: that player is 1st, nothing more is dealt, `running` is `false`.

Heads-up the button posts the small blind and acts first preflop, last after the flop (as at a cash table). The button moves to the next player still in; there is no dead button.

### `state.table` at a tournament table

`mode` is `"tournament"`, `smallBlind` / `bigBlind` are the current level's (for the next hand), `issued` stays empty, `hand.ante` is the hand's ante, and:

```jsonc
"tournament": {
  "status": "running",             // "registering" | "running" | "paused" | "finished"
  "startingStack": 1500,
  "levels": [{ "small": 10, "big": 20, "ante": 0 }, { "small": 15, "big": 30, "ante": 0 }],
  "levelMinutes": 10,              // null when levels go by hands
  "levelHands": null,              // null when levels go by time
  "lateRegLevels": 0,
  "registrationOpen": false,       // a `sit` would register now
  "level": 0,                      // index in levels of the blinds for the next hand
  "levelEndsAt": 1765190600000,    // time levels, running: when the next level starts; null otherwise and on the last level
  "levelLeftMs": null,             // time levels, paused: what is left of the level
  "levelHandsLeft": null,          // hand levels: hands left in this level; null otherwise and on the last level
  "entrants": 6,                   // players who got a starting stack
  "playersLeft": 3,
  "startedAt": 1765190000000, "finishedAt": null,
  "standings": [                   // by place; grows as players bust, the winner is added first at the end
    { "place": 4, "userId": "789", "name": "Петя", "photo": null, "hands": 23, "bustedAt": 1765190900000, "handId": 23 },
    { "place": 4, "userId": "456", "name": "Вася", "photo": "https://t.me/i/userpic/…", "hands": 23, "bustedAt": 1765190900000, "handId": 23 },
    { "place": 6, "userId": "321", "name": "Коля", "photo": null, "hands": 9, "bustedAt": 1765190400000, "handId": 9 }
  ],
  "next": null                     // after a `rematch`: { "table": "<id>", "by": "<userId>" }
}
```

In `standings`: `photo` as in seats, `hands` = hands the player was dealt, `bustedAt` / `handId` = when and in which hand the player went out (`null` for the winner).

## Memory

Every finished hand goes from the table to one ledger (a second Durable Object, `Ledger`, SQLite storage) in the background: a ledger that is slow or down never delays or breaks a hand, and that hand is simply not counted. A `show` after the hand reaches the ledger too. The ledger keeps only the cards that were shown; a hole card that was never shown is used for the achievements below at the moment the hand arrives and is not stored.

Every request needs `Authorization: tma <initData>` (`401 unauthorized` without it). Card codes as everywhere else, chips are whole numbers.

| Request | Answer |
|---|---|
| `GET /memory/tables` | `{ tables: [MyTable], canCreate: boolean }`: tables the caller created or was dealt a hand at, last activity first, at most 50 plus every standing table. |
| `POST /memory/tables/:id/standing`, body `{ "title": "Пятница" }` or `{ "title": null }` | Creator only. Marks the table as standing under that name (1 … 32 characters after trimming, else `400 bad_title`), or unmarks it. `{ ok: true }`. |
| `POST /memory/tables/:id/reopen` | Creator of a standing table only. A new table with the same variant, blinds, rules, helper, group link and tournament settings; everyone who was dealt a hand at the old one is already a member (no seat, no chips). The standing name moves to the new table. `201 { id, name }`. |
| `GET /memory/rating?month=2026-12` | `{ month, allTime: [Row], monthly: [Row] }`, `Row = { id, name, photo, net, hands }`, best first. Only the caller and players who were dealt a hand at a table where the caller was dealt one too. `net` = chips won minus chips lost at cash tables (tournament chips do not count), all time and in the calendar month in Moscow time; `month` defaults to the current one. |
| `GET /memory/achievements?user=123` | `{ userId, achievements: [Earned], catalogue: [{ code, title, description }] }`; `user` defaults to the caller. `Earned = { code, title, description, at, tableId, handId }`, oldest first. |
| `GET /memory/stats?users=123,456` | `{ players: [Stats] }` in the order asked, 1 … 40 ids. Meant for everyone at a table: send the ids of the seats. |
| `GET /memory/tables/:id/hands/:handId/share` | `{ text, url }`: the hand in Russian for a Telegram chat (`Telegram.WebApp.switchInlineQuery(text)`), and `url` = `https://t.me/share/url?…` with the table's link, `null` without `BOT_NAME`. |

Errors: `{ "error": "unauthorized" | "not_found" | "forbidden" | "not_standing" | "bad_title" | "bad_month" | "bad_user" | "bad_users" | "bad_message" | "method_not_allowed" }` (`not_found` 404, `forbidden` 403, `not_standing` 409, the rest 400 / 401 / 405).

```jsonc
// MyTable
{ "id": "k3m9x2pq7a", "name": "Пятница",       // the standing name, else "<creator>, <small>/<big>"
  "standing": true, "variant": "holdem", "mode": "cash", "smallBlind": 5, "bigBlind": 10,
  "creatorId": "123", "players": [{ "id": "123", "name": "Сергей", "photo": null }],
  "hands": 57, "lastActivity": 1765190000000 }

// Stats: percentages with one decimal, null when there is nothing to divide by
{ "userId": "123", "hands": 120,
  "vpip": 31.7,        // put chips in voluntarily before the flop, of hands dealt
  "pfr": 18.3,         // bet or raised before the flop, of hands dealt
  "af": 1.75,          // (bets + raises) / calls after the flop
  "wtsd": 27.5,        // went to showdown, of hands where the player saw the flop
  "wsd": 54.5,         // won chips at showdown, of showdowns
  "biggestPot": 2400 } // most chips taken in one hand at a cash table
```

Blinds, straddles and missed-blind posts are not voluntary. An all-in that raises counts as a raise, one that only calls as a call.

Share text, every hole card in it was shown:

```
Раздача №12 · Пятница · холдем 5/10
Борд: Т♠ К♦ 7♣ 2♥ 9♠
Сергей: Т♥ Т♦, тройка тузов, +240
Петя: К♣ К♠, тройка королей, −230
Лёша: пас, −10
Банк 480 — Сергей
```

### Achievements

Each is stored once per player, with the first hand that earned it.

| Code | Title | Earned |
|---|---|---|
| `royal_flush` | Королевская рука | Shows a royal flush. |
| `straight_flush` | Стрит-флеш | Shows a straight flush. |
| `quads` | Каре | Shows four of a kind. |
| `full_house` | Фулл-хаус | Shows a full house. |
| `streak_3`, `streak_5`, `streak_10` | Хет-трик, Пятёрка, Без промаха | 3, 5, 10 hands won in a row at one table (won = more chips after the hand than before; hands the player was not dealt do not break the run). |
| `bluff` | Покерфейс | Wins a pot of at least 10 big blinds without a showdown after betting or raising on the river with less than a pair. Judged on the cards the server dealt, which stay unshown. |
| `aces_lost` | Тузы биты | Shows pocket aces at a showdown and wins nothing. |
| `seven_deuce` | Семь-два | Shows 7-2 offsuit and wins chips in the hand, at showdown or after it. |
| `bad_beat` | Бэд-бит | Wins nothing after an all-in where the player's equity, when the betting closed with cards still to come, was 90% or more. |

A made hand counts on a full board, on either board of a run twice. The hands and the funny ones need every hole card shown, at showdown or later with `show`, so an award never tells what a mucked hand was.

### Локальный прототип Тёрн

После проверки допуска сервер принимает `{t:"portrait",index}` с целым индексом от 0 до 29.
Меняется только портрет отправителя за этим столом. Индекс передаётся в поле
`portrait` занятого места, без изменения старых записей.

Голос отправляется вручную кадром `{t:"voice",format,data}`. Формат
`audio/pcm;rate=16000;channels=1;format=u8`, data — base64 сырых отсчётов
длиной от 3200 до 128000 байт (0,2–8 секунд). Только этот тип допускает
расширенный кадр до 170796 символов. Отправитель должен занимать место.
Сервер проверяет текущий допуск, формат, размер и общий лимит чата,
сам подставляет `from` и передаёт сообщение подключённым участникам,
включая зрителей с допуском. Голос не попадает в историю или состояние стола.
Клиент держит до пяти последних записей в памяти до разрыва связи или выхода.
