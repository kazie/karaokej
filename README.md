# Karaokej

**Karaoke** + Swedish **okej** (OK). Karaokej is a self-hosted karaoke player for KaraFun `.kfn` files.

- A **screen** (TV, laptop, tablet or phone) opens `/screen` and plays songs full screen, with lyrics that color in syllable by syllable.
- Each party gets its own **room**: open `/`, create a room, and share its code. Rooms have separate queues, screens and settings, and share the song library.
- When nothing is playing, the screen shows a **QR code**. Guests scan it with their phone to open the room's remote, where they search the library, queue songs (with their name), reorder the queue, and pause, restart or skip.
- A small Node server indexes your library into SQLite, so searching is instant even when the files are on a slow network mount. It serves the app and keeps the shared queue in sync over a WebSocket.

## Quick start

Requires Node (see `.nvmrc`) and pnpm (the version is pinned in `package.json`). With [Nix](https://nixos.org),
`nix develop` (or `direnv allow`, thanks to `.envrc`) gives you both.

```sh
pnpm install
KARAOKEJ_LIBRARY=/path/to/Karaoke pnpm dev
```

Open `http://<your-lan-ip>:5173` on the screen, create a room, choose the karaoke screen, and scan the QR code with a phone. The dev server listens on your LAN, so phones can reach it. The QR code points at the address the screen was opened on, so `localhost` won't work from a phone unless `KARAOKEJ_PUBLIC_URL` is set.

For production:

```sh
pnpm build
KARAOKEJ_LIBRARY=/path/to/Karaoke pnpm start   # http://<host>:3000
```

The first index of a large library takes a while (about 35 s for 2,000+ files over a network mount). After that, restarts only `stat` the files and re-read the ones that changed.

## Configuration

| Variable                  | Default            | Purpose                                                                                                                                                                                         |
| ------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KARAOKEJ_LIBRARY`        | (required)         | Folder containing `.kfn` files. Subfolders are fine, and the top-level folder becomes the category.                                                                                             |
| `KARAOKEJ_DB`             | `data/karaokej.db` | SQLite database with the song index, its history, the rooms with their queues, and the play counts. Deleting it loses all of that but the index, which is rebuilt from the library.             |
| `PORT`                    | `3000`             | HTTP port.                                                                                                                                                                                      |
| `HOST`                    | all interfaces     | Listen address.                                                                                                                                                                                 |
| `KARAOKEJ_PUBLIC_URL`     | screen's address   | URL phones should open, used for the QR code. When not set, the QR code uses the address the screen was opened on.                                                                              |
| `KARAOKEJ_RESCAN_MINUTES` | `0`                | Re-index periodically. `0` means only at startup and with the `rescan` command. The longest interval is about 24 days (35,791 minutes); a longer one counts as that.                            |
| `KARAOKEJ_MISSING_DAYS`   | `7`                | Days that a song whose file is gone stays in the list, marked as missing. `0` removes it at once.                                                                                               |
| `KARAOKEJ_PLAY_STATS`     | `on`               | `off` stops counting how often songs are played (see [Play counts](#play-counts)). Only `on` and `off` are allowed.                                                                             |
| `KARAOKEJ_PASSWORD`       | (none)             | Site password, needed to create rooms and to use the main room. Guests only need a room code. Without it, anyone who can reach the server can do both, and can search and download the library. |
| `TZ`                      | (system's)         | Time zone of the times that the `karaokej` command prints and of the month a play counts in, such as `Europe/Stockholm`. A container's clock is in UTC, and an unknown name also gives UTC.     |

## Using it

- **Rooms:** anyone who can reach the server can create a room, unless there is a site password (see below). Its code is what keeps others out. A room is removed when nobody has been connected to it for 12 hours. Queues survive a server restart. A new room starts with the settings of the last room you set up in the same browser. `/screen` and `/remote` lead to the **main room**, which always exists and is shared by everyone.
- **Screen:** browsers only allow sound after a click, so press **Start** once. Fullscreen can be toggled from the toolbar, which appears when you move the mouse, or by double-clicking or pressing `F`. The screen device plays the music, so it must stay awake: the screen asks the browser to keep the display on, but if you use a phone or tablet as the screen, also set its auto-lock to "never" while plugged in. Keep the screen tab visible, because browsers pause media loading in background tabs.
- **Songs that can't be played:** browsers can't play music in old Windows formats (WMA, WMV and real AVI), although KaraFun can. The song list marks those songs. To make one work, convert its music to MP3 or FLAC and replace the file. The mark goes away once the library has been read again: with `karaokej rescan` (see [Looking after the server](#looking-after-the-server)), at a restart, or with `KARAOKEJ_RESCAN_MINUTES` set.
- **Missing songs:** when the library is read and a song's file is gone, the song list marks the song **File is missing**, and it can't be queued. If the file comes back, the mark goes away. After 7 days (`KARAOKEJ_MISSING_DAYS`), the next reading of the library removes the song. Songs that you delete on purpose are also marked for that time. If a copy of the file is still in the library, the deleted one is removed at once instead. A song that was only renamed or moved to another folder gets its new place at once, even if the file's date changed. A file that you both change and rename counts as a new song. The first reading after you upgrade from an older version reads every file again, and it can't follow files that were moved during the upgrade.
- **Library out of reach:** if the song library can't be read during a party, for example because a network share drops, the queue stays as it is. The song whose turn it is waits, the screen and the phones say so, and it starts by itself when the library is back. A song that is already playing goes on. You can still skip or remove the song that waits. A single song whose file is gone or can't be opened is skipped with a message.
- **Site password (optional):** set `KARAOKEJ_PASSWORD` when the server is reachable from the internet. Pick a long one, because attempts are not limited. Hosts enter it once per browser. Changing it asks everyone again, while existing rooms keep working for people with the code.
- **Pause between songs:** off by default; set its length in seconds under ⚙ on a remote (up to an hour), and whether it also follows a skipped song. The screen shows who is next with a countdown. A remote can start the next song at once, or hold the pause until someone starts it.
- **Joining during a song:** the big QR code shows when nothing plays. To keep a small one in the corner during songs as well, turn it on under ⚙ on a remote, in the screen's toolbar, or by pressing `Q` on the screen.
- **Look:** at the top of ⚙ on a remote, **Mafia defaults** sets everything about how songs look to be close to KaraFun, whatever it was before. **Karaokej defaults** goes back to our own look. The pause between songs, the QR code and skipping interludes stay as they are.
- **Scrolling:** lyrics glide smoothly upwards. Under ⚙ on a remote, **Scrolling** makes them move line by line instead, and **Song's own motion** makes them always scroll up, also in songs that ask for something else.
- **Several singers:** in duets and group songs, everyone's lyrics share the screen, where the song places them. If they would cover each other, each singer gets a part of the screen. Under ⚙ on a remote, set **Several singers** to **Together, may overlap** to let lyrics pass through each other, or to **One part each** to always split the screen.
- **Pauses in a song:** the intro, and pauses of at least 6 seconds, show a progress bar and a countdown to the next line. Under ⚙ on a remote, set how long a pause must be for that, or 0 to never show them. Skipping to the next verse works either way.
- **Background picture:** shown whole, over a blurred copy that fills the rest of the screen. To crop it to fill the screen instead, or to stretch it, choose **Fill screen** or **Stretch to fill** under ⚙ on a remote.
- **Version:** the bottom of the start page, and of ⚙ on a remote, shows when Karaokej was built and from which commit.
- **Remote:** search by title, artist or album. Accents are ignored, so "pokemon" finds "Pokémon". Tap a song to queue it, and use the **Queue** tab to reorder. The bar at the bottom controls playback. Remote phones can sleep freely: the queue lives on the server and plays on the screen, and a phone reconnects by itself when woken.

## Play counts

Karaokej counts how often each song is played, so that songs can later be sorted by how popular they are. It doesn't show the counts anywhere yet.

For each song and month it stores one number, such as "this song, December 2026, 4 plays". The database table `song_plays` has three columns: the id of the song (made from the path of its file), the month and the number of plays. The counts hold no singer, room, device, date or time, and Karaokej doesn't send them anywhere. There is one limit to that: if there was only one party in a month, that month's counts show what was sung there, but not by whom.

- Each turn in the queue counts once, also if the song is restarted or the room has several screens. It counts when the song has reached half its length, also by jumping forward. A song of unknown length counts when it ends.
- A song that is skipped or fails before that doesn't count.
- A song that is only renamed or moved keeps its counts. A file that you also change, or that you copy first and delete after the library has seen both, starts at zero. The counts of a removed file stay, so a file that comes back at the same path still has them.

To turn counting off, set `KARAOKEJ_PLAY_STATS=off` and restart the server. Nothing is counted then, and earlier counts stay.

## Deploy with Podman and systemd (user service)

```sh
podman build --build-arg COMMIT=$(git rev-parse --short HEAD) -t localhost/karaokej .
mkdir -p ~/.config/karaokej ~/.config/systemd/user
install -m 600 deploy/systemd/karaokej.env.example ~/.config/karaokej/karaokej.env   # edit paths and URL
cp deploy/systemd/karaokej.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now karaokej
loginctl enable-linger "$USER"   # start at boot without logging in
journalctl --user -u karaokej -f
```

The service restarts the container if it crashes. It also restarts it if `/api/health` fails 3 times in a row, which happens when the database or the library mount becomes unavailable. To update, rebuild the image with the same `podman build` command and run `systemctl --user restart karaokej`. If you installed the service before `KARAOKEJ_MISSING_DAYS`, `KARAOKEJ_PLAY_STATS` or `TZ` existed, first copy the new `karaokej.service` as above and run `systemctl --user daemon-reload`. Otherwise those settings never reach the app.

Notes:

- `COMMIT` is the commit shown in the app. Without it, the app says "unknown commit".
- The library is mounted read-only, and the index lives in the `karaokej-data` volume.
- The unit runs the container with `--userns=keep-id`, so the app reads the library as your own user.
- **FUSE mounts** (rclone, sshfs) are invisible to containers unless mounted with `--allow-other` (and `user_allow_other` in `/etc/fuse.conf`).

## Looking after the server

The `karaokej` command shows what happened to the song files and which songs need attention, and has the library read again. With the service above, run it inside the container:

```sh
podman exec karaokej karaokej log --since 7d
```

Without a container, run `pnpm build` once, and then `pnpm cli log --since 7d`. It reads the database that `KARAOKEJ_DB` points at, and all but `rescan` work whether the server is running or not. `problems` also needs the same `KARAOKEJ_MISSING_DAYS` as the server, if you changed it. Run it as the same user as the server.

`karaokej rescan` reads the library now, for when you have added or changed files, and waits until that is done:

```
Scanning…
Done in 3 s: 2,145 files, 2 added, 0 changed, 1 moved, 1 missing, 0 back, 0 removed.
```

If a scan is already running, it waits for that one instead. Files that you added after that scan started may need another `rescan`. If songs in the list couldn't be reached, they are kept, and it also says how many and what couldn't be read.

The running server does the scan, so it has to be running. The command reaches it through a Unix socket next to the database, `<KARAOKEJ_DB>.sock`, which only the server's own user can use. Nothing about it can be reached over the network. The path of a socket can be about 100 characters at most: with a longer one, the server logs a warning and runs without the command.

The command replaces `POST /api/library/rescan` and `KARAOKEJ_ADMIN_TOKEN`, which are gone. Change scripts that send that request to run `karaokej rescan`. If you have a service from an earlier version, copy the new `karaokej.service` as in [Deploy](#deploy-with-podman-and-systemd-user-service) and run `systemctl --user daemon-reload`: the old one still passes the token on to the container. A token left in `karaokej.env` is ignored.

`karaokej log` shows what happened to the song files, newest first:

```
2026-12-30 21:04  moved    Anime/Opening.kfn → Anime/O/Opening.kfn
2026-12-30 21:04  changed  Jul/Snow.kfn   title: "Snow" → "Let It Snow"
2026-12-28 09:12  broken   Jul/Bells.kfn  Not a KFN file (missing KFNB signature)

Showing 3 of 3. Not shown: 2,143 songs that were already there when logging started (--kind existing).
```

| Option            | Meaning                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `--since <time>`  | Only this period: a whole number with `h`, `d`, `w`, `m` (months) or `y`, such as `7d`.                                  |
| `--kind <kind>`   | `added`, `changed`, `moved`, `missing`, `back`, `removed`, `broken`, `fixed` or `existing`. Can be given more than once. |
| `--folder <path>` | Only files in this folder or below it, such as `Anime` or `Anime/Ghibli`. For moves, the old path counts too.            |
| `--limit <n>`     | 50 unless given. `0` shows all.                                                                                          |
| `--scans`         | The scans of the library instead of the files. Can't be combined with `--kind` or `--folder`.                            |

`karaokej log --scans` shows when each reading of the library ran, what started it, how long it took and what it did:

```
2026-12-30 21:04  manual   38 s       2,139 files: 1 changed, 1 moved
2026-12-30 20:04  timer    under 1 s  failed: No .kfn files found in /library; keeping the existing index. Is the library mounted?
2026-12-29 09:12  timer    41 s       2,139 files: 1 missing

Showing 3 of 3.
```

`karaokej log clean` removes old entries and scans from the log. It needs `--before <time>` or `--all`, and it only removes anything with `--yes`. Songs and rooms stay. So does the latest scan, whatever its age, for `problems` and `stats` to say how it went: the newest one, the newest one that finished, and the newest one that worked, which are often the same.

```sh
karaokej log clean --before 1y
# Would remove 3,120 log entries and 214 scans. Add --yes to remove them.
karaokej log clean --before 1y --yes
# Removed 3,120 log entries and 214 scans.
```

`karaokej stats` sums up the library:

```
Songs: 2,143 (18.4 GB)
  Anime  1,204
  Jul      216
  Pop      723
Rooms: 1
Last scan: 2026-12-30 21:04, manual, 38 s, 2,139 files: 1 changed, 1 moved
Changes in the last 7 days: 1 changed, 1 moved, 1 broken
Changes in the last 30 days: 1 changed, 1 moved, 1 broken
```

`karaokej problems` lists the songs that need attention:

```
Damaged files (1):
  Jul/Bells.kfn  Not a KFN file (missing KFNB signature)

Missing (1):
  Jul/Sleigh.kfn  since 2026-12-29, a scan removes it from 2027-01-05

Music that browsers can't play (1):
  Pop/Video.kfn  AVI
```

It also lists files that can't be read just now, and what the last scan couldn't reach. If the last scan failed, it says so first.

A file that was only partly copied is listed as damaged, with how much of it there is, such as `The file is incomplete: 100.0 kB of 300.5 kB`. A scan finds this; once the copy is complete, the next scan takes the song off the list. The first scan after you upgrade from a version without this check reads every file again.

Every command takes `--help`, and all but `log clean` take `--json`, which prints the same data with times in UTC. The exit code is 0 when it worked, 1 when it failed and 2 for a wrong command or option.

## Development

```sh
pnpm dev            # Vite (5173) + API server with reload (3000)
pnpm story:dev      # Histoire component stories
pnpm test           # Vitest: parser, timeline, reducer, indexer, REST and WebSocket
pnpm e2e            # Playwright, in the Nix dev shell; run `pnpm build` first
pnpm lint && pnpm format:check && pnpm typecheck
```

- `src/kfn/`: the KFN parser, shared by the browser (which plays the files) and the server (which reads titles and music formats for the index)
- `src/shared/protocol.ts`: the REST and WebSocket types
- `server/`: Hono app, SQLite (`node:sqlite`) with plain SQL migrations, the incremental indexer, the rooms, the session reducer, and the `karaokej` command (`cli.ts`, which asks the running server for a scan through `control.ts`)
- `src/views/`: `ScreenView` and `RemoteView`
- `histoire.offline.ts`: keeps the Histoire UI offline by dropping its Google Fonts import and serving its icons from local `@iconify-json/*` sets instead of the Iconify API

**Time and Temporal:** the server uses `Temporal` for durations and for when rooms were last used. The browser code, and what it shares with the server, still counts in milliseconds, because Safari only got `Temporal` in 27.3 (December 2026) and guests bring older phones. Move the browser's timeouts and countdowns to `Temporal` too, once nearly all phones have it. Song positions, WebSocket messages and the database stay in milliseconds.

Database changes go in `server/db/migrations.ts` as a new entry. Never edit a released migration.

### KFN files and tests

**Never commit `.kfn` files.** They are copyrighted karaoke content, and `*.kfn` and `examples/` are gitignored. Tests build synthetic KFN files with `src/kfn/buildKfn.ts`. If you put real files in `examples/`, `tests/examples.local.test.ts` checks them locally. That test is skipped in CI.

## File format

The KFN format was described in UlduzSoft's reverse-engineering series:
[header](https://www.ulduzsoft.com/2012/10/reverse-engineering-the-karafun-file-format-part-1-the-header/),
[directory](https://www.ulduzsoft.com/2012/10/reverse-engineering-the-karafun-file-format-part-2-the-directory/),
[Song.ini](https://www.ulduzsoft.com/2012/10/reverse-engineering-the-karafun-file-format-part-3-the-song-ini-file/),
[encryption](https://www.ulduzsoft.com/2012/10/reverse-engineering-the-karafun-file-format-part-4-the-encryption/).

- `KFNB` magic, then header tags (4-char id + type byte; type 1 = int32, type 2 = length-prefixed bytes) up to `ENDH`.
- Directory: entry count, then per entry: name, type (1 Song.ini, 2 music, 3 image, 4 font, 5 video), length, offset (from the end of the directory), stored length, flags (1 = encrypted).
- Encrypted entries use AES-128-ECB with the 16-byte `FLID` header value as the key.
- `Song.ini` lyrics effects (`ID=1`) contain `TextN` lines, where `/` splits syllables and blank lines are breaks, and `SyncN` start times in 1/100 s, one per syllable. A song can have several lyrics effects (duets, backing vocals), which share the screen or get a part of it each, as the room is set up.
