# Koprik

**Send big files straight from your computer to someone else's. No cloud drive, no size limit, no "upload first, then they download".**

*Ko'prik* means "bridge" in Uzbek.

![Koprik: a chat with a client, with EXR plates downloading straight from their computer](docs/chat.png)

## Why

Sending a 100 GB render through Google Drive or Yandex Disk means paying for 100 GB of storage, uploading all of it, waiting, and only then can the other person start downloading. Koprik skips the middleman:

- **Direct.** The other person downloads from your computer, peer to peer. They start receiving data the moment you share.
- **Nothing is copied.** A Koprik folder is *virtual*: it only points at files and folders where they already are on your disk. Add a 2 TB project folder and nothing moves.
- **Private.** Only people you've added by key can connect, and everything is end-to-end encrypted.
- **Free and open source** (MIT).

## Support Koprik

Koprik is free and will stay free, with no ads and no paid features. But a few things around it cost money every year, and that's what support pays for:

- **Apple Developer membership: $99 a year.** Without it, macOS blocks Koprik on first launch ("Apple could not verify…") and Koprik can't update itself on Macs.
- **A Windows code-signing certificate: about $130–300 a year.** Without it, Windows shows "Windows protected your PC" and names the publisher as "Unknown". Many clients stop right there.
- **Later, an always-online relay:** a small server that keeps your shared folders available while your computer is off, and connects people whose office networks block direct connections. Servers cost money every month.

If Koprik saves you a cloud subscription or a long upload, you can support it on Boosty:

