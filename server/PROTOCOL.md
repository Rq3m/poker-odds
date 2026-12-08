# Game server protocol

Cloudflare Worker + one Durable Object per table. Virtual chips only.
All bodies and WebSocket frames are JSON. Times are Unix milliseconds of the server clock. Cards are two-letter codes: rank `23456789TJQKA`, suit `cdhs` (`Ah`, `Tc`).

## Auth

Every request is made as a Telegram user. The client sends the Mini App's raw `Telegram.WebApp.initData` string; the server checks its HMAC-SHA256 against `BOT_TOKEN` (Telegram's Web App rules) and that `auth_date` is no older than 24 hours.
User id = `user.id` as a string; the name is `first_name last_name`, else `username`, cut to 32 characters. The photo is `user.photo_url` when it is a plain `https://` link of up to 500 characters, else none; a dev login has none.

Local runs only: with `DEV_AUTH=1` in the env, `dev:<id>:<name>` is accepted in place of `initData` (`dev:2:Петя`). Any other value of `DEV_AUTH`, or none, turns this off.

## HTTP

| Request | Answer |
|---|---|
| `POST /tables`, header `Authorization: tma <initData>`, body `{ "smallBlind": 5, "bigBlind": 10 }` (defaults 1 / 2; whole numbers, 1 ≤ small ≤ big ≤ 1 000 000) | `201 { "id": "k3m9x2pq7a" }`. The caller is the table's creator. The id is the invite link's `startapp` value. |
| `POST /tables` with `{ "tournament": { … } }` | A tournament table, see [Tournament](#tournament). `smallBlind` / `bigBlind` are ignored; the first level sets them. Bad settings: `400 { "error": "bad_tournament" }`. |
| `GET /tables/:id` | `200 { id, mode, smallBlind, bigBlind, seated, maxSeats, tournament }`, or `404`. No auth: enough for a lobby card before joining. `mode` is `"cash"` or `"tournament"`; `tournament` is `null` for cash, else `{ status: "registering" \| "running" \| "finished", startingStack, entrants }` (`entrants` = seated players while registering). |
| `GET /tables/:id/ws` with `Upgrade: websocket` | the table's socket, see below. `404` for an unknown table. |

Errors: `{ "error": "unauthorized" | "bad_blinds" | "bad_tournament" | "bad_message" | "not_found" | "method_not_allowed" }`. CORS is open (`*`); auth is in the header, not in cookies.

## WebSocket

The first frame must be `{"t":"hello","initData":"…"}`. The answer is `{"t":"welcome","userId":"…","name":"…"}` followed by a `state`. A bad `initData` gets `{"t":"error","code":"unauthorized"}` and the socket is closed with code 4001.
Joining makes the user a member of the table (up to 40 members, 9 seats). A member with no seat watches and can be given chips.

After every change the server sends each connected user `{"t":"state","table":{…}}`, built for that user. Errors go only to the sender: `{"t":"error","code":"…"}`.
`{"t":"ping"}` → `{"t":"pong"}`, answered without waking the table.

### Client → server

| Frame | Who | Notes |
|---|---|---|
| `{"t":"sit","seat":0..8}` | anyone | `seat_taken`, `already_seated`, `bad_seat` |
| `{"t":"leave"}` | seated | Folds a live hand at once; the seat is freed when the hand ends. Chips stay with the player at this table. |
| `{"t":"sitOut"}` / `{"t":"sitIn"}` | seated | Sitting out = not dealt from the next hand. |
| `{"t":"act","action":"fold"\|"check"\|"call"\|"bet"\|"raise"\|"allin","amount":n}` | player to act | `amount` (for `bet`/`raise`) is the total the player's bet on this street becomes ("raise to"). `bet` and `raise` are the same thing. |
| `{"t":"start"}` / `{"t":"pause"}` | creator | Start deals at once when two seated players have chips, then a new hand 6 s after each one ends. Pause lets the current hand finish. |
| `{"t":"issue","userId":"…","amount":n}` | creator | Adds chips (1 … 10⁹) to a member. Not to a player dealt into the hand in progress (`in_hand`). The only way chips appear. |
| `{"t":"blinds","small":n,"big":n}` | creator | From the next hand. |
| `{"t":"helper","on":true\|false}` | creator | Equity helper flag for everyone. |

Error codes: `bad_message`, `unknown_message`, `forbidden`, `not_a_member`, `table_full`, `bad_seat`, `seat_taken`, `already_seated`, `not_seated`, `no_hand`, `no_action_pending`, `not_your_turn`, `bad_action`, `bad_amount`, `amount_too_small`, `amount_too_big`, `cannot_check`, `nothing_to_call`, `cannot_raise`, `in_hand`, `bad_blinds`, `bad_value`.
Tournament tables only: `cash_only`, `registration_closed`, `busted`, `not_enough_players`, `tournament_over` (see [Tournament](#tournament)).

The frames are the same at a tournament table; what some of them mean there is in [Tournament](#tournament).

### `state.table`

```jsonc
{
  "id": "k3m9x2pq7a",
  "mode": "cash",                  // "cash" | "tournament"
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
    "board": ["Ah", "Tc", "4d"],
    "pot": 60,                     // everything put in this hand, bets on the current street included
    "currentBet": 20,
    "toActSeat": 2,
    "deadline": 1765190000000,     // the turn auto-checks (if free) or auto-folds at this time
    "actions": [{ "seat": 1, "street": "preflop", "action": "sb", "to": 5 }, { "seat": 2, "street": "flop", "action": "bet", "to": 20, "auto": true }]
  },
  "lastHand": {                    // the hand that ended last
    "id": 6, "board": ["…"], "byFold": false,
    "pots": [{ "amount": 300, "eligible": ["123", "456"], "winners": ["123"] }],   // main pot first, then side pots
    "delta": { "123": 150, "456": -150 },
    "shown": { "123": { "cards": ["Ks", "Kd"], "category": 3 } }   // live hands at showdown; empty when won by folds
  },
  "nextHandAt": 1765190006000,
  "issued": [{ "to": "456", "amount": 1000, "at": 1765180000000 }],  // last 30 chip issues, visible to all
  "tournament": null,              // cash table; for a tournament see below
  "you": {
    "userId": "123", "isCreator": true, "seat": 0, "chips": 990,
    "hole": ["Ks", "Kd"],          // only your own cards; null when not dealt in
    "legal": { "canCheck": false, "toCall": 10, "canRaise": true, "minRaiseTo": 40, "maxRaiseTo": 990 }  // only on your turn
  }
}
```

`category`: 0 high card, 1 pair, 2 two pair, 3 trips, 4 straight, 5 flush, 6 full house, 7 quads, 8 straight flush.

## Rules

- Button moves to the next seated player with chips each hand. Heads-up the button posts the small blind and acts first preflop, last after the flop.
- No limit. Minimum bet = big blind; minimum raise = the last full raise. A short all-in may be smaller; an all-in that is less than a full raise does not reopen the betting for players who already acted, unless such all-ins add up to a full raise. Nobody may raise when every opponent is all-in.
- A short big blind still makes the full big blind the amount to call.
- The part of a bet nobody called goes back to the bettor before pots are formed. Main and side pots by contribution; folded chips stay in. Ties split; an odd chip goes to the first winner left of the button.
- When betting is over (all but one all-in) the rest of the board is dealt at once.
- Turn timer 30 s: auto-check when free, else auto-fold. Two timeouts in a row sit the player out.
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
| `issue`, `blinds` | `cash_only`. Nobody gets chips other than the starting stack; there are no rebuys. |
| anything after the end | `tournament_over`. The table only shows the results. |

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
    { "place": 4, "userId": "789", "name": "Петя", "hands": 23, "bustedAt": 1765190900000, "handId": 23 },
    { "place": 4, "userId": "456", "name": "Вася", "hands": 23, "bustedAt": 1765190900000, "handId": 23 },
    { "place": 6, "userId": "321", "name": "Коля", "hands": 9, "bustedAt": 1765190400000, "handId": 9 }
  ]
}
```

In `standings`: `hands` = hands the player was dealt, `bustedAt` / `handId` = when and in which hand the player went out (`null` for the winner).
