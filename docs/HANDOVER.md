# annotated — Hand-over (v2)

Formerly TubeDistill. The name is always written in lowercase, including at the start of a sentence (rephrase the sentence if that reads badly).

## What it is
Turns a YouTube tutorial into a study guide organised around three jobs:
- **Understand:** core thesis, before → after shifts, key insights, frameworks, verified quotes.
- **Act:** playbook checklist, code and commands, every link (tagged by where it came from), what's changed since recording (with sources), read next, learning path.
- **Retain:** flashcards on a spaced-repetition schedule (SM-2), with one daily review queue across the whole library, plus a quiz.
Also: Ask (chat grounded in the transcript), searchable transcript, timestamped notes, library search, multi-video compare, exports (Markdown, Obsidian, Anki CSV, JSON, print).

Removed in v2: knowledge graph, clips and highlight reel, audio brief, lens callout, and the reader personas (replaced by automatic content-type detection).
Combine: select videos in the library, then **Combine** writes one Markdown cheat sheet (Gemini, or a local merge without a key).

## Files
- `index.html`: the whole app. Plain HTML, CSS and JS (no Tailwind). Uses Lucide (pinned), plus Google Fonts (Literata, Schibsted Grotesk, JetBrains Mono).
- `landing.html`: marketing page. Set `APP_URL` and `WAITLIST_ENDPOINT` at the bottom.
- `extension/`: MV3 extension. Set `APP_BASE` in `content.js` and `popup.js`.

## Layout and shortcuts
- **Home** is the landing screen (`state.view === 'home'`, `renderHome()`): greeting with the cards ready today, a Today card (Start review, Hands-free), Continue (last opened item, `td_last`), an Ask box that opens the library agent, "New for you" (up to 3 curator suggestions with Add and Dismiss, or Find sources and Daily suggestions when the curator is off), collections as tiles, and shortcuts (Reading list, Saved to analyze, Export). In Home the library panel and player are hidden (`body.home-mode`).
- **Main navigation:** Home, Library, Ask and Discover. On desktop a switcher in the top bar; on phones a bottom tab bar (`#tabbar`, with a dot on Discover when there are suggestions). Library opens the last item with the library panel (a drawer on phones); Ask and Discover open the library and Find sources agents. All four go through `data-action="go"` and `data-go`.
- **Left:** the library (thumbnails, search, delete with Undo). Hide it with the button in its header or `[`. On phones it's a drawer that closes with its button, a tap outside, or Esc.
- **Centre:** the reading column. The sticky top bar shows the video title once you scroll. Tabs show live counts: insights, playbook progress, cards due.
- **Right:** player, notes and chapters. Hide it with `]`; clicking any timestamp brings it back. Under 1180px it moves into the column above the title.
- **Other shortcuts:** Ctrl/Cmd+K opens the command palette. In review, Space reveals the answer and 1–4 grade the card.
- Panel state is remembered in `td_rail_off` and `td_side_off`.

## Extension hand-off
- The extension fetches YouTube's watch page (same origin) and reads `ytInitialPlayerResponse`: title, channel, full description, length and caption tracks. It then fetches the caption track as VTT; this is best effort, and YouTube sometimes returns nothing.
- It opens the app with `#td=` + URI-encoded JSON `{ v: 1, items: [{ id, title, channel, description, lengthSeconds, isShort, transcript }] }`. The fragment never reaches a server.
- One item opens the analyze dialog and starts straight away when a key is set. Several items go into the **Saved to analyze** list (IndexedDB `queue`) for one-click batch analysis.
- On watch pages the buttons are **Study in annotated** and **Save**; on Shorts they sit in a floating bar. The popup can study or save the current video and send the whole saved list.
- `?url=` still works for links from the landing page.

## Content types
There are no personas. The extraction pass sets `contentType` (Tutorial, Talk, Podcast, Interview, Explainer, Review, News, Short tip, Other), `topic` (used as the collection) and `speakers`, and shapes its output to match.
- Videos of 3 minutes or less, or any `/shorts/` link, get a compact result.
- Videos over 20 minutes without a transcript are read at `MEDIA_RESOLUTION_LOW`. If a video of unknown length turns out too long, the call is retried at low detail.

