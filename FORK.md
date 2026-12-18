# FDM Monster — unofficial fork build

This is **not** the official FDM Monster image. It is [FDM Monster](https://github.com/fdm-monster/fdm-monster)
plus a few improvements that are open as pull requests upstream, packaged so they can be tried
while they are being reviewed. Once they are merged, please go back to the official
`fdmmonster/fdm-monster` image.

Source: server [chepecarlos/fdm-monster](https://github.com/chepecarlos/fdm-monster) and client
[chepecarlos/fdm-monster-client-next](https://github.com/chepecarlos/fdm-monster-client-next), branch
`fork/main`; every image version has a git tag with the same name in both repositories (e.g. `v2.1.1-fork.1`).
License: AGPL-3.0, like FDM Monster.

## What's included

| Improvement | Upstream PR |
|---|---|
| File search matches the original file name; listing falls back to subfolders | [fdm-monster#5241](https://github.com/fdm-monster/fdm-monster/pull/5241) |
| Filament colors per file, correct grams and types for multi-material (MMU) G-code | [fdm-monster#5648](https://github.com/fdm-monster/fdm-monster/pull/5648), [client-next#1986](https://github.com/fdm-monster/fdm-monster-client-next/pull/1986) |
| Thumbnails for PrusaSlicer 2.6+ (`thumbnail_QOI`) | [fdm-monster#5649](https://github.com/fdm-monster/fdm-monster/pull/5649) |
| Bulk delete in File Storage | [client-next#1985](https://github.com/fdm-monster/fdm-monster-client-next/pull/1985) |
| UI translations (vue-i18n) + Spanish, language per user | [fdm-monster#5650](https://github.com/fdm-monster/fdm-monster/pull/5650), [client-next#1987](https://github.com/fdm-monster/fdm-monster-client-next/pull/1987) |
| File names with accents, `ñ` or non-Latin characters are no longer garbled on upload (`AraÃ±a` → `Araña`) | [fdm-monster#5651](https://github.com/fdm-monster/fdm-monster/pull/5651) |
| Download button in File Storage (keeps the original file name) | [fdm-monster#5652](https://github.com/fdm-monster/fdm-monster/pull/5652), [client-next#1988](https://github.com/fdm-monster/fdm-monster-client-next/pull/1988) |
| Print queue and Print Jobs page: thumbnails, filament colors and types, estimated time and grams; jobs not started from File Storage are matched to a stored file by name | [fdm-monster#5656](https://github.com/fdm-monster/fdm-monster/pull/5656), [client-next#1990](https://github.com/fdm-monster/fdm-monster-client-next/pull/1990) |
| Snapmaker U1: choose the tool head of every filament before printing from the queue (suggested by material and color, sent with the U1 tool map) | [fdm-monster#5657](https://github.com/fdm-monster/fdm-monster/pull/5657), [client-next#1991](https://github.com/fdm-monster/fdm-monster-client-next/pull/1991) |
| Submitting from the queue is refused while the printer is printing; the U1 job is never sent without its tool map | [fdm-monster#5654](https://github.com/fdm-monster/fdm-monster/pull/5654) |
| Moonraker printers are only shown as disconnected after 3 failed status queries in a row (the U1 stops answering during its start calibration) | [fdm-monster#5653](https://github.com/fdm-monster/fdm-monster/pull/5653) |
| Virtual folders in File Storage (create, rename, move, upload into a folder) and a faster file list | [fdm-monster#5655](https://github.com/fdm-monster/fdm-monster/pull/5655), [client-next#1989](https://github.com/fdm-monster/fdm-monster-client-next/pull/1989) (continues [#4860](https://github.com/fdm-monster/fdm-monster/issues/4860)) |
| Copies of a queued job: "Add a copy" button in the queue and a copies field when queueing a file | [fdm-monster#5658](https://github.com/fdm-monster/fdm-monster/pull/5658), [client-next#1992](https://github.com/fdm-monster/fdm-monster-client-next/pull/1992) |
| 3MF projects without sliced G-code are flagged in File Storage ("Not sliced") and refused when printing, with a clear message | Pending |
| OctoPrint printers with the OctoPrint-Spoolman plugin: before printing from the queue, the filaments of the file are compared with the spool selected in every tool (missing spool, other material or color, not enough filament left). Only a check, the file is never changed | Pending |
| File Storage shows the slicer a file comes from (PrusaSlicer, Snapmaker Orca, OrcaSlicer, ...) with its version, instead of the OctoPrint logo for every G-code | Pending |
| Settings → Filament: when to show the filament dialog before printing from the queue (always, only with warnings, never), color tolerance, filament margin in grams, comparing the material, and blocking printing while there are warnings | Pending |
| Snapmaker U1: warning before printing when the printer's auto replenish ignores the color and another loaded head of the same type has a different color (on runout the U1 would continue with it) | Pending |
| Files sent from PrusaSlicer to a folder (`Folder/file.gcode`) are stored in that virtual folder | Pending |
| Print queue page: the copies of a file are one row (count and positions), the tab is kept in the address (`/queue`), and sending a queued job preselects its printer; the queue menu lists every printer once | Pending |
| Notification center in the top bar: queued jobs that fail to be sent go back to the queue with the reason; uploads that time out are checked on the printer and started when the file arrived complete; finished, failed, cancelled and paused prints and printers that stop answering are reported | Pending |
| Print queue page can be sorted by position, printer, file name or queued time | Pending |
| File Storage reorganized: one toolbar, filters by slicer, material, printer model and plates, sorting, a selection bar, drag and drop anywhere on the page, and compact cards on phones | Pending |
| Print Jobs page: a timeline view of the next hours of every printer (current print and its queue, when each one gets free, configurable night hours in which nobody sends a job, offline printers with their queue) | Pending |
| The printer tile shows the upload of a queued job with its progress ("Uploading") | Pending |
| Moonraker printers reconnect on their own: a connection closed by the printer is reopened, a failed setup is retried and a silent connection is dropped | Pending |
| File Storage keeps the current folder in the address (`?folder=`); the page query survives the login redirect | Pending |
| OctoPrint: cancelling a print no longer creates a new job (and a "cancelled" notification) on every status message while OctoPrint is still cancelling | Pending |
| Notifications: the same finished, failed or cancelled print of a printer is reported once a minute at most | Pending |
| Phones: a bottom navigation bar (Home, Printers, Queue with its count, Files, More) and a compact top bar with the page title and the printers at a glance | Pending |
| The queue no longer fails with "e.split is not a function" on files whose filament types are stored as a list (Snapmaker Orca) | Pending |
| Moonraker / Klipper printers (Snapmaker U1) no longer look idle while printing: partial status updates kept replacing the print state and file name | Pending |
| Moonraker printers send the slicer estimate of the printing file, so the time left is right from the start of a print | Pending |
| Queue timeline: the time left of a print uses the slicer estimate instead of OctoPrint's guess, which keeps climbing without a G-code analysis; the queue count refreshes right after sending or removing a job | Pending |
| Settings → Account: clock format (automatic, 12-hour or 24-hour) and language, saved per user so they follow the user to every device | Pending |
| Print jobs are closed when they end: finished, failed and cancelled prints of Moonraker / Klipper printers (Snapmaker U1) and of OctoPrint (its print events) no longer stay "printing"; a job sent from the queue closes older jobs of that printer left printing | Pending |
| Print Jobs timeline also shows the past (12 h to 7 days): every print colored by its result, a summary of printed and idle hours, the details of a print against the slicer estimate, and "Print again" to queue the same file | Pending |
| The queue dialog keeps its buttons visible with many printers and has a printer search | Pending |
| Uploading a file whose name already exists replaces it, like OctoPrint: names are unique per folder, so PrusaSlicer no longer gets "409 already exists" when sending a file again or when the same name is in another folder; queued and past jobs move to the new file | Pending |
| Lighter on the server: the state messages printers send several times per second no longer reprocess the print job and its thumbnail every time (fork.12 and fork.13 kept the server at 100 % CPU with Klipper printers printing); an edited Moonraker printer reconnects instead of staying silent until a restart | Pending |
| Printers have a "Machine model" (suggested from the printer models of the stored files), shown in the printer list and the queue dialog; when queueing, each printer is marked "Matches" or "File for <model>" when the file was sliced for another machine | Pending |

## Usage

Same as the official image, only the image name changes:

```yaml
services:
  fdm-monster:
    image: chepecarlos/fdm-monster:2.1.1-fork.15   # instead of fdmmonster/fdm-monster:2.1.1
    restart: unless-stopped
    ports:
      - "4000:4000"
    volumes:
      - fdm-monster-media:/app/media
      - fdm-monster-database:/app/database

volumes:
  fdm-monster-media:
  fdm-monster-database:
```

Available for `linux/amd64` and `linux/arm64`.

After switching, re-analyze your files (the *analyze* button per file) to get colors, corrected
filament usage and thumbnails for files uploaded before.

Differences with the official image:

- The client is baked into the image and copied to `media/client-dist` on every start. Don't use
  *Settings → Software Upgrade* to install a client release: it would replace the fork's client with the
  official one (restarting the container restores it).
- pm2 stdout is not copied to `media/logs/pm2.log` (it grew without limits); the app's daily logs in
  `media/logs/` and `pm2.error.log` are unchanged.

## Going back to the official image

1. Back up `media` and `database`.
2. Switch the image back to `fdmmonster/fdm-monster:<version>`.
3. Delete `media/client-dist`, so the official client is downloaded again.

The database keeps one extra nullable column (`user.language`) and a migration entry; the official
image ignores both. Folder markers (small `.json` files in `media/files/gcode/`) are not shown as files
by the official image; files keep their folder in their metadata but appear in a single list.
