# Phazite's sharing server

Phazite sends a finished song here and gets a link for it. Whoever has the link hears the song in a browser and leaves notes at exact times, and everyone with the link sees them. A new mix can go to the same link: listeners switch between it and the ones before, and the notes stay. Each mix ends 30 days after it was sent, and the link with its last one: then the song and its notes are deleted. Phazite works without the server: it holds copies only.

It runs on [Cloudflare Workers](https://developers.cloudflare.com/workers/). The page it shows is the website's listening page (`../src/listen/`).

| Part | What it is |
|---|---|
| `src/index.ts` | The server: every address, and what it does. The other files in `src/` are its parts, and each says at its top what it does. |
| `src/link.ts` | A link: the mixes of a song on it and its notes, in a small database of its own (a Durable Object), so that one busy song slows no other. |
| `src/desk.ts` | What the links share: whose they are, how much room they take together, and the reports. One small database, which nobody waits for to listen or to leave notes. |
| `phazite-songs` | The bucket with the songs' sound (R2), a file for each mix. |
| `pages/` | The pages people see. `npm run build` makes them into `dist/`. |
| `src/limits.ts` | How much the server takes, all in one place. |
| `wrangler.jsonc` | What Cloudflare is to run, and the settings. |
| `test/` | The tests, which run the server on Cloudflare's own runtime, on this computer. |
| `browsers/` | How real browsers play a sound from each kind of file (`kinds.mjs`), and a share link's page in them (`page.mjs`). GitHub runs both on Macs, simulated iPhones and Linux (`../.github/workflows/browsers.yml` and `page.yml`). |

## What it knows of people

- **Of a mix:** its song's title, its version, bars, sections, waveform and sound, until it ends, is taken down or makes room for a newer one. Then all of it is deleted, or, if its sound never came, an hour later. Nothing of the project is ever sent.
- **Of a note:** its time and bar, its text, the name its writer gave, if any, the version it is about, and whether the song's owner ticked it off. It goes with the link. Phazite keeps what it read of a song's notes on its user's computer, so they stay there after that.
- **Of a report:** the link's address, the song's title, what was written, and the sender's name and email if they gave them. It stays for 90 days, even if the song goes before.
- **Of who made what:** the SHA-256 of a random key that Phazite or the browser made. There are no accounts and no cookies.
- **Of a network:** how much it sent today, under a name that nobody can turn back into an address once the day is over.

The server writes down no requests, as a link's address is its key. Cloudflare keeps two things that it can't switch off, for whoever owns the account:

- What was deleted from a database, notes and reports too, can be [brought back for 30 days](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api). A sound can't.
- With an address of its own, the dashboard's security pages show [samples of the requests](https://developers.cloudflare.com/waf/analytics/security-analytics/#sampled-logs) of the last 31 days, with the addresses they came from and asked for.

## What a program asks for

Phazite makes a link in two steps: it tells of the song's mix, and then sends the sound. Another mix goes to a link in the same two. It may ask again whenever no answer came: a sound or a note sent twice is there once, and a link or a mix that was made twice, and gets no sound, goes away by itself after an hour. A mix that still waits for its sound goes at once when the next one is made. Before Phazite sends a sound again, it asks how the link stands, and sends nothing if the mix's `isReady` says that the sound is here: the server doesn't wait for a file that it has.

**The key** says whose a link or a note is: 32 random bytes as base64url (43 letters), which the program makes once and keeps to itself. It goes with each request as `Authorization: Bearer <key>`. Who loses it can't take the link down anymore, only wait for its end.

**Its name** goes with each request too, as `User-Agent: Phazite/<version>`. Cloudflare [turns away programs](https://developers.cloudflare.com/waf/tools/browser-integrity-check/) that send none, or only the name of the library they use, with error 1010.

| Address | What it does |
|---|---|
| `POST /api/v1/links` | Makes a link for a song (below). Answers 201 with `id`, `page` (the link to send), `mix` (the number of this one), `ends` and `upload` (`method` and `url`: where its sound goes). Phazite takes both addresses only if they are this server's own: its key goes with the sound. |
| `POST /api/v1/links/<id>/mixes` | Puts one more mix on a link, for its owner, and answers the same. A link has the five newest: the oldest goes once the sound of a sixth is here, or sooner if the mixes have thousands of bars. |
| `PUT <upload.url>` | Takes a mix's sound, with its `Content-Length`. Listeners have the mix once that is done, and the link opens with its first. The sound has to be here within an hour. |
| `GET /api/v1/links` | The key's links: `most`, how many it may have at the same time, `mostMixes`, how many mixes one has, and `links`, the one with the newest mix first, each as the next address tells of it. A link that can't be asked right now is there without `notes`, `openNotes` and its mixes' `isReady`. |
| `GET /api/v1/links/<id>` | How it stands with one, for its owner: `id`, `page`, `ends`, `notes` (how many), `openNotes` (how many of them aren't ticked off) and `mixes`, the newest first, each with `number`, `title`, `version`, `bytes`, `made`, `ends` and `isReady` (its sound is here). |
| `DELETE /api/v1/links/<id>` | Takes it down, at once, with its mixes and its notes. |
| `DELETE /api/v1/links/<id>/mixes/<n>` | Takes one mix down. The notes on it stay, unless it was the last. |
| `GET /api/v1/links/<id>/song` | What the page shows of the song: `title`, `ends` and `mixes`, the newest first. For a page that is open as a new mix comes. Everyone may ask, also without a key. |
| `GET /api/v1/links/<id>/notes` | Its notes, in the song's order: `notes`, each with `id`, `mix` and `version` (what it is about, though that mix may be gone), `at`, `bar`, `text`, `name`, `made`, `isDone` and `isMine`. And `mixes`, those that listeners have, each with `number`, `title`, `version`, `made` and `ends`. Everyone may ask, also without a key. With the last answer's `ETag` in `If-None-Match`, the answer is 304 while nothing is new. |
| `PUT /api/v1/links/<id>/notes/<note>` | Adds a note, or changes one of the key's own: `mix`, `at`, `text` and `name`, which may be empty. Answers with the `note`. It is about the newest mix if it names none, or one that has gone meanwhile. The program chooses the note's ID: 8 to 64 letters, digits and hyphens. |
| `DELETE /api/v1/links/<id>/notes/<note>` | Takes a note away. Its writer may, and the link's owner. |
| `PUT /api/v1/links/<id>/notes/<note>/done` | Ticks a note off, for the link's owner, and answers with the `note`. If its writer changes the text or the place, it is open again. |
| `DELETE /api/v1/links/<id>/notes/<note>/done` | Takes the tick away. |

Bodies and answers are JSON, but for the sound. Moments in a mix are seconds from its start; `made` and `ends` are milliseconds since 1970. A note's `bar` counts from 1, with a fraction: 17.5 is halfway through bar 17, and what comes before the first bar has less than 1. By it a note has its place on every mix, though that is faster or slower than the one it is about.

A mix of a song, as both `POST` addresses take it (this one has two bars):

```json
{
	"title": "House Groove",
	"version": { "name": "First mix", "date": "2026-12-28" },
	"seconds": 3.871,
	"bars": [0, 1.935, 3.871],
	"sections": [{ "name": "Intro", "bar": 1, "colour": "skyBlue" }],
	"waveform": "ECAwQFBgcIA=",
	"sound": { "bytes": 125000, "sha256": "<64 hexadecimal digits, in small letters>" }
}
```

- `bars` are where the bars start and, last, where the last one ends.
- `sections` are in order, each from the bar where it starts, and may be none. Their colours are `orange`, `skyBlue`, `bluishGreen`, `yellow`, `blue`, `vermilion`, `reddishPurple` and `gray`.
- `waveform` is how loud the song is, a byte for each slice of it, in base64: 1 to 64 slices a bar, the same number for all.
- The sound is Opus in an MP4 file with its index in front, as long as the song, to a tenth of a second. Phazite's have 256 kbit/s. `ffmpeg -i song.wav -c:a libopus -b:a 256k -movflags +faststart -f mp4 song.m4a` makes one too. An Ogg file won't do: Safari [gets its length wrong](https://bugs.webkit.org/show_bug.cgi?id=293310), and with it every place in the song.

The server reads each part and refuses what it doesn't expect. In the sound's file it reads the index, and looks at the first piece, the last and up to eight between, to see that it is Opus and as long as it says. Which those are hangs on the link, so nobody who makes a file can know. The index may have 4 MB: enough for three hours of packets of 20 ms, which Phazite's are.

**A refusal** is a status with `error`, a word for the program, and `message`, for whoever writes it:

| Status | `error` | Why |
|---|---|---|
| 400 | `bad_request` | Something in it isn't what it has to be. The message says what. |
| 401 | `no_key` | It needs a key, or the key isn't one. |
| 403 | `not_yours` | The link or the note belongs to another key. |
| 404 | `not_found` | There is no such link, mix or note, or it has ended. |
| 405 | `not_allowed` | The address takes other methods. |
| 409 | `too_many` | There are as many as there may be: links of one key at the same time, or notes on a link. Or a link's notes take as much room as they may. |
| 411 | `no_length` | The sound came without its `Content-Length`. |
| 413 | `too_big` | It is larger than the server takes. |
| 422 | `not_the_sound`, `not_opus` | The file isn't the one that was announced, or isn't Opus. |
| 429 | `too_often`, `too_much_today` | One network asked too often in a minute, or sent too much in a day. |
| 503 | `uploads_off`, `try_again` | New songs and mixes are switched off, or something went wrong here. Or nobody hears the link for now: its last mix has gone, and a new one is on its way. |
| 507 | `full` | All songs together take as much room as they may, or there are as many links as there may be. |

Where waiting helps, `Retry-After` says how many seconds. Copies of Phazite that people have installed go on asking as they do today, so `/api/v1/` keeps meaning what it means: it may learn more, but what works now keeps working.

## Running it here

You need Node.js 26 or newer. Phazite's logo and icons come from the Phazite repository beside this one, or from GitHub if there is none.

```sh
npm ci              # in this folder
npm run build       # the pages, into dist/; installs the website's packages first if they aren't there
npm test            # the server on Cloudflare's own runtime, about 20 seconds
npm run check       # the types, of the server and of the listening page's scripts
npx wrangler dev    # the server at http://localhost:8787, with a bucket and databases of its own in .wrangler/
```

## Putting it online

Cloudflare builds the server from this repository and puts each commit that reaches `main` online by itself. Setting that up takes one time, in [Cloudflare's dashboard](https://dash.cloudflare.com/), by whoever owns the account:

1. In [R2](https://dash.cloudflare.com/?to=/:account/r2/overview), go through the checkout. It wants a card or PayPal, and the first 10 GB cost nothing.
2. In [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages), choose **Change** next to **Your subdomain**, and a name that everyone may see: it is in every link until the server has an address of its own (below).
3. There, choose **Create application**, then **GitHub**, and let Cloudflare's app into this repository only.
4. Name the project `phazite-share`, as `wrangler.jsonc` does. Set **Root directory** to `server` and **Build command** to `npm run build`, and leave the rest as it is.
5. Choose **Save and Deploy**. The bucket and the databases make themselves.
6. In the project's **Settings > Build > Branch control**, switch **Enable Preview Builds** off: other branches then build nothing.

The build needs Node.js 26, which `.node-version` asks for, here and at the top of the repository, as Cloudflare doesn't say in which of the two it looks. If a build takes another, add the variable `NODE_VERSION` with the value `26` under **Settings > Build > Build variables and secrets**.

**An address of its own:** the server is first at `phazite-share.<your subdomain>.workers.dev`. For its own, buy a domain at Cloudflare or move one there, and change `wrangler.jsonc`:

```jsonc
"workers_dev": false,
"routes": [{ "pattern": "share.example.com", "custom_domain": true }],
```

Do so before Phazite uses the server: links that people have sent keep the address they were made with. And only an address of its own can have a guard in front, which turns a network away before the server is asked. Under the domain's [Security rules](https://dash.cloudflare.com/?to=/:account/:zone/security/security-rules), choose **Create rule > Rate limiting rules**. The free plan has [one](https://developers.cloudflare.com/waf/rate-limiting-rules/), which counts for 10 seconds and blocks for 10: 100 requests, for paths that start with `/api/` or `/s/`.

**The version before:** the project's **Deployments** lists all of them, and **Rollback** puts one back online at once. It brings back the settings of that time, `UPLOADS` too, so look at them afterwards. Never go back past a version that added a step to `src/link-tables.ts` or `src/desk-tables.ts`: it changed the databases, and the server from before can't read them, so no link would work until the newer one is back. Put a corrected version online instead.

## Looking after it

**Settings.** How long a mix lasts (`LINK_DAYS`), and with its last one the link, how long a sound may take to arrive (`UPLOAD_HOURS`), and how much all songs together may take, in GB (`STORE_GB`), are in `wrangler.jsonc`. A change of `LINK_DAYS` holds for new mixes only. A setting that is no number stops new songs until it is one. How many links one person has at the same time, 25, is `linksPerOwner` in `src/limits.ts`, and how many mixes a link has, 5, is `mixesPerLink`, with all other limits. A person is a key there, which means one copy of Phazite, until people can sign in.

**Taking no new songs.** In the project's **Settings > Variables and Secrets**, add the variable `UPLOADS` with the value `off`. Links that are there go on working, and take no new mixes. Deleting the variable takes songs again.

**Reports.** Each song's page has a link to report it. The reports are in the dashboard under **Durable Objects > Desk > Data Studio**, in the object named `desk`, table `reports`. Setting `remove` to 1 there takes the link down within the hour. The server sends no messages yet, so somebody has to look.

**What it costs.** Nothing at first: Cloudflare's free plan has [100,000 requests a day](https://developers.cloudflare.com/workers/platform/limits/) and [10 GB of files](https://developers.cloudflare.com/r2/pricing/), and downloads are free. `STORE_GB` keeps the songs below those 10 GB. What can cost something is storing files more than a million times a month, which takes somebody who means harm: at the very most about $9 a month. A [budget alert](https://developers.cloudflare.com/billing/manage/budget-alerts/) tells of that, and stops nothing.

**What uses up the free plan.** Opening a link takes three requests, and its notes are asked for twice a minute while someone listens. That makes about 10 for a song, or more if the listener jumps around in a long one, so the day's 100,000 are enough for thousands of listeners. But those that the server refuses count as well, and one computer that asks without a pause uses up the day within minutes. From then on nobody hears a song until midnight, UTC, and nothing is lost or charged. The guard above slows such a computer down. What ends it is the paid plan, from $5 a month, with [far higher limits](https://developers.cloudflare.com/workers/platform/pricing/). After the switch:

- Build the server once more (**Deployments > View Build History > Retry build**): only what goes online then may [compute for longer](https://developers.cloudflare.com/workers/platform/limits/#cpu-time).
- Raise `STORE_GB`, and `links` in `src/limits.ts`, which keeps the databases within the free plan's 5 GB.