## Analysis pipeline (`analyzeVideo`)
1. Metadata comes from YouTube oEmbed, with noembed as a fallback.
2. **Extraction pass.** The transcript is sent if one was given; otherwise the video URL goes in as `file_data`. Output is JSON mode with a fixed schema, plus `researchTopics`. On a parse failure it retries once. No web access in this pass.
3. Post-processing:
   - Links are merged from the description (regex), the AI output and the transcript, deduplicated by normalised URL, and limited to `http`/`https`.
   - Quotes are kept only if they appear word for word in the transcript.
   - Insight and code timestamps snap to the best-matching transcript line within ±90 seconds.
4. **Web check pass.** Uses `google_search`, without JSON mode, so Gemini returns `groundingMetadata`. The model replies in line format (`CAVEAT|…`, `READ|…`, `PREREQ|…`, `NEXT|…`). Each line's sources come from `groundingSupports` → `groundingChunks`. Items without a source are shown as **No source found**.
5. `normalizeVideo()` validates and coerces everything, and also reads the v1 schema.

## Ask
Two source modes, remembered per browser (`td_ask_mode`, default `web`):
- **This video:** answers only from the transcript and analysis; says so when the video doesn't cover something.
- **Video + web:** adds `tools: [{ google_search: {} }]`. The video is context, not a limit. Sources come from `groundingMetadata.groundingChunks` and are shown under each answer.

Suggested questions are specific to each video:
- **New analyses** store `questions.video` and `questions.web` from the extraction pass.
- **Older videos** get them from one small Gemini call the first time the Ask tab opens; they're then saved.
- **Without a key**, questions are built from the video's insights, commands and links (`localQuestions`).
- **After each answer**, Gemini adds a "Follow-ups:" line, which is removed from the answer text and shown as chips (`splitFollowups`).

Answers are Markdown, rendered by `renderMarkdown()`. It escapes everything first, then handles headings, bold and italics, lists, inline code, fenced code blocks (with Copy buttons), http(s) links and `[MM:SS]` timestamps.

The API key is sent in the `x-goog-api-key` header. The available model list is loaded from `GET /v1beta/models`.

## Retain and library organisation
- **Card kinds:** flashcards carry a `kind`: `fact` (tutorials), `idea` and `who` (podcasts and talks), or `apply` (a prompt to use the idea, whose answer is a suggestion). How many cards depends on content type: news gets at most 1, Shorts 1.
- **Pruning:**
  - "Don't show this card again" sets `srs[key].suspended`, with Undo; it can also be said aloud in hands-free mode.
  - The Retain tab has an "Include in Today's review" switch (`retainOff[videoId]`, stored in IndexedDB) and a per-card keep list.
  - New cards per day defaults to 10 (`td_new_per_day`).
- **Collections:**
  - Extraction is given the existing collection names and asked to reuse one.
  - **Organize** (sparkles icon) re-sorts every video whose collection you didn't set yourself, with Undo.
  - Editing or renaming a collection marks it as yours (`topicByUser`).
  - The library can be grouped by collection, by type or by recent; collapsed groups are remembered in `td_collapsed`.

## Voice
- **Spoken recap (Understand tab):** Gemini writes a script for listening, then text-to-speech records it.
  - Model `gemini-3.8-flash-tts` with `speechConfig.voiceConfig.voice`. The older `prebuiltVoiceConfig` format is the fallback, then any `*tts*` model the key lists.
  - Raw PCM output is wrapped as WAV. The script is cached on the video (`recapScript`) and the audio in IndexedDB (`audio:<id>`).
  - With the browser voice, `speechSynthesis` reads the script instead.
- **Hands-free review (Today and Retain):** reads the question, pauses 6 seconds, reads the answer, then listens for "again", "hard", "good" or "easy" (also "say that again" and "stop"). Tapping a grade also continues. Esc stops. The next card's audio is fetched ahead of time.
- **Dictation:** mic buttons in Ask (one phrase, sent automatically, answer read aloud) and Notes (continuous, captures the player time). Uses the browser's speech recognition. Hidden where unsupported, which includes Firefox.
- **Settings:** `td_voice` (`gemini` or `browser`) and `td_voice_name` (Kore, Puck, Charon, Aoede, Fenrir, Leda, Orus, Zephyr).

## Storage
IndexedDB database `annotated`, store `kv`. Keys: `library`, `notes`, `checks`, `stars`, `srs`, `chats`, `quiz`, `reviewLog`, `seeded`.

localStorage holds only settings: `td_api_key`, `td_model`, `td_models`, `td_dark`, `td_last`. v1 localStorage data is migrated once, on first load.

The URL params `?url=` or `?v=` open the analyze dialog, and run it straight away when a key is set.

