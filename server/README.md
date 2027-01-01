# Phazite's sharing server

Phazite sends a finished song here and gets a link for it. Whoever has the link hears the song in a browser and leaves notes at exact times, and everyone with the link sees them and can reply. A new mix can go to the same link: listeners switch between it and the ones before, and the notes stay. Each mix ends 30 days after it was sent, and the link with its last one: then the song and its notes are deleted. Phazite works without the server: it holds copies only.

Phazite also sends here what its users agree to send, and nothing if they don't: how they used it in a day, which the server adds to everyone's totals (`/usage`), and where it stopped in a crash.

It runs on [Cloudflare Workers](https://developers.cloudflare.com/workers/). The page it shows is the website's listening page (`../src/listen/`).

| Part | What it is |
|---|---|
| `src/index.ts` | The server: every address, and what it does. The other files in `src/` are its parts, and each says at its top what it does. |
| `src/link.ts` | A link: the mixes of a song on it, its notes and the replies to them, in a small database of its own (a Durable Object), so that one busy song slows no other. |
| `src/live.ts` | Tells who listens to a link of each change, as it comes. |
| `src/desk.ts` | What the links share: whose they are, how much room they take together, and the reports. One small database, which nobody waits for to listen or to leave notes. |
| `src/usage.ts` | How Phazite is used, by everyone who sends it: the totals of each day, in a small database. |
| `src/crashes.ts` | Where Phazite stopped, in its users' reports, in another. |
| `phazite-songs` | The bucket with the songs' sound (R2): a file for each mix, and one with the stems of a link's newest, if it came with some. |
| `pages/` | The pages people see. `npm run build` makes them into `dist/`. |
| `src/limits.ts` | How much the server takes, all in one place. |
| `wrangler.jsonc` | What Cloudflare is to run, and the settings. |
| `test/` | The tests, which run the server on Cloudflare's own runtime, on this computer. |
| `browsers/` | How real browsers play a sound from each kind of file (`kinds.mjs`), and a share link's page and the usage page in them (`page.mjs`). GitHub runs both on Macs, simulated iPhones and Linux (`../.github/workflows/browsers.yml` and `page.yml`). |

## What it knows of people

- **Of a mix:** its song's title, its version, bars, sections, waveform and sound, until it ends, is taken down or makes room for a newer one. Then all of it is deleted, or, if its sound never came, an hour later. If whoever shared it sent its stems along, their names, colours and sound too, until a newer mix is heard or this one goes. Nothing else of the project is ever sent.
- **Of a note:** its time and bar, its text, the name its writer gave, if any, the version it is about, whether the song's owner ticked it off, and the replies to it, each with its text, its writer's name and whether that is the song's owner. It goes with the link. The last note that someone deleted of their own leaves the replies to it there, so that they can have it back with them, and that note and the last reply they deleted leave their IDs and when they were written. Nobody sees any of that, and it goes with the link too, or as soon as others' words need the room. Phazite keeps what it read of a song's notes on its user's computer, so they stay there after that.
- **Of a report:** the link's address, the song's title, what was written, and the sender's name and email if they gave them. It stays for 90 days, even if the song goes before.
- **Of who made what:** the SHA-256 of a random key that Phazite or the browser made. There are no accounts and no cookies.
- **Of how Phazite is used:** what a copy of Phazite counted in a day, without a name or an ID: its version, the system it runs on, how long each part of its window was used, how often each command, and whether it crashed. It is added to the totals of that day, and not kept by itself. The totals stay. Everyone sees those of 30 days together, and how many people sent something on each of 90 days, both added up anew once a day at most, and only after a day on which at least ten networks sent something: so whoever looks before and after sees what all of these changed together. What only one of them did shows in that too, such as a command that nobody else used, but not whose it was. Someone who sends made-up numbers from ten networks of their own can still work out what came in a day, though not whose it was. Whoever runs the server sees what has come so far, and can look at the totals of a single day: with few users, those are nearly what each of them sent, without a name.
- **Of a crash:** the report, as its sender could read it first: Phazite's version, the system, the day, how long Phazite was open, and where in the code it stopped. It doesn't say whose it is, and of when it came the server keeps the day. It stays for 180 days, and only whoever runs the server reads it.
- **Of a network:** how much it sent today, of all this, under a name that thousands of addresses share, and that is another one tomorrow.

The server writes down no requests, as a link's address is its key. Cloudflare keeps two things that it can't switch off, for whoever owns the account:

- What was deleted from a database, notes and reports too, can be [brought back for 30 days](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api), as the whole database can, as it was at any time in them. A sound can't.
- With an address of its own, the dashboard's security pages show [samples of the requests](https://developers.cloudflare.com/waf/analytics/security-analytics/#sampled-logs) of the last 31 days, with the addresses they came from and asked for. On a day on which one copy of Phazite alone sent a crash report, or its numbers, that can tell where they came from.

## What a program asks for

Phazite makes a link in two steps: it tells of the song's mix, and then sends the sound, and the stems if the mix has some. Another mix goes to a link in the same two. It may ask again whenever no answer came: a file or a note sent twice is there once, and a link or a mix that was made twice, and gets no sound, goes away by itself after an hour. A mix that still waits for one of its files goes at once when the next one is made. Before Phazite sends a file again, it asks how the link stands, and sends only what the mix's `missing` names: the server doesn't wait for a file that it has.

**The key** says whose a link or a note is: 32 random bytes as base64url (43 letters), which the program makes once and keeps to itself. It goes with each request as `Authorization: Bearer <key>`. Who loses it can't take the link down anymore, only wait for its end.

**Its name** goes with each request too, as `User-Agent: Phazite/<version>`. Cloudflare [turns away programs](https://developers.cloudflare.com/waf/tools/browser-integrity-check/) that send none, or only the name of the library they use, with error 1010.

| Address | What it does |
|---|---|
| `POST /api/v1/links` | Makes a link for a song (below). Answers 201 with `id`, `page` (the link to send), `mix` (the number of this one), `ends`, `upload` (`method` and `url`: where its sound goes) and, if it has stems, `stemsUpload` (the same for their file). Phazite takes these addresses only if they are this server's own: its key goes with the sound. |
| `POST /api/v1/links/<id>/mixes` | Puts one more mix on a link, for its owner, and answers the same. A link has the five newest: the oldest goes once a sixth is heard, or sooner if the mixes have thousands of bars. |
| `PUT <upload.url>`, `PUT <stemsUpload.url>` | Takes a mix's sound, or the file with its stems, with its `Content-Length`. Listeners have the mix once all of it is here, whichever comes first, and the link opens with its first. That has to be within an hour. The stems of the mix before go then: only the newest has some. |
| `GET /api/v1/links` | The key's links: `most`, how many it may have at the same time, `mostMixes`, how many mixes one has, and `links`, the one with the newest mix first, each as the next address tells of it. A link that can't be asked right now is there without `notes`, `openNotes` and its mixes' `stems`, `isReady` and `missing`. |
| `GET /api/v1/links/<id>` | How it stands with one, for its owner: `id`, `page`, `ends`, `notes` (how many), `openNotes` (how many of them aren't ticked off) and `mixes`, the newest first, each with `number`, `title`, `version`, `bytes` (of all its files), `made`, `ends`, `stems` (how many it has), `isReady` (listeners have it) and `missing` (which of its files are still to come: `sound`, `stems`). |
| `DELETE /api/v1/links/<id>` | Takes it down, at once, with its mixes, its notes and the replies. |
| `DELETE /api/v1/links/<id>/mixes/<n>` | Takes one mix down. The notes on it stay, unless it was the last. |
| `GET /api/v1/links/<id>/song` | What the page shows of the song: `title`, `ends` and `mixes`, the newest first, each with the address of its `sound`. If the newest has `stems`, they are its `tracks`, as they were sent, and the address of their `sound`. For a page that is open as a new mix comes. Everyone may ask, also without a key. |
| `GET /api/v1/links/<id>/notes` | Its notes, in the song's order: `notes`, each with `id`, `mix` and `version` (what it is about, though that mix may be gone), `at`, `bar`, `stem` (the name of the stem it is about, though that may be gone too, or nothing), `text`, `name`, `made`, `isDone`, `isMine` and `replies`, the oldest first, each with `id`, `text`, `name`, `made`, `isMine` and `isFromOwner` (the song's owner wrote it). And `mixes`, those that listeners have, each with `number`, `title`, `version`, `made` and `ends`. Everyone may ask, also without a key. With the last answer's `ETag` in `If-None-Match`, the answer is 304 while nothing is new. |
| `PUT /api/v1/links/<id>/notes/<note>` | Adds a note, or changes one of the key's own: `mix`, `at`, `text` and `name`, which may be empty, and `stem`, the name of one, if it is about that alone. Answers with the `note`. It is about the newest mix if it names none, or one that has gone meanwhile. The program chooses the note's ID: 8 to 64 letters, digits and hyphens. |
| `DELETE /api/v1/links/<id>/notes/<note>` | Takes a note away, with the replies to it. Its writer may, and the link's owner. If its writer sends it again, before they delete another note on the link, it has its replies back, and isn't ticked off anymore. |
| `PUT /api/v1/links/<id>/notes/<note>/done` | Ticks a note off, for the link's owner, and answers with the `note`. If its writer changes the text, the place or the stem, it is open again. |
| `DELETE /api/v1/links/<id>/notes/<note>/done` | Takes the tick away. |
| `PUT /api/v1/links/<id>/notes/<note>/replies/<reply>` | Adds a reply to a note, or changes one of the key's own: `text` and `name`, which may be empty. Answers with the `note`, its replies with it. Everyone with the link may reply, also to a note that is ticked off, which stays so. The program chooses the reply's ID, as it does a note's. |
| `DELETE /api/v1/links/<id>/notes/<note>/replies/<reply>` | Takes a reply away. Its writer may, and the link's owner. If its writer sends it again, before they delete another reply on the link, it is in its old place. |
| `GET /api/v1/live` | Tells of each change of what `…/notes` gives, as it comes, of up to ten links: `?links=<id>,<id>`. Everyone may ask, also without a key (below). |

Bodies and answers are JSON, but for the sound. Moments in a mix are seconds from its start; `made` and `ends` are milliseconds since 1970. A note's `bar` counts from 1, with a fraction: 17.5 is halfway through bar 17, and what comes before the first bar has less than 1. By it a note has its place on every mix, though that is faster or slower than the one it is about.

**What changes, as it changes.** `GET /api/v1/live` answers with a stream of [events](https://developer.mozilla.org/docs/Web/API/Server-sent_events/Using_server-sent_events), as a browser's `EventSource` reads them:

```
data: {"id":"Ab3dEf6hIj9kLm2n","changes":17}
```

`changes` is the number that the `ETag` of the link's notes begins with. If a program knows the notes by another, it asks for them. There is one event for each link at first, one at each change, and every 25 seconds all of them again: a stream that has said nothing for a minute is broken. After ten minutes (`LIVE_MINUTES`) it ends, and the program asks again. An event without `changes` says that the server won't tell of this link: it isn't there, 200 listen to it already, or it can't be asked right now. Then ask for its notes now and then, which also say whether it has ended.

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

If its stems go along, it has these too:

```json
{
	"stems": {
		"tracks": [
			{ "name": "Drums", "colour": "orange" },
			{ "name": "Bass", "colour": "blue" }
		],
		"sound": { "bytes": 156000, "sha256": "<64 hexadecimal digits, in small letters>" }
	}
}
```

- `bars` are where the bars start and, last, where the last one ends.
- `sections` are in order, each from the bar where it starts, and may be none. Their colours are `orange`, `skyBlue`, `bluishGreen`, `yellow`, `blue`, `vermilion`, `reddishPurple` and `gray`.
- `waveform` is how loud the song is, a byte for each slice of it, in base64: 1 to 64 slices a bar, the same number for all.
- The sound is Opus in an MP4 file with its index in front, as long as the song, to a tenth of a second. Phazite's have 256 kbit/s. `ffmpeg -i song.wav -c:a libopus -b:a 256k -movflags +faststart -f mp4 song.m4a` makes one too. An Ogg file won't do: Safari [gets its length wrong](https://bugs.webkit.org/show_bug.cgi?id=293310), and with it every place in the song.
- `stems` are the parts of the mix, 1 to 32 of them, which play as the song together. Each has a name of its own, and one of the sections' colours. Their sound is one file, made as the song's, with a track for each stem, in this order, and each of them as long as the song. The tracks take turns in the file, a second of each or so, so that a player gets a moment of all stems with one request: two pieces that follow one another start at most ten seconds apart in the song. A file has at most 12,000 such pieces and a million packets, which a player keeps in mind. So many stems of a long song take longer turns: 32 of ten minutes take two seconds each. Phazite's have 160 kbit/s for each stem, or less where the file would have more than the 95 MB it may. ffmpeg makes one of two stems so, with turns of a second, which it counts in millionths: `ffmpeg -i drums.wav -i bass.wav -map 0 -map 1 -c:a libopus -b:a 160k -chunk_duration 1000000 -movflags +faststart -f mp4 stems.m4a`.

The server reads each part and refuses what it doesn't expect. In a sound's file it reads the index, and looks at the first piece of each track, the last and up to eight between, to see that it is Opus and as long as it says. Which those are hangs on the link, so nobody who makes a file can know. The index may have 4 MB: enough for three hours of packets of 20 ms, which Phazite's are, or for as much of all stems together.

**What Phazite's users agree to send** goes to two more addresses. It comes without a key, and nothing in it says whose it is.

| Address | What it does |
|---|---|
| `POST /api/v1/usage` | Adds what one copy of Phazite counted in a day (below) to that day's totals, and answers 204. One network sends 10 of them in a day. |
| `GET /api/v1/usage` | Everyone's totals as they were added up last, which the page `/usage` draws: `days`, how many people sent something of each of the 90 days until `to`, and what the 30 days `from` then on come to together: `people`, `crashed`, `versions`, `systems`, `parts` and `commands`. Who used Phazite on three days counts three times in `people`, as nothing says that this was one person. Until a first day on which ten networks sent something, there is nothing in it. |
| `POST /api/v1/crashes` | Takes a crash report, a text of up to 4,000 letters and 12 KB, and answers 204. One network sends 10 of them in a day. |
| `GET /api/v1/crashes` | The reports, for whoever runs the server ("Looking after it", below), which the page `/crashes` shows: `groups`, those that stopped at the same place in the same version together, each with `version`, `place`, `count`, the days `first` and `last`, and `texts`, the newest three; and `places`, how many such places there are, of which it has the 200 newest. |

Neither `POST` is taken from a browser, which any site could have send something, and one that is sent again, because no answer came, counts twice.

A day's numbers:

```json
{
	"day": "2026-12-29",
	"version": "0.2.0",
	"system": "Windows 11",
	"crashed": false,
	"minutes": { "playlist": 40, "pianoRoll": 25 },
	"commands": { "edit.undo": 12, "transport.playStop": 30 }
}
```

- `day` is over, and at most 10 days ago. It is the user's own, so it may be over here and not yet elsewhere.
- `system` is `Windows 11`, `Windows 10`, `Linux` or `macOS`. Any other counts as "Other".
- `minutes` has the parts of the window that were used, by the names in `src/shown.ts`, each with whole minutes. The server leaves out what it doesn't know.
- `commands` has what was used, by the IDs that Phazite's commands have, each with how many times. A day has room for every command that the server knows, and for 100 others.

In a crash report the server reads two things, to put those together that belong together: the line `Version: …`, and the first line that names a place in Phazite's own program, such as `  Phazite.exe+0x1a2b3c`, or the first with any place if there is none. The rest it only keeps.

**A refusal** is a status with `error`, a word for the program, and `message`, for whoever writes it:

| Status | `error` | Why |
|---|---|---|
| 400 | `bad_request` | Something in it isn't what it has to be. The message says what. |
| 401 | `no_key`, `not_owner` | It needs a key, or the key isn't one. Or it needs the password of whoever runs the server. |
| 403 | `not_yours` | The link or the note belongs to another key. Or another site's page has sent it. |
| 404 | `not_found` | There is no such link, mix or note, or it has ended. |
| 405 | `not_allowed` | The address takes other methods. |
| 409 | `too_many` | There are as many as there may be: links of one key at the same time, or notes or replies on a link. Or a link's notes and replies take as much room as they may. |
| 410 | `note_gone` | The note that a reply is to is not there anymore, though its link is. |
| 411 | `no_length` | The sound came without its `Content-Length`. |
| 413 | `too_big` | It is larger than the server takes. |
| 422 | `not_the_sound`, `not_opus` | The file isn't the one that was announced, or isn't Opus. |
| 429 | `too_often`, `too_much_today` | One network asked too often in a minute, or sent too much in a day. |
| 503 | `uploads_off`, `no_password`, `try_again` | New songs and mixes are switched off, or whoever runs the server hasn't set their password. Or something went wrong here, or nobody hears the link for now: its last mix has gone, and a new one is on its way. |
| 507 | `full` | All songs together take as much room as they may, or there are as many links as there may be. |

Where waiting helps, `Retry-After` says how many seconds. Copies of Phazite that people have installed go on asking as they do today, so `/api/v1/` keeps meaning what it means: it may learn more, but what works now keeps working.

## Running it here

You need Node.js 26 or newer. Phazite's logo and icons come from the Phazite repository beside this one, or from GitHub if there is none.

```sh
npm ci              # in this folder
npm run build       # the pages, into dist/; installs the website's packages first if they aren't there
npm test            # the server on Cloudflare's own runtime, less than a minute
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

**The version before:** the project's **Deployments** lists all of them, and **Rollback** puts one back online at once. It brings back the settings of that time, `UPLOADS` too, so look at them afterwards. Never go back past a version that added a step to the databases' tables (`src/link-tables.ts`, `src/desk-tables.ts`, and `steps` in `src/usage.ts` and `src/crashes.ts`): the server from before can't read them, so no link would work until the newer one is back. Put a corrected version online instead. Past one that added a kind of database, Cloudflare doesn't go back at all.

## Looking after it

**Settings.** How long a mix lasts (`LINK_DAYS`), and with its last one the link, how long a sound may take to arrive (`UPLOAD_HOURS`), how much all songs together may take, in GB (`STORE_GB`), and how long somebody hears of what changes before they ask again (`LIVE_MINUTES`), are in `wrangler.jsonc`. A change of `LINK_DAYS` holds for new mixes only. A setting that is no number stops new songs until it is one, or, if it is `LIVE_MINUTES`, what tells of changes. How many links one person has at the same time, 25, is `linksPerOwner` in `src/limits.ts`, and how many mixes a link has, 5, is `mixesPerLink`, with all other limits. A person is a key there, which means one copy of Phazite, until people can sign in.

**Taking no new songs.** In the project's **Settings > Variables and Secrets**, add the variable `UPLOADS` with the value `off`. Links that are there go on working, and take no new mixes. Deleting the variable takes songs again.

**Reports.** Each song's page has a link to report it. The reports are in the dashboard under **Durable Objects > Desk > Data Studio**, in the object named `desk`, table `reports`. Setting `remove` to 1 there takes the link down within the hour. The server sends no messages yet, so somebody has to look.

**Crash reports.** They are at `https://<the server's address>/crashes`, for whoever has the password. To set it, choose **Add** under **Settings > Variables and Secrets**, then the type **Secret**, the name `OWNER_KEY`, and as its value 20 letters or more that nobody can guess, and choose **Deploy**. Keep the password somewhere else too, as Cloudflare never shows it again. The browser asks for a name, which may be anything, and for the password, and keeps both until it is closed. Until there is a password, reports are kept, and nobody can read them: the page says so. It tells the version and the place in Phazite's program where it stopped, not the name of what is there.

**How Phazite is used.** The same password opens `/usage/all`: the page that everyone sees at `/usage`, but with all that has come so far. With few users that one changes seldom, or never.

**The names of Phazite's commands** on these pages are from Phazite's repository, as the server was built. After a new version of Phazite, build the server once more (**Deployments > View Build History > Retry build**), or the page counts the new commands without a name.

**What it costs.** Nothing at first: Cloudflare's free plan has [100,000 requests a day](https://developers.cloudflare.com/workers/platform/limits/) and [10 GB of files](https://developers.cloudflare.com/r2/pricing/), and downloads are free. `STORE_GB` keeps the songs below those 10 GB. What can cost something is storing files more than a million times a month, which takes somebody who means harm: at the very most about $9 a month. A [budget alert](https://developers.cloudflare.com/billing/manage/budget-alerts/) tells of that, and stops nothing.

**What uses up the free plan.** Opening a link takes four requests. While someone listens there is one more every ten minutes, to hear of what changes, and one for each change: a note, a reply, a tick. Whoever writes takes two for it. That makes about 5 for a song, or more if the listener jumps around in a long one. A mix's stems take two once their switches are opened, and one for each half minute that is heard of them. A copy of Phazite asks every ten minutes too while a song with links is open, and once a day if its user agreed to send its numbers. So the day's 100,000 are enough for thousands of listeners. But those that the server refuses count as well, and one computer that asks without a pause uses up the day within minutes. From then on nobody hears a song until midnight, UTC, and nothing is lost or charged. The guard above slows such a computer down. What ends it is the paid plan, from $5 a month, with [far higher limits](https://developers.cloudflare.com/workers/platform/pricing/). After the switch:

- Build the server once more (**Deployments > View Build History > Retry build**): only what goes online then may [compute for longer](https://developers.cloudflare.com/workers/platform/limits/#cpu-time).
- Raise `STORE_GB`, and `links` in `src/limits.ts`, which keeps the databases within the free plan's 5 GB.
