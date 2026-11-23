<p align="center">
  <img src="assets/icon.png" width="128" alt="myFile icon">
</p>

<h1 align="center">myFile</h1>

<p align="center">
  Photo metadata, folder dates and exact clones, in one Mac app.<br>
  Built on your Mac from this folder. Delete the folder and it's all gone.
</p>

![Overview](docs/screenshots/overview.png)

## What it does

### EXIF

- **Show**: drop photos or videos to see them on the left and everything about them on the right: date taken (with time zone), created and modified dates, camera, lens and exposure, GPS location (one click opens Apple Maps), and every metadata tag, grouped and searchable. HEIC, RAW, TIFF and other formats are previewed too.
- **Modify › Copy from a reference**: drop one reference file and any number of target files or folders. Choose EXIF date and time (with sub-seconds and time zone), GPS location, and camera/lens details with separate checkboxes. It works across types: a photo can be the reference for a video and the other way round. Created and Modified have independent checkboxes: each selected file-system timestamp follows the reference's EXIF date; unchecked timestamps stay unchanged, including when copying all metadata.
- **Modify › Use each file's own date**: drop one file, multiple loose photos and videos, folders, or a mixture. Folders are searched recursively and overlapping selections are listed once. Every file gets the same detailed editor: media preview, precise current → new dates, time zone, “Everything follows” EXIF/Created/Modified, and “Change just one”. Use Previous/Next to review without saving, or Save & next / Skip to work through the queue; each file keeps its own choices. Files whose dates already agree and files without an EXIF date are included. Photos without a stored zone wait for you to choose it in place. Folder dates are preserved, and Undo all restores the whole review session.

The **Clear** button removes loaded files and results while keeping the current tab and options. Date-review folder scans show per-file completion, files per second and only the files currently being read, with concurrency controlled by Settings. Unreadable files or folders are listed with their paths and reasons.

The date editor fits the window: Save / Save & next stays visible, while the date cards and file queue scroll independently. A compact input bar shows **Manage inputs** for removing/revealing selections and **Add more** for adding them. Time-zone cards, change summaries and batch actions start expanded; you can collapse them individually.

Drop areas are moderately larger across EXIF, Folder and Sync, including after inputs are loaded. Each drop card is limited to 600 pixels wide and keeps its normal height instead of filling the workspace. Long input lists scroll within their cards.

Adding or removing files in the date editor reuses the existing folder scan, metadata, per-file choices and review history. Only newly included files are read. Use **Scan again** to refresh folder contents and metadata from disk.

Date review sessions auto-save in the app's data folder; **Save session** also saves immediately. Reopen Modify to resume loaded paths, unsaved per-file choices, skipped/saved states, position, tab and filters. Resume reads current metadata from disk, returning externally changed files to review. Clear forgets the saved review, while History and its Undo information remain. Search names or paths, and filter photos, videos, unknown zones, missing dates, matching dates or failed saves. Navigation and bulk actions follow the visible filtered queue. Bulk actions explicitly warn that their common policy overrides unsaved individual date and time-zone choices.

Changes are journaled before writing. Cancelling date/metadata writes preserves recovery for completed or interrupted changes, and restores protected folder dates. A partially failed or cancelled Undo keeps its remaining snapshots and offers **Retry remaining** in History instead of forgetting them. Folder Modify rechecks the reference and every selected target before its first write; changed structure, dates or metadata require a new Check.

UTC offsets must have valid minutes and fall between −14:00 and +14:00. City time zones cannot silently normalize a nonexistent spring time or pick one occurrence of a repeated fall time: choose the intended fixed UTC offset when prompted.

You always see a table of *current → new* values before anything is written, and changes can be undone from History. The one exception is the advanced *Copy every metadata tag* option, which says so.

![EXIF Show](docs/screenshots/exif-show.png)

### Folder

- **Compare**: drop two folders to see what's only in A, only in B, changed, identical, and identical but with different dates, plus a breakdown by file type. Contents are compared byte by byte where it matters, or choose Smart, Every byte, Size only, or Custom, where Settings lets you tick exactly what must match (size, dates, EXIF dates, GPS, other metadata, contents) without reading every byte. Export the result as an HTML report.
- **Modify**: drop a reference (a folder, or an HTML index from Generate HTML) and one or more target folders. myFile first checks that each target has exactly the same names and nesting. Dates and EXIF aren't part of that check, because they're what gets fixed. Then it sets the created and modified dates of every file and folder, and the EXIF dates inside photos and videos, to the reference's values. Targets that don't match are never touched.
- **Generate HTML**: saves a folder's whole tree, with created, modified and EXIF dates, as one self-contained web page with search, sorting and the oldest/newest items. The page carries its data, so it works as a **reference for Folder › Modify**: you can restore the dates onto a copy of the folder later, even after the original is gone. HTML files made by the older `file_directory.py` script work as references too.