## Video schema (v2)
`id, url, title, channel, topic, lens, sourceLabel, analyzedAt, model, notesOnSource[], coreThesis, summary,
shifts[{before,after,timestamp,seconds}], insights[{id,category,title,body,timestamp,seconds}],
playbook[{id,when,do,priority:High|Normal,timestamp,seconds}], frameworks[{name,desc}],
code[{id,label,lang,snippet,timestamp,seconds}], links[{title,url,type,context,origin:description|spoken|video|web}],
caveats[{type,text,sources[{title,url}]}], furtherReading[{title,why,sources[],suggestedUrl}], webQueries[],
learningPath{prerequisites[],nextSteps[]}, quotes[{text,verified:true|null,timestamp,seconds}], chapters[], transcript[],
flashcards[{q,a,timestamp,seconds}], quiz[{q,options[],answer,explain}]`

SRS records are keyed `${videoId}:${hash(question)}`, so re-analysing a video keeps review history for any card whose question is unchanged.

## Sources (v2.1)
Every input becomes one video-shaped record, so Understand, Act, Retain and Ask work on all of them unchanged.
- **`kind`:** `youtube` (default, also for records saved before this field existed), `text` (pasted), `file` (uploaded: PDF, .txt, .md, .html, .csv), `web`, `audio` (a recording). `SOURCE_KINDS` holds the label, noun ("video", "article", "document"…) and icon for each; `kindOf`, `isYT` and `nounOf` are the helpers.
- **Extra fields:** `sourceDate` (when it was published or written, passed to the web check), `fileName`. For non-YouTube sources `url` is the original address or empty, and `id` is `s-` plus a hash.
- **Text lives in `transcript[]`**, one entry per paragraph, with empty `timestamp` and null `seconds`. The Transcript tab is labelled **Source** for these, the player becomes a small source card, and chapters are dropped.
- **Pipeline:** `analyzeSource(src, onStatus)` is the single path (extraction pass, post-processing, web check). `analyzeVideo` only looks up YouTube metadata and calls it. `src.parts` can carry extra Gemini parts (for example a PDF) in place of the transcript.
- **Content types** added: Article, Documentation, Paper, Notes.

## Adding a source by hand
The **Add a source** dialog has up to four modes: YouTube (the original form), **Paste text**, **Upload a file** and **Web link**. All but YouTube share optional Title and Date fields (and Original link, except Web link, which has its own address box).
- **Text and files:** `parsePlainText` splits on blank lines and keeps line breaks inside a paragraph so code survives. HTML files go through `htmlToText` (scripts, styles and navigation removed). The title comes from the field, then the PDF metadata or HTML `<title>`, then the first line, then the file name.
- **PDFs:** text is extracted in the browser with pdf.js (3.11.174 from cdnjs, loaded on first use; its worker is fetched as a blob because it is cross-origin). If there is no usable text layer (a scan), or pdf.js can't load, the PDF is sent to Gemini as `inline_data` (14 MB limit, needs a key). In that case `transcript[]` is empty, so quotes aren't verified and the Source tab has nothing to search; a note on the record says so.
- **Re-analyze** a stored non-video source reopens the dialog with its text filled in (`reanalyzeStored`) and replaces the record. A scan-only PDF asks for the file again.
- Not supported: .docx (save as PDF or paste the text).

## Web links and the page reader
Browsers can't fetch other sites' pages, so web links go through `worker/index.js`, a single-file Cloudflare Worker (setup in `worker/README.md`).
- **Hidden until set up:** the **Web link** option only appears once an address is saved in Settings (`td_reader_url`, plus `td_reader_token` if the Worker has `ACCESS_TOKEN`).
- **Flow:** `analyzeWeb` calls `GET {reader}/fetch?url=…`, splits the returned text with `parsePlainText`, and runs `analyzeSource` with `kind: 'web'`, the final URL (after redirects), the page's own date unless you typed one, and `channel` set to "author, site". The record id is a hash of the normalised URL, so adding the same page again replaces it.
- **Re-analyze** a web source fetches the page again, which is how "what's changed since" picks up edits.
- Pasting a non-YouTube link into the YouTube box switches to Web link mode (or explains how to enable it).
- **Extraction:** prefers `<article>`, then `<main>`, then the whole body; drops nav, footer, aside, forms and scripts; keeps `<pre>` indentation; reads title, author and date from the page's metadata and JSON-LD. If too little text survives, it retries with looser filtering before giving up (the app then says to paste the text).
- **Safety:** http(s) on ports 80/443 only; localhost, private names, IP addresses and links with credentials are refused, including after each redirect; PDFs, non-text types and pages over 3 MB are refused or cut; CORS is limited to `ALLOWED_ORIGINS` plus localhost.
- Notes on non-video sources don't carry a timestamp, and the Chapters list and note time box are hidden.

