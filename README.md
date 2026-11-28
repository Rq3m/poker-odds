# poker-odds

Texas Hold'em odds for a home game: equity against 1–8 random hands, outs, pot odds, a one-line hint.
The engine in `src/engine` has no runtime dependencies and no Node APIs, so it runs as-is in the browser.

## Run

```bash
npm install
npm test
npm run typecheck
npm run calc -- "Тт3ч флоп Дп Вб 2т ещё 2 банк 100 ставка 25"
npm run bench
npm run dev      # Mini App on http://localhost:5173
npm run build    # static site in dist/
```

The Mini App (`app/`) runs the engine in a Web Worker, so it needs no backend. Pushes to `main` deploy it to GitHub Pages.
The bot token lives only in a local `.env` (see `.env.example`); it is used once to point the bot's menu button at the Pages URL.

Input notation: ranks `Т К Д В 10 9 … 2` (or `A K Q J T`), suits `ч б т п` (or `h d c s`, `♥ ♦ ♣ ♠`), suit right after the rank.
Russian `Т` is an ace, Latin `T` is a ten; write tens as `10` to be safe.