![Folder Compare](docs/screenshots/folder-compare.png)

### FileSync

One reference folder, one or more targets. Each target becomes an **exact clone**: same files, same bytes (so the same EXIF), same created and modified dates.

- **Direct clone**: every target gets everything. With one target this is the only option.
- **Split clone**: the reference's top-level folders are shared out across the targets, each one kept whole, so together the targets hold one copy. Items already on a target stay there; you can move any item to another target from a drop-down.
- **Clone all** or **Choose items**: pick exactly which folders and files to include.
- Mirror mode (optional) removes what the reference doesn't have. Anything replaced or removed goes to the Trash, or is deleted if you choose.
- At the end, a **space report** shows how much extra room each drive now uses, with before and after bars, and every target is re-checked against the reference.

![FileSync plan](docs/screenshots/filesync-plan.png)

#### Made for external SSDs (Samsung T7, T9 and similar)

- **Knows the drive.** Each target shows its model, format (exFAT, APFS, Mac OS Extended, FAT32), connection and whether it's an SSD.
- **No `._` clutter.** A new T7 or T9 is formatted exFAT, which can't store Finder tags and other extended attributes. macOS would quietly add a hidden `._` file next to every copy, each taking a full disk block. myFile copies without them (you can turn this off).
- **Format limits handled up front.** Files over 4 GB on FAT32 drives are flagged before copying. Names that exFAT can't store (`? * : " < > |`) are pointed out, as are names that differ only in upper/lower case. NTFS drives, which macOS can read but not write, are refused with an explanation. Time comparisons respect each format's precision (10 ms on exFAT, 2 s on FAT32).
- **Unplug-safe.** Files are copied under a temporary name and only renamed when complete, and each file gets its date immediately. If the drive is pulled out, myFile stops with a clear message. The next run cleans up the half-copied file and carries on where it left off.
- **Fast on SSDs, gentle on hard disks.** Several files at a time on SSDs, one at a time on spinning disks. Copies within the same APFS disk are clones that take no extra space.
- **Your Mac stays awake** during a sync, and **Eject** buttons appear when it's done.
- **The drive's own system folders** (`.Spotlight-V100`, `.fseventsd`, `.Trashes` …) are never touched, even in mirror mode.

![FileSync report](docs/screenshots/filesync-report.png)

### History

Every change is listed in History. Date and EXIF changes from EXIF › Modify and Folder › Modify have an **Undo** button that puts the old values back.

## Install

You need a Mac with macOS 12 (Monterey) or newer, Apple silicon or Intel, and an internet connection for the first install. No Xcode, Homebrew or admin password.

1. Download this repository: **Code › Download ZIP** on GitHub, then double-click the ZIP. (Or `git clone` it.)
2. Open **Terminal**, type `bash ` (with a space), drag **install.sh** from the folder into the Terminal window, and press Return.

   Or, if you're already in the folder:

   ```sh
   bash install.sh
   ```

3. Wait a few minutes. The installer downloads Node.js (checksum-verified), Electron and ExifTool *into this folder*, builds **myFile.app** next to `install.sh`, and opens it.

From then on, open **myFile.app** from the folder like any app. You can drag it into the Dock. Keep the app in its folder: that's where it keeps its settings and history.

Why build on your Mac instead of downloading a ready-made app? macOS blocks apps downloaded from the internet unless they're notarized by Apple. An app built locally from these files is yours, so it opens normally. The installer also signs it (ad hoc, no Apple account involved), which Apple silicon Macs require.

The first time myFile opens a file on your Desktop, in Documents or Downloads, or on an external drive, macOS asks for permission. That's normal.

**Updating:** use **Check for updates** in myFile. If your older copy asks for Apple Command Line Tools, quit it, download the latest ZIP, and copy `.runtime/appdata` into the extracted folder before running `bash install.sh` there. This keeps your settings and history. Future updates work inside the app. `bash install.sh --rebuild` rebuilds from the local source folder.

## Nothing left behind

Everything myFile uses lives in its folder:

| What | Where |
| --- | --- |
| Node.js (only used to install and build) | `.runtime/node/` |
| Electron and ExifTool | `node_modules/` |
| The app | `myFile.app` |
| Settings, history, previews, Chromium's data | `.runtime/appdata/` |

The installer points npm's cache, Electron's download cache and temporary files into `.runtime/` too, and removes the downloads when it finishes. It installs nothing system-wide and touches nothing in your home folder.

macOS itself keeps a few notes about every app you run: window-restore state, a preferences file the open/save panels write, and some caches in `~/Library`. **myFile removes these each time it quits.** So deleting the folder is enough to remove myFile completely.

For a guaranteed clean removal, including the privacy permissions you granted and macOS's app registry entry, run:

```sh
bash uninstall.sh                 # clean up macOS's records, then delete the folder
bash uninstall.sh --keep-source   # same, but keep the source to rebuild later
```

The folder takes about 500 MB after installing (Electron is most of it). The app inside it is an APFS clone of the Electron runtime, so it uses no extra disk space.

## Good to know

- **Language and clock.** Settings › Appearance offers English or 简体中文 and 24-hour or 12-hour times (AM/PM in English, 上午/下午 in Chinese). Both preferences apply immediately, persist after reopening, and are included in exported HTML reports. Display choices leave metadata, timestamps and UTC offsets unchanged.
- **Time zones.** Show and Modify display dates in the file's stored zone, or a zone you explicitly choose. The current Mac's time zone never changes the displayed file dates. QuickTime integer timestamps store a UTC moment, not an original local offset: they display in UTC throughout the app and metadata list. Apple's `Keys:CreationDate` and photo OffsetTime tags preserve genuine stored offsets. Dates show numeric UTC offsets without inferred city names or seasonal labels. Unzoned photo dates are never interpreted using the Mac's zone; choose/save their zone before setting file dates or converting them to video timestamps. File-system-only screens, History and HTML reports use explicit UTC dates. Inspecting dates does not rewrite the file.
- **Creation dates** (Finder's "Created") are set through macOS's own Foundation framework, so Apple's developer tools (`SetFile`) aren't needed.
- **Precision.** By default dates within one second of each other count as the same, which is what Finder shows. Settings › Comparing switches to exact matching, or two seconds for FAT32 drives. New dates are always written exactly.
- **System files** such as `.DS_Store`, `._*` and `Thumbs.db` are ignored everywhere unless you turn on *Include system files*.
- **EXIF edits keep the file's identity**: myFile writes inside the existing file, so Finder tags, comments and the creation date survive.

## For developers

```sh
bash install.sh --no-open   # set up Node, Electron and ExifTool in the folder
bash scripts/dev.sh         # run from source (DevTools available)
bash scripts/dev.sh --test  # run the test suite
```

- `src/main/`: Electron main process. `handlers.js` lists every operation; `features/` holds EXIF, Folder and FileSync; `lib/` holds ExifTool (persistent `-stay_open` processes), file dates, scanning, drive detection and copying.
- `src/renderer/`: the interface (plain JavaScript, no build step).
- `src/shared/`: display-only clock formatting and Chinese messages, shared by the renderer, native menus and self-contained HTML reports. Canonical dates and user data stay separate from translated display text.
- `scripts/build-app.mjs`: assembles `myFile.app` from the Electron runtime: renames the app and its helpers, edits `Info.plist`, adds the code, ExifTool and icon, and signs it ad hoc.
- `test/`: Node test suite (`node --test test/*.test.js`) with real ExifTool runs. `test/harness/server.js` serves the real interface in a browser, wired to the real backend, for UI work without Electron.
- `test/exif-modify-ui.test.js`: browser regressions for the detailed Modify editor, mixed selections, folder recursion, navigation, save/undo and stale scans. Runs when Playwright (or `playwright-core`) and Chromium are available; otherwise skips with a reason. `MYFILE_TEST_CHROMIUM` can select a browser executable.

## Credits

[ExifTool](https://exiftool.org) by Phil Harvey reads and writes the metadata. [Electron](https://www.electronjs.org) runs the app.


**One file at a time:** EXIF › Modify › *Use each file's own date* uses one shared detailed editor for a single file, loose files and folders. A single loose file stays open after Save with its Undo button; a multi-file or folder session adds navigation, Save & next, Skip and Undo all. Folder review is included here; there is no separate Batch Modify screen.

**Updating:** myFile checks GitHub in the background on launch and prompts only when an update is available. You can also check manually in Settings › About › *Check for updates*. If you installed from a ZIP or your Mac has no working Git, **Update and restart** downloads an official GitHub archive and builds it in a temporary folder. The new app replaces the previous one at the same path after a successful build. Git checkouts with working Git can still sync `main`, preserve divergent commits on a backup branch, and require uncommitted edits to be committed or stashed. Settings and history stay in `.runtime/`. If a rebuild fails, a message points to `.runtime/update.log`.

**Recovering an older updater after “Diverging branches can't be fast-forwarded”:** quit myFile, open Terminal in its repository folder and run the following. This preserves your current commits on a backup branch, refuses uncommitted source edits, and rebuilds the app with the repaired updater. If any command fails, stop and resolve that error before continuing.

```sh
git diff --quiet && git diff --cached --quiet && \
git fetch origin main && \
git branch "myfile-before-update-$(date +%Y%m%d-%H%M%S)" HEAD && \
git checkout main && \
git reset --keep origin/main && \
bash install.sh
```