**[boosty.to/unsubdivide](https://boosty.to/unsubdivide)**

Reporting bugs, suggesting features and telling other people about Koprik helps just as much.

## Screenshots

| | |
|---|---|
| ![Frosted panels over the Pixel sky background](docs/chat-sky.png) | ![Browsing a shared folder: a 48-frame EXR sequence shown as one row with a preview](docs/browse.png) |
| Pixel sky background with frosted panels | An EXR sequence in a shared folder, with a preview made on the owner's computer |
| ![Downloads manager](docs/downloads.png) | ![The same chat in Russian](docs/chat-ru.png) |
| Downloads manager: resume, open, show in folder | English, Russian and Uzbek |

## How it works

```
 You                                              Your colleague
 ┌───────────────────────────┐                   ┌───────────────────────────┐
 │ Koprik folder "SH010"     │                   │ Contacts                  │
 │   → D:\renders\SH010_comp │   encrypted P2P   │   ● You                   │
 │   → E:\plates\A001.mov    │ ◄───────────────► │     └ SH010  [Download]   │
 │ Shared with: ☑ colleague  │  (direct, no      │                           │
 └───────────────────────────┘   server stores   └───────────────────────────┘
                                 your files)
```

1. **Keys.** Each install has its own key (like `a1ydgq48rcx5…`). Send yours to a colleague. Either of you adds the other; the other one sees a request and clicks **Accept**.
2. **Folders.** Create a folder in Koprik, drop files or whole folders onto it, tick who can see it.
3. **Download.** Your colleague sees your shared folders, browses into them, and downloads a single file, an image sequence, or everything.

Under the hood Koprik uses [Hyperswarm](https://github.com/holepunchto/hyperswarm), the same family of tech as BitTorrent: a distributed hash table (DHT) for finding each other with no central server, plus UDP hole punching to get through home routers. Connections use the Noise protocol, so every byte is encrypted and authenticated.

## Features

**Working with clients**
- **A chat for each contact**: send files like messages (attach button or drag & drop), with type-coloured names, previews and a download button that turns into a progress ring and then **Open**
- **Right panel**: Shared (everything between you two), Transfers (live), Downloads (manager with filters, open, show in folder, remove)
- **Invite codes per folder**: send `koprik:…:…` to a client, they paste it and see only that folder. One person or many, code expiry, delete any time, see who used it
- **Access with an end date**: give a client a folder for 1 day, 1 week, 30 days…; it disappears for them on time
- **Delivery receipts**: "Client downloaded SH010 · 54 files · 206 MB" appears in the chat
- **Chat**: messages go directly between computers; written offline, delivered when you're both online (✓ sent, ✓✓ delivered)
- **Right-click a message**: copy, edit or delete. For 5 minutes after sending, edits and deletes change the message for both sides; after that you can only delete it for yourself
- **Stop sending**: sent the wrong file? Right-click it (or use Stop in Transfers): their download stops at once and the file disappears for them
- **Paste to send**: Ctrl+V in a chat sends copied files, or a screenshot straight from the clipboard (Snipping Tool, Print Screen)
- **Notes** on folders ("Final comp v3, approved")
- **Drop files on a contact** to send them: a new folder is made and shared with just that person
- **Notifications**: desktop pop-ups plus a Notifications page with the full history
- **Phone access on your Wi-Fi**: open the Phone page, scan the QR code, and exchange files with a phone through its browser, no app needed. Off by default; each phone needs a one-time code or your approval, sees only what you put there, and interrupted uploads continue. These local transfers use plain HTTP, so turn it on only on networks you trust
- **Languages**: English, Russian and Uzbek (Settings → Language)
- **Runs in the background**: closing the window keeps Koprik in the tray near the clock, so transfers keep going. Quit from the tray icon. Optional: start with Windows (starts quietly in the tray)
- **Automatic updates** from GitHub Releases: checked on launch and every few hours, downloaded in the background, installed when you close Koprik or on "Restart and update". Can be turned off in Settings
- **Analytics**: sent/received per contact, per day (last 30 days), this month, all time

**Files**
- Virtual folders that reference files in place (nothing is copied), sub-folders, per-contact sharing
- **Previews made by the owner**: a 100 MB EXR is turned into a ~20 KB preview on the owner's computer, so nobody downloads the whole file just to see it. EXR is decoded in a background thread; photos and video use the system's own thumbnails
- **Image sequences** (`shot.1001.exr` … `shot.1240.exr`) shown as one row with missing-frame detection
- **Resumable like torrents**: pause/resume, continue after a dropped connection, a restart, or even after removing the download from the list (partial data is kept unless you choose "Remove and delete data")
- **Download any time**: if the other person is offline, the download waits and starts by itself when they're back
- Dead connections (sleeping laptop, Wi-Fi change) are detected and reconnected automatically
- **Only what changed**: downloading a folder again skips files you already have
- **Speed limits** for upload and download
- Profile photo, solid / pixel-sky / custom background, resizable panels, native Windows window buttons, Windows 11 corner sizes (8 px panels, 4 px controls)

**Safety**
- Only contacts (or people with a valid invite) get in; strangers can only ask
- **Keys are not handed out by the chat**: someone who joined by invite has to ask for your key, and can copy it only after you agree, so client keys can't leak through a shared screen or a careless copy
- End-to-end encrypted (Noise protocol); real disk paths are never sent; `../` escapes are rejected

## Install

**From a release:** download the installer for your system from the Releases page.

- **Windows:** `Koprik-Setup-x.y.z.exe` installs into Program Files with desktop and Start menu shortcuts, and updates itself. `Koprik-x.y.z-portable.exe` runs without installing, but it can't update itself (it tells you when a new version is out).
- **macOS:** `Koprik-x.y.z-mac-arm64.dmg` for Apple Silicon (M1 and newer), `Koprik-x.y.z-mac-x64.dmg` for Intel Macs. Koprik tells you when a new version is out.
- **Linux:** `.AppImage` (updates itself) or `.deb`.

**First launch on a Mac.** Koprik doesn't have a paid Apple developer signature yet, so macOS blocks it the first time ("Apple could not verify…"). Drag Koprik to Applications, try to open it once, then go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**. You only do this once. If you prefer Terminal: `xattr -dr com.apple.quarantine /Applications/Koprik.app`

**From source** (needs [Node.js](https://nodejs.org) 20 or newer):

```bash
npm install
npm start
```

### Try it on one computer

Open a second, independent copy with its own key:

```bash
npm start              # window 1
npm run start:second   # window 2 (separate identity and download folder)
```

Copy the key from one window, add it in the other, accept, share a folder, download.

## Build installers

```bash
npm run dist:win     # on Windows
npm run dist:mac     # on macOS
npm run dist:linux   # on Linux
```

Output goes to `dist/`.

### Releasing an update

1. Bump `version` in `package.json` (for example `0.6.1`).
2. Commit, then push a tag: `git tag v0.6.1 && git push --tags`.
3. `.github/workflows/release.yml` tests the code, builds Windows, macOS and Linux, and uploads everything (including `latest.yml`, which installed copies read to find updates) to a **draft** release.
4. Write the release notes on GitHub and press **Publish**. Installed copies pick it up on their next check; drafts are never offered.

The update source is set by `repository` and `build.publish` (`owner` / `repo`) in `package.json`. If you fork Koprik, change both to your own repository.

Builds are not signed with paid certificates yet, so Windows SmartScreen and macOS Gatekeeper warn on first launch (see **First launch on a Mac** above).

## Things to know

- **Both apps must be running** for a transfer to happen. If someone goes offline, the transfer waits and resumes when they're back.
- **Your upload speed is the limit.** Home connections often upload much slower than they download.
- **Strict networks.** Hole punching works on most home and office routers. If *both* sides are behind very strict NATs (some mobile carriers, carrier-grade NAT), a direct connection may not be possible. A relay option is on the roadmap.
- Symbolic links inside shared folders are skipped, so a share can't point outside itself.

## Roadmap ideas

- [ ] Tray icon: keep sharing with the window closed, start with the system
- [ ] Auto-sync folders: new files from a contact download automatically
- [ ] Request files from a client ("upload here" folder)
- [ ] Download from several people at once when they have the same files (BitTorrent-style swarming)
- [ ] Speed-limit schedule (e.g. full speed only at night)
- [ ] Optional relay for impossible networks
- [ ] Team rooms: one shared key for a whole project group
- [ ] Optional content hashing and verification
- [ ] Blender / Nuke / After Effects add-ons that drop renders straight into a shared folder
- [ ] Translations (Uzbek, Russian, …)

## Project layout

```
src/
  engine/          Networking and file logic (plain Node, no Electron)
    index.js       Identity, contacts, invites, chat, activity, stats, protocol, public API
    library.js     Virtual folders, sharing + expiry, notes, path safety
    thumbs.js      Preview cache; thumb-worker.mjs decodes EXR off the main thread
    transfers.js   Download queue (resume, skip-unchanged) and uploads
    protocol.js    Wire format: length-prefixed JSON + binary data frames
    store.js       Small JSON file storage
  main.js          Electron main process
  preload.js       Safe bridge between UI and engine
  renderer/        UI (plain HTML/CSS/JS)
test/e2e.js        Two-peer end-to-end test on a private local DHT
test/features.js   Invites, expiry, chat, receipts, stats, previews, speed limits
dev/bridge.js      Run two engines and open the UI in a normal browser
```

App data (key, contacts, folders, transfer queue) lives in the system's app-data folder, under `Koprik/data`. **`identity.json` is your private key: don't share that file.** Share the key shown in the app.

## Development

```bash
npm test            # both test suites
npm run dev:bridge  # two engines + UI at http://localhost:5199/?p=a and ?p=b
```

Contributions welcome. Open an issue first for bigger changes.

## License

MIT