## Audio and tab recording
For pages with no transcript (Rumble, Instagram, Facebook…), the extension records the tab's sound and the app has Gemini transcribe it.
- **App:** audio files go through **Upload a file** (.mp3, .m4a, .wav, .ogg, .flac, .webm; up to 14 MB, the most that fits in one Gemini request). `transcribeAudio` sends the audio as `inline_data` with a prompt that returns `[MM:SS] text` lines, which `parseTranscriptText` turns into a normal timestamped transcript. Everything after that is the usual pipeline with `kind: 'audio'`.
- **Unverified format assumption:** Chrome records WebM/Opus, and Gemini's documented audio formats are WAV, MP3, AIFF, AAC, OGG and FLAC. The app sends the file as it is; if Gemini rejects the format, `toWav` decodes it in the browser and retries as 16 kHz mono WAV. That fallback only works for clips up to about 7 minutes, so if WebM turns out not to be accepted, longer recordings need a different route (for example recording as MP4/AAC, or the Gemini Files API).
- **Keeping the audio (optional):** the Add a source dialog has "Keep the audio on this device" (on by default) for audio files and extension recordings. The blob is stored in IndexedDB under `audio:<id>` and the record gets `hasAudio`. When it is kept, the source card shows an `<audio>` player (`mountAudio`, `audioCtl`) and timestamps become seek buttons (`tsBtn` falls back to a `<span>` until the audio is loaded, or when it wasn't kept or is gone). Deleting an item removes its blob and Undo restores it; re-analyzing from the transcript keeps the audio. The audio is not part of any JSON export, and it costs about the file's size in browser storage. Chapters are still dropped.
- **Notes** on a recording have no time, as with other non-video sources.
- **Extension (1.4.0):** the popup has a **Record a tab** section. Starting it needs the click in the popup (a Chrome rule), then `background.js` creates a hidden offscreen page (`offscreen.js`) that holds the tab's audio stream and records it with `MediaRecorder` at 32 kbps (about 14 MB an hour), playing the sound back so the tab isn't silenced. Stopping stores the file in the extension's own IndexedDB (`recdb.js`; only the latest recording is kept) and opens the app at `#rec=<id>`. If the tab closes, what was recorded so far is kept.
- **Hand-off:** the app asks for the recording with a `window.postMessage` (`want-rec`, retried for 10 seconds); `bridge.js`, a content script on the app's address, fetches it from the background worker (which only answers pages under `APP_BASE`) and posts it back with the audio as a transferable `ArrayBuffer`. With a key the analysis starts straight away; without one Settings opens and saving the key starts it.
- The popup can also **Save audio file** (a copy of the recording) and **Discard** it.
- Needs Chrome 116 or later. The new permissions (`tabCapture`, `offscreen`) mean the extension has to be reloaded on `chrome://extensions` after updating.
- **Keep in sync:** `APP_BASE` in `content.js`, `popup.js` and `background.js`, and the `bridge.js` match in `manifest.json`.

## Next milestones
1. Thin backend (Cloudflare Worker or Supabase Edge Function): transcript and description auto-fetch, Gemini calls server-side, cache the neutral analysis per video ID, HEAD-check links.
2. Auth and sync (Supabase), then public share pages `/s/{slug}`, then Stripe.
3. Playlist / course mode.

## Installing on a phone and the share target
`manifest.webmanifest` and `sw.js` sit at the site root (the Pages workflow copies both; `sw.js` must be at the root to control the whole app). Installed from Chrome on Android ("Install app"), annotated appears in the Share sheet. The manifest's `share_target` is a GET to `./` with `share_title`, `share_text` and `share_url`; `readShare` and `handleShare` in `index.html` turn that into the right "Add a source" mode:
- a YouTube link opens the video dialog and starts analyzing if a key is set (same path as `?url=`);
- another link opens Web link mode when the page reader is set, otherwise Paste text with the link filled in;
- plain text opens Paste text with the text filled in (never auto-runs).
The service worker is network first, so a deploy is never hidden behind a cached copy; it only falls back to the cache when offline. Bump `CACHE` in `sw.js` if the shell file list changes. Only the installed app (not a plain browser tab) appears as a share target.

## Version checks ("Still current?")
For technical sources the extraction pass also returns `versionedClaims` (tool, version or era in the source, the exact syntax or setting relied on, timestamp). If there are any, `versionPass` runs a third grounded Gemini call (Google Search) that returns one `VERSION|n|latest|Current/Changed/Deprecated/Removed/Unclear|note` line per claim. Results are stored in `video.versionChecks` and shown in the Act tab above "What's changed since recording", and in the Markdown export. No claims means no extra call; a failed call adds a note and keeps the rest of the analysis. Existing records have no checks until re-analyzed. Status without a grounding source is shown with the standard "No source found" note.

## Checking versions after the fact
`checkVersions(v)` re-finds the tools and syntax from a stored analysis (summary, insights, code, first 30k characters of text) and runs the same `versionPass`. It sets `versionCheckedAt`, so an item checked with nothing to verify is not retried. The Act tab has "Check versions" / "Check again", and the badge-check button in the library header (`checkAllVersions`) runs every unchecked, non-sample item one after another after a confirm toast (about two Gemini calls each, stops after three failures in a row).

## Connections and whole-library export
- **Related in your library** (Understand tab): `relatedItems` scores other items locally, with no Gemini call: same collection, shared mentions or tools (`mentions` and `versionChecks`), shared link URLs and overlapping topic words; items below a score of 3 are not shown. "Compare with these" fills `state.compareSel` and reuses `runCompare`.
- **Export your whole library** (download button in the library header): all active flashcards as one Anki CSV (Basic cards, deduplicated, collection as tag; turned-off cards are skipped), an Obsidian vault as a zip (`makeZip` is a small stored-ZIP writer; one note per item under its collection, `Index.md`, a `Reading list.md` of starred mentions, and `## Related` wikilinks), or everything as JSON. Samples are left out and kept audio is not included.

## Claim check and the five-minute path
- **Claim check:** extraction returns up to 6 checkable `claims` (statistics, cause and effect, "studies show"). `claimPass` is a fourth grounded Gemini call (`CLAIM|n|Supported/Mixed/Disputed/Unsupported/Unclear|note`) stored in `claimChecks` with `claimsCheckedAt`. A verdict with no grounding source is shown as Unclear, never as a verdict. It is skipped for tutorials, documentation, notes, short tips and Shorts. Older items get a "Check claims" button (`checkClaims`, which re-finds claims from the stored analysis); it is not part of Check all.
- **Worth your time (video and audio only):** chapters carry `value` (Essential/Useful/Skippable) and `skip` (Sponsor/Intro/Filler/Tangent); `shortPath` is 3-5 moments for five minutes. The Understand tab shows the path and an estimate of skippable minutes (needs `durationSeconds`); the chapter list marks skippable ones. Items without chapters or a duration show less.

## Tutorial, podcast and study extras (extraction schema)
The same extraction call now also returns `tutorial` (`timeNeeded`, `requirements`, ordered `steps` with commands), `mentions` (books, tools, people with who/why, optional url), `glossary`, `exercises`, and a `cloze` flashcard kind (a "_____" blank). All are normalized in `normalizeVideo` and default to empty, so older items simply don't show them until re-analyzed. Shorts skip them.
- Act tab: **Before you start**, **Follow along** (steps tick off through `state.checks` like the Playbook, commands have Copy) and **Practice** (answers hidden in `<details>`).
- Understand tab: **Mentioned** (the star saves into `state.stars` under the mention id) and **Glossary** (a button turns terms into "What is X?" flashcards, no duplicates).
- **Reading list**: nav item and dialog (`savedMentions`, `openReadingList`) listing every starred mention across the library. It reuses `state.stars`, so no new storage key.
- The Markdown export includes the new sections.

## Agents (library, Go deeper, Find sources)
All three run in the browser on the person's Gemini key through one loop, `runAgent`, which uses `geminiRaw` with `functionDeclarations` (`gemini()` drops function-call parts). Limits: `maxSteps` per profile (8, 8, 10), at most 4 tool calls per turn, tool results cut to 7000 characters, 6 web searches, 4 page reads and 2 version checks per run. On the last step `functionCallingConfig.mode` is `NONE`, so the model must answer. Stop aborts through an `AbortController`.
- **Profiles** (`AGENT_PROFILES`): `library` (nav "Ask your library": `list_library`, `search_library`, `read_item`, `propose_flashcards`, `check_versions`), `deeper` ("Go deeper" buttons on mentions, claims and tutorial steps: `web_search`, plus `read_page` when a page reader is set), `intake` (nav "Find sources": `web_search`, `check_library`, `propose_sources`).
- **`web_search` is a separate grounded `gemini()` call** (`google_search` cannot be combined with function declarations in one request). It returns text plus source links, which the dialog lists under "Looked at".
- **Nothing is written without approval.** Tools that would change data only push to `ctx.proposals`; the dialog shows them with checkboxes and `applyAgentProposal` writes the selected ones. Flashcards go into the item; sources go into `state.queue` as pending, and nothing is analyzed until "Analyze" in Saved to analyze.
- **`propose_sources` verifies links**: YouTube ids are checked with oEmbed (`fetchMeta`), articles are fetched through the page reader when set (otherwise marked "not checked" and not selectable), items already in the library or queue are rejected. Rejections go back to the model so it can replace them.
- The conversation is in memory only (`agentSes`); closing the dialog ends it. The background "curator" idea needs a backend and is not built.
- Test: `tools/test13.js` (scripted function-call responses).

## Sync across devices and the daily curator
- **Worker (`worker/index.js`)**: `/sync/pull`, `/sync/push`, `/sync/status`, `/sync/forget` and `/curator/run`, plus a `scheduled` handler. They need a D1 binding `DB`; without it they answer 501 and the page reader still works. Table `rec(sid, k, part, v, at, del, upd, parts)`: one row per record (values over 600k characters are split into parts), `sid` is the SHA-256 of the sync key (sent in `x-annotated-sync`), `at` is the client's edit time, `upd` is the server write time and is the pull cursor. A push is rejected per record when the server's `at` is newer (last edit wins). Limits: 90 records per push, 150 per pull.
- **Client (`sync` object, `syncNow`)**: no existing mutation code changed. Every `persist(key)` calls `syncTouch(key)`. At sync time `syncDetect` serializes the touched groups and compares a signature with `sync.meta` (kept in IndexedDB key `syncmeta`) to find changed or deleted records, stamping them with the time they were edited, not the time of the sync. Records: `lib:<id>`, `m:<map>:<key>` for notes, checks, stars, chats, quiz, srs, reviewLog and retainOff, `queue`, `settings`, `curator`, `inbox`, and `libindex` (titles and urls for the curator). Pull applies anything newer than the local copy through `syncApply`, which re-runs `normalizeVideo` on library items; then dirty records are pushed. A first sync pulls before detecting so a new device does not overwrite the server. Not synced: API key, reader token, audio blobs, sample items.
- **Triggers**: 6 s after any save, on tab focus or reconnect, every 90 s while visible, and the Sync now button.
- **Curator**: the `curator` record (`{enabled, topics[≤3], model}`) is written by Settings. The cron reads each person's `curator` and `libindex`, runs one grounded Gemini call per topic with `GEMINI_API_KEY`, checks each link (YouTube oEmbed, articles through `load`), and writes the `inbox` record (`items`, `seen`, `ranAt`, 30 items max). The app shows it as Suggestions; adding one goes through `queueAdd`, dismissing remembers the url in `seen`.
- Tests (outside the repo): `tools/wtest.mjs` runs the Worker in Node against a SQLite stand-in for D1; `tools/test14.mjs` runs two browser devices against it.

## Android app (Capacitor wrapper)
- `android-app/` wraps the web app in an Android shell. The `android/` project is not committed: the workflow `.github/workflows/android.yml` runs `npx cap add android`, `patch-android.js` and Gradle each time, then publishes `annotated.apk` as the release `android-latest` (on pushes to main and manual runs; pull requests only upload a build artifact).
- The app bundles `index.html`, `sw.js`, the manifest and `assets/` (copied by `build-www.sh`), so a new web version needs a new APK. It is served from the origin `https://m4roon3d.github.io` inside the app (`server.hostname`), which keeps the Worker's allowed-origins list and YouTube embeds working. Its IndexedDB is separate from the browser's, so sync is how data gets across.
- `patch-android.js` adds the Share sheet entry (text/plain, passed to the page as `?share_title` and `?share_text`, the same as the web share target), the launcher icon from the maskable logo, a per-build `versionCode`, and keeps `targetSdkVersion` at 34 to avoid forced edge-to-edge drawing.
- Signing: the APK is a debug build signed with the committed `annotated-debug.keystore` (the standard Android debug key), so each build updates the previous install. This is fine for sideloading to your own phone. A Play Store release needs a private key stored as GitHub secrets.
- Not available in the Android WebView: speech recognition (dictation and voice-graded hands-free review hide themselves). Tab recording is an extension feature.
