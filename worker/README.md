# annotated page reader

A small Cloudflare Worker that fetches a web page and returns its readable text, so annotated can study articles and docs pages. Browsers can't do this themselves (sites block cross-origin reads).

`GET /fetch?url=<page>` returns `{ url, title, site, author, date, text, truncated }`. `GET /health` returns `{ ok: true }`.

It strips navigation, footers, scripts and sidebars, prefers the `<article>` or `<main>` content, keeps code blocks with their indentation, and reads the title, author and published date from the page's metadata. The date is what lets the web check look for what has changed since.

## Deploy (no tools needed)
1. In the Cloudflare dashboard, go to **Workers & Pages → Create → Create Worker**. Name it `annotated-reader` and press **Deploy**.
2. Press **Edit code**, replace everything with the contents of `worker/index.js`, and press **Deploy**.
3. Copy the Worker's address (it looks like `https://annotated-reader.<your-name>.workers.dev`).
4. In annotated, open **Settings**, paste it into **Page reader address**, and press **Save**. A **Web link** option now appears in **Add a source**.

## Deploy with Wrangler instead
```
cd worker
npx wrangler login
npx wrangler deploy
```

## Optional settings
- **`ALLOWED_ORIGINS`** (variable, default `https://m4roon3d.github.io`): the sites allowed to call the reader, comma separated. `localhost` is always allowed so you can test. Change it if the app lives somewhere else.
- **`ACCESS_TOKEN`** (secret): if set, requests must send it, and annotated sends the value you put in **Settings → Page reader access token**. Set it with `npx wrangler secret put ACCESS_TOKEN`, or in the dashboard under **Settings → Variables and Secrets** (type Secret). Because the token is stored in your browser, it keeps strangers from using your Worker as a free page fetcher but isn't strong secrecy.

## Limits
- Public pages only: no logins, no paywalls, and pages built entirely with JavaScript come back empty (the app tells you to paste the text instead).
- Pages over 3 MB are cut off, text over 400,000 characters is cut off, and a site has 12 seconds to answer.
- PDF links aren't read. Download the file and use **Upload a file**.
- Only http and https on the standard ports. Private and local addresses, IP addresses and links with a login in them are refused, and every redirect is checked again.
- The free Cloudflare plan allows 100,000 requests a day, far more than one person needs.

## Testing locally
`npx wrangler dev --var ALLOW_PRIVATE:1` runs it on `http://localhost:8787`. `ALLOW_PRIVATE` switches off the private-address checks so you can point it at a local test page. Never set it on a deployed Worker.

## Same library on every device, and the daily curator (optional)
The same Worker can keep your library in a Cloudflare D1 database so your phone and laptop share it. The tables are created the first time it is used.

1. **Create the database.** Dashboard: **Storage & Databases → D1 → Create database**, name it `annotated`. Then in your Worker: **Settings → Bindings → Add → D1 database**, variable name `DB`, choose `annotated`. (Wrangler: `npx wrangler d1 create annotated`, then paste the id into `wrangler.toml`.)
2. **Redeploy** the Worker with the current `worker/index.js`.
3. In annotated, **Settings → Same library on every device → Make a new key → Save → Sync now.** On each other device, paste the **same key** and the same Worker address, then press Sync now.

What syncs: sources and their analyses, notes, ticked steps, stars, flashcard progress, chats, the saved list, and the model and review settings. What does not: your Gemini key and reader token (set them on each device), kept audio (the transcript still syncs), and device preferences like layout. The newest edit to each record wins. The first time a device joins, items are merged; for the few single records (saved list, settings) the copy already on the server wins.

The sync key is the secret. Only a hash of it is stored on the server. Anyone with the key and your Worker address can read or change your library, so do not share it. **Delete the copy on the server** in Settings wipes it (your devices keep theirs).

### Daily curator
Once a day the Worker looks for a few new sources on up to three topics you list in Settings, checks that the links are real, skips what you already have, and leaves them under **Suggestions** in the app. It never analyzes anything.
1. Add your Gemini key as a Worker secret: dashboard **Settings → Variables and Secrets → Add → Secret**, name `GEMINI_API_KEY` (or `npx wrangler secret put GEMINI_API_KEY`). This is the one place the key leaves your browser; the free Gemini tier is plenty for three searches a day.
2. Add a cron trigger: **Settings → Trigger Events → Cron → `0 3 * * *`** (or uncomment `[triggers]` in `wrangler.toml`).
3. In annotated: **Settings**, tick **Look for new sources for me once a day**, list your topics, Save. **Look now** runs it immediately.
