# Game server protocol

Cloudflare Worker + one Durable Object per table. Virtual chips only.
All bodies and WebSocket frames are JSON. Times are Unix milliseconds of the server clock. Cards are two-letter codes: rank `23456789TJQKA`, suit `cdhs` (`Ah`, `Tc`).

## Auth

Every request is made as a Telegram user. The client sends the Mini App's raw `Telegram.WebApp.initData` string; the server checks its HMAC-SHA256 against `BOT_TOKEN` (Telegram's Web App rules) and that `auth_date` is no older than 24 hours.
User id = `user.id` as a string; the name is `first_name last_name`, else `username`, cut to 32 characters.

Local runs only: with `DEV_AUTH=1` in the env, `dev:<id>:<name>` is accepted in place of `initData` (`dev:2:Петя`). Any other value of `DEV_AUTH`, or none, turns this off.

## HTTP

| Request | Answer |
|---|---|
| `POST /tables`, header `Authorization: tma <initData>`, body `{ "smallBlind": 5, "bigBlind": 10 }` (defaults 1 / 2; whole numbers, 1 ≤ small ≤ big ≤ 1 000 000) | `201 { "id": "k3m9x2pq7a" }`. The caller is the table's creator. The id is the invite link's `startapp` value. |
| `GET /tables/:id` | `200 { id, smallBlind, bigBlind, seated, maxSeats, ownerChanceEnabled }`, or `404`. No auth: enough for a lobby card and the banner before joining. |
| `GET /tables/:id/ws` with `Upgrade: websocket` | the table's socket, see below. `404` for an unknown table. |

Errors: `{ "error": "unauthorized" | "bad_blinds" | "bad_message" | "not_found" | "method_not_allowed" }`. CORS is open (`*`); auth is in the header, not in cookies.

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
| `{"t":"chance","value":null\|0..100}` | owner (`OWNER_TG_ID`) | `null` = fair deal. Read when the next hand is dealt; stays until changed. |

Error codes: `bad_message`, `unknown_message`, `forbidden`, `not_a_member`, `table_full`, `bad_seat`, `seat_taken`, `already_seated`, `not_seated`, `no_hand`, `no_action_pending`, `not_your_turn`, `bad_action`, `bad_amount`, `amount_too_small`, `amount_too_big`, `cannot_check`, `nothing_to_call`, `cannot_raise`, `in_hand`, `bad_blinds`, `bad_value`.

### `state.table`

```jsonc
{
  "id": "k3m9x2pq7a",
  "creatorId": "123",
  "smallBlind": 5, "bigBlind": 10,
  "helper": false,
  "running": true,
  "ownerChanceEnabled": true,      // OWNER_TG_ID is configured: show «На этом столе Сергей может задавать свой шанс»
  "ownerChance": 40,               // only in the owner's own state; absent for everyone else
  "seats": [                       // 9 entries, null = empty
    { "userId": "123", "name": "Сергей", "chips": 990, "online": true, "sittingOut": false,
      "inHand": true, "folded": false, "allIn": false, "bet": 10 },
    null
  ],
  "members": [{ "userId": "123", "name": "Сергей", "chips": 990, "seat": 0, "online": true }],
  "hand": {                        // null between hands
    "id": 7, "street": "flop", "button": 0, "sbSeat": 1, "bbSeat": 2,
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
  "you": {
    "userId": "123", "isCreator": true, "isOwner": true, "seat": 0, "chips": 990,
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
- Deck: CSPRNG (`crypto.getRandomValues`) Fisher–Yates shuffle. Hole cards and the board are fixed at the deal.
- Owner chance: when the owner is dealt in and `ownerChance` = p, the server draws a hidden coin with probability p and reshuffles (up to 5 000 times) until the owner's final 7-card hand wins outright against every other dealt-in hand (coin heads) or does not (coin tails); if no shuffle fits, it deals a plain shuffle. `null` or the owner not dealt in: a plain shuffle. The value is stored with the table, sent only to the owner's own connections and never logged.
