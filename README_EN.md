# 涂鸦zcode

[中文](README.md)

Brings [ZCode](https://github.com/zai-org/ZCode) (the desktop AI coding agent) onto Android phones to run locally, in full.

- The server and the agent run inside the app's own process (Node 24 cross-compiled for arm64); the model connects directly to each vendor's API, with no relay server in between.
- The UI is **native** Kotlin / Jetpack Compose, not a WebView shell.
- No root, no Termux / proot, no developer mode needed.
- Portrait layout: the first bar at the top holds six entries and the second bar holds the sub-options of the current page; the system status bar stays visible — no full-screen mode.

Package name `com.tangzhuo.zcode.android`, app name "涂鸦zcode". MIT license.

> This repository is the phone line. There is also a square-screen line (3.5-inch square-screen phones) with the package name `com.tangzhuo.zcode`.
> The two can be installed on the same phone; their data is not shared.

## Capabilities

**AI agent**
- Hand out tasks in conversation, with streaming output, tool calls, interruption and follow-up questions, queued messages, plan mode, subagents, workflows, skills, plugins, and MCP.
- Bring your own model: your own API key (OpenAI-compatible / Anthropic, etc.), or sign in to the official account.

**Getting work done on the phone**
- Commands: the two-hundred-odd commands that come with the system's toybox, plus the bundled `node`, `rg`, `bash`, `patch`, `make`, `tree`, `zip`, `xz`, `jq`, and `7zz` (7-Zip; compresses and extracts 7z / zip and others, and extracts rar / zstd as well).
- Command-line tools: install **official Linux builds** on demand under "Settings → CLI"; once installed, just type the name in a command. Seven of them: `libtv` (LibTV canvas and generation), `Python（外置）` (external Python: CPython 3.13 + pip, packages installed per project), `ffmpeg` (9.1; covers what the built-in media tools can't do — lossless quick cuts / MP3 / GIF / MKV / soft subtitle tracks / 4K / speed changes without pitch shift), `curl` (7.74.0; uploads, resumable transfers, cookies, viewing response headers; when it isn't installed or is switched off, `curl` in commands falls back to the system one), `Rust（外置）` (external Rust: 1.100.1, `rustc` / `cargo` / the standard library, about 500 MB, recommended for phones with 12 GB of RAM or more; programs compiled with it can run directly in the current workspace), `JDK（外置）` (external JDK: the full OpenJDK 21.0.13.1 LTS, Temurin / Adoptium; about 196 MB to download and about 346 MB installed, recommended for phones with 12 GB of RAM or more; the entry point `jdk` is java, plus `jdk-javac` / `jdk-jar` / `jdk-javap` / `jdk-javadoc` / `jdk-jmod` / `jdk-jlink` / `jdk-keytool` / `jdk-jshell`; it **coexists with the project-level JDK 17 and does not take over `java` / `javac`** — the project-level one keeps handling Gradle and `zc build` as before; programs compiled with it and images produced by jlink can run in the current workspace), and `Dart（外置）` (external Dart: 3.13.7, the official Dart SDK; about 226 MB to download and about 644 MB installed, recommended for phones with 12 GB of RAM or more; the only entry point is `dart`, with subcommands `dart run / compile / pub / analyze / test`; executables compiled with it can run directly in the current workspace). Each tool has its own switch; Python and ffmpeg overlap with the built-in tools and JDK with the project-level JDK 17, so those three have two modes, "As needed" / "Heavy jobs first"; Dart doesn't overlap with any built-in tool, so it only has a switch and no modes. The programs live in the app's private directory, and login credentials can only be read by each tool's own process; installing, removing, and switching them on or off is yours to do in Settings — the model can only list and run them.
- Terminal: switched on in Settings, off by default; every command line passes through the guardrail first.
- Python: built-in CPython 3.13 (Chaquopy) with numpy, pandas (data analysis), openpyxl, python-dateutil, requests, PyYAML, black, isort, and Pillow; asyncio fully works.
- Python extensions (project-level, installed on demand, cleanable): `py-data` for plotting (matplotlib, PNG / SVG / PDF); `py-pdf` for PDF; `py-office` for reading and writing Office files (lxml / python-docx / python-pptx / XlsxWriter); `py-db` for databases (pure-Python drivers).
- Go: the whole toolchain is included (`go`, `gofmt`, cross-compilation, `go vet`). Compiled programs can't run directly on the phone, so `go-run` / `go-test` compile the program to wasm and run it on Node's WASI.
- C / C++: TinyCC (`cc` / `tcc`) and GNU GCC 16.2 (`gcc` / `g++`) are included; the shared libraries they build are run with `zc-run`.
- Java / Kotlin / Gradle: the JDK, kotlinc, and Gradle are project-level dependencies, downloaded automatically the first time they are used.
- Frontend: pnpm is built in and can install pure-JS npm packages; `vite build`, `vitest`, and `tsc` all run.
- Git: real git commands (2.56.1, shipped with the package). clone / commit / push / pull / branches / merge / rebase / stash / submodules / tags all work, over http and https (no ssh).
- Documents: `read_document` reads docx / xlsx / pptx / pdf / rtf / odt / epub; writes Word / Excel / PPT (`docx` and `pptxgenjs` are bundled; Excel via openpyxl or pandas); written files can be self-checked (`docx_lint` / `xlsx_lint` / `pptx_lint`) and any page can be shown to the model (`document_screenshot`); Excel formulas can be calculated (`xlsx_calc` only calculates, `xlsx_calc_write` writes the results back into the file and asks for confirmation; only common functions are supported).
- Office to PDF: `document_pdf` converts Word / Excel / PPT / PDF / images to PDF (image-based; the text can't be selected).
- Browser: a built-in browser. The model can open pages, read content, click, type, convert to PDF, and take screenshots (rendered off-screen when the panel isn't shown).
- Viewing files: the "View" panel under the "Files" tab of the project page shows PDF / Word / Excel / PPT; artifacts in the conversation can be opened for preview, shared, or saved to the Downloads folder.
- Images / video / audio / subtitles (15 tools, all processed locally, no network): image format conversion (HEIC / WebP / AVIF), compression, crop / rotate / color / watermark, collages, dominant color; video frame extraction, image sequences into video, trim / concatenate / transcode / compress / speed change / rotate / aspect ratio, output QA; audio extraction, dubbing tracks, mixing, normalization, fade in / fade out, transcoding; transcripts into SRT, subtitle retiming, burning subtitles into the picture. Long tasks can run in the background with progress and cancel; only one heavy job runs at a time, and the memory budget is checked before starting.
- **Building Android apps**: aapt2, javac (project JDK), d8, and apksigner are included; pure Java + XML projects can be built into an APK on the phone and installed, and `.so` files in `jniLibs` can be packed in as well; Kotlin + Compose projects go through the `zc init --gradle` template + `gradle assembleDebug` (the AGP / Kotlin / Compose / SDK skeleton are all project-level dependencies, and Gradle's memory is set automatically from the device budget).
- Wireless debugging: like adb on a computer — pair once under "Settings → Permissions → Remote debugging → Wireless debugging" (enter the other device's IP address, port, and 6-digit pairing code), and the model can use it from then on; only one device at a time. The model uses it to read logs, run commands, push and pull files, and install apps (6 `adbw_*` tools, each step requiring your confirmation); remote commands likewise pass the local command hard limits first. The pairing private key is kept by the app, encrypted with the system keystore and stored in the app's private directory.
- NAS assist: connect to a NAS tool station on the LAN and hand off the heavy work the phone can't handle (large builds, ffmpeg, Chromium).

**Interface**
- Six pages: New task, Workflows, Plugin market, Project list, Settings, Account.
- Three tabs on the project list page: Chat / Preview / Files (separate screens; switching doesn't affect the engine).
- 17 settings sections; light and dark themes.
- UI language: switch between Chinese and English under "Settings → Appearance"; Chinese is the default.
- Consecutive tool calls collapse automatically into one line ("Ran N commands"); tap to expand them one by one.
- Text in the conversation can be partially selected and copied with a long press (assistant replies, user messages, reasoning, tool output, error details); the whole-turn copy button is still there.
- Hook calls are no longer listed one by one in the conversation stream; they are collected into an anchor-shaped button at the bottom of each turn, which opens a floating popup (listing the hooks that actually ran in that turn; the button doesn't appear if there are none).

**How it runs**
- The engine is a foreground service (`specialUse`); a persistent notification shows its status.
- While a task is running it holds a `PARTIAL_WAKE_LOCK`, so the task keeps running after the screen locks.
- It's recommended to turn on the battery optimization exemption under "Settings → Permissions" and to add this device to the vendor's background whitelist.
- File access has guardrails (only the workspace and Download can be read and written), and commands have hard limits (a few classes of catastrophic commands are never executed).

## Requirements

- Android 10 (API 29) or later, arm64
- Build: JDK 21, Android SDK (build-tools 36, platform android-37), Node 24.14; Gradle wrapper included

## Installation

Download the APK from Releases and install it. On first launch the engine package (about 30 MB) is unpacked automatically; it takes a dozen or so seconds.

## Building

```bash
source tools/env.sh

# First time: fetch the upstream ZCode source (not committed to this repository) and install its dependencies
git clone https://github.com/zai-org/ZCode.git upstream/ZCode
(cd upstream/ZCode && pnpm install --frozen-lockfile --ignore-scripts \
  --filter "@zcode/cli..." --filter "@zcode/server..." --filter "@zcode/web...")

# Build only the Android project (uses the existing engine package)
cd android && ./gradlew :app:assembleDebug

# Rebuild the engine package as well
node engine/build-engine.mjs
cd android && ./gradlew :app:assembleDebug

# Unit tests (no phone needed)
cd android && ./gradlew :app:testDebugUnitTest

# Release build (needs your own signing configuration; see app/build.gradle.kts)
tools/build-release.sh --no-engine
```

The native parts (Node, bash, ripgrep, TinyCC / GCC, git, Go, and so on) are carried in the repository and normally don't need to be rebuilt. To rebuild the native programs written in this project, such as the guardrail and the launchers, you need NDK 27.2; run `tools/build-native.sh`. To rebuild git itself, use `tools/build-git.py`.

To install on a device: `tools/dev-cycle.sh --no-engine`. The device is chosen through environment variables:

```bash
export ZCODE_SERIAL_P26=<serial number from adb devices>      # real device
ZCODE_DEVICE=p26 tools/dev-cycle.sh --no-engine
ZCODE_DEVICE=emu-portrait tools/dev-cycle.sh                   # emulator (port 5560)
```

When no serial number is set, the script refuses to run, so that commands never land on another device.

## Repository layout

```
android/          Android project (Kotlin / Compose UI, engine foreground service, built-in Python host)
  prebuilts/      native libraries (Node, ripgrep, bash, aapt2 and dependencies, command-line tools); jars for building Android apps
engine/           engine entry point, preload scripts, packaging scripts, built-in skill docs, document parsing, git, pnpm
tools/            build, install, and test scripts
docs/             development docs (not distributed with the repository)
```

## Changelog

**1.6.9** — External JDK 21 and the external Dart SDK 3.13.7 join "Settings → CLI"; Chinese/English UI (interface layer only); hook calls are no longer listed in the conversation stream; fixed the built-in Python memory watchdog wrongly killing the process; fixed a platform-level problem where external tools in the app process could not accept a single connection; external Python can now run listening servers; one more download mirror for Python / ffmpeg.

- **External JDK 21**: the sixth tool under "Settings → CLI" — the full OpenJDK 21.0.13.1 LTS (Temurin / Adoptium), about 196 MB to download and about 346 MB installed, recommended for phones with 12 GB of RAM or more. It **coexists with the project-level JDK 17 and does not take over `java` / `javac`** (Gradle and `zc build` keep going through the project-level one as before); the main entry point `jdk` is java, and the full toolset is reached through the prefixed entry points `jdk-javac` / `jdk-jar` / `jdk-javap` / `jdk-javadoc` / `jdk-jmod` / `jdk-jlink` / `jdk-keytool` / `jdk-jshell`. UTF-8 locale data is included, so Chinese output and Chinese file names just work; programs compiled with it and images produced by jlink can run in the current workspace; two modes, "As needed" / "Heavy jobs first", defaulting to "As needed".
- **External Dart SDK 3.13.7**: the seventh tool under "Settings → CLI" — the official Dart SDK (Linux arm64 build), about 226 MB to download and about 644 MB installed, recommended for phones with 12 GB of RAM or more. The only entry point is `dart`, with subcommands written as `dart run` / `dart compile` / `dart pub` / `dart analyze` / `dart test`; executables produced by `dart compile exe` can run directly in the current workspace. There is no built-in Dart in the app and it doesn't overlap with any built-in tool, so it only has a switch and no modes. The version is pinned at 3.13.7: from 3.14 on, Dart requires a newer glibc and won't load on the phone.
- **Chinese/English UI** (interface layer only): switch between 中文 and English under "Settings → Appearance → Language"; Chinese is the default, so nothing changes for existing users after upgrading. The skills and tool descriptions the model reads remain in Chinese.
- **Hook calls no longer shown in the conversation stream**: previously every hook call in a turn took its own line; now they are collected into an anchor-shaped button at the bottom of the turn, which opens a floating popup listing the hooks that actually ran in that turn (source, duration, abnormal states). The button doesn't appear when no hook ran in the turn.
- **Fixed the built-in Python memory watchdog**: when the memory reading was unavailable (for example, a script had exhausted its file descriptors and `/proc/self/status` couldn't be read), it was treated as "over the limit" — the running script was killed within 0.5 seconds and the model was told it had "exceeded the memory limit". Now the process is ended only when a reading was obtained and really is over the limit.
- **Fixed external tools in the app process not accepting connections**: Android applies a syscall allowlist to app processes. In Debian 11's glibc, `accept()` issues the old syscall number; after the system blocked it, the shim made the call look successful (what it returned was in fact the number of the listening descriptor itself) — so programs that accept connections through glibc's `accept()` could not accept a single one (the case reproduced on a device is `jshell`; the same goes for any program that relies on it to accept local connections). There is no such allowlist under the debug identity (`run-as`), so tests run there had always passed and the problem went unnoticed. `accept()` now goes through `accept4`; along the way, "syscalls blocked by Android" were changed from false success to honest failure (returned as "unsupported"), so programs take their own error branches.
- **External Python can now run listening servers** (verified with `python -m http.server`): the cause was the shim's `getaddrinfo` not accepting an empty host name (bindings such as `bind(("", port))`, meant to listen on all addresses, always failed with "unknown name"); it now returns the wildcard or loopback address when a binding is requested.
- **Download mirrors**: Python and ffmpeg each get one more GitHub accelerator mirror.

**1.6.8** — External curl and Rust join "Settings → CLI"; Excel formulas can be calculated; text in the conversation can be selected and copied; browser screenshots fixed at the root cause; wireless debugging gains a local-path guardrail; guardrail patches (no longer depend on dlsym).

- **External curl**: curl 7.74.0 from the official Debian 11 packages (downloaded directly from the official Debian archive and mirror sites at install time; uploads, resumable transfers, cookies, viewing response headers); when it isn't installed or is switched off, `curl` in commands falls back to the system one.
- **External Rust**: the official 1.100.1 toolchain (`rustc` / `cargo` / the standard library), about 500 MB installed, recommended for phones with 12 GB of RAM or more; **programs compiled with it run directly in the current workspace** (`cargo run` / `cargo test`, build scripts) with narrower permissions than the installed tool itself; cargo's cache is kept per project under "Project management → Project dependencies".
- **Excel formulas**: `read_document` used to read formula cells as "formula + value" (it read every real Excel file wrong); fixed. Added `xlsx_calc` (calculates only) and `xlsx_calc_write` (writes the results back into the file; asks for confirmation).
- **Selecting and copying text in the conversation**: long-press an assistant reply, a user message, expanded reasoning or tool output, or error details, drag the handles to select part of it, and copy it from the system menu; the whole-turn "Copy" button works as before and no longer includes internal reference instructions.
- **Browser screenshots**: `window()` had always returned an empty result since 1.5.8, and not a single screenshot was captured while the panel was showing (it silently fell back to an off-screen reload); fixed. The result now includes `captureMethod`; off-screen screenshots wait for WebGL pages to draw two frames.
- **Wireless debugging**: the local paths given to `push` / `pull` / `install` are now checked by the file guardrail (previously they were only resolved, so the model could push any readable file on this phone).
- **Guardrail**: the glibc guardrail and shim no longer use `dlsym` (they look up the symbol table themselves); the official rustc no longer hangs and programs that don't link libdl no longer crash; the rules are unchanged.
- **Launcher**: both ways of writing the workspace path are accepted (previously the command-line route silently fell back to the default workspace), and anything invalid is rejected; a tool's own `lib` is added to the library search path; nested launches reserve memory using the smaller value.
- **Fixed along the way**: inside subprocesses started by the model through commands, the file guardrail couldn't write its own block log before; now it can. `build-native.sh --check` now recomputes source hashes (changing native code without rebuilding is caught).
- The built-in skills and MCP tool descriptions were checked against the 1.6.7 / 1.6.8 implementation; the Settings page gets icons for the two new tools.

**1.6.7** — New icons (launcher icon, themed icon layer, persistent notification); CLI rework (external Python 3.13 / ffmpeg 9.1, installation from the Settings page, a switch and two modes per tool, companion skills, narrow permissions, memory protection, public CA certificates).

- **Icons**: the launcher icon is now a colored doodle Z (full-bleed version), plus a themed icon layer and a small white Z for the status bar. Source images and the generation script are in `素材/launcher/`.
- **Installing CLI tools from Settings**: installing, removing, switching on or off, and changing modes are all done by you under "Settings → CLI"; installation is asynchronous and shows downloaded MB / percentage / stage, and the downloaded package is cleaned up automatically afterwards. The model only has `cli_list` and `cli_run`; it has no tools for installing or removing.
- **Two modes**: external Python and ffmpeg each have "As needed (default)" / "Heavy jobs first". The mode only affects whether the model picks the built-in or the external tool and changes no permissions. `libtv` has no built-in counterpart, so it only has a switch.
- **Companion skills**: `cli-libtv` / `cli-python` / `cli-ffmpeg` appear automatically when the tool is installed and switched on, and disappear when it is switched off or uninstalled.
- **Narrower permissions**: external tools can only read and write the current workspace, their own home, and the current project's dependency directory, and **never touch the Downloads folder** (unaffected by the "entire storage" level); subprocesses started by a tool itself get only one extra temporary directory.
- **Memory**: before launch, a 45% background memory budget is checked; under `cli_run`, Python is stopped above 1 GB and ffmpeg above 1.5 GB; ffmpeg is recommended for phones with 12 GB of RAM or more.
- **Fixed along the way**: for existing users, an installed `libtv` stays switched on after the upgrade and its login is kept; external tools now verify certificates properly when networking; the pip cache is off by default, and packages go under "Project management → Project dependencies".

**1.6.6** — Two major features (command-line tools; images, video, audio, and subtitles), plus five long-standing gaps closed in the guardrail.

- **Command-line tools**: "official Linux builds" can be installed and used right in the conversation (the first was `libtv`: operating the LibTV canvas, generating images and videos, downloading artifacts). They work right after installation — write `libtv …` directly in a command, or have the model run it with `cli_run`. The glibc runtime and loader are bundled; programs live in the app's private directory, and each one's "home" (login credentials, caches) is kept in a separate place: **the model cannot read the credentials there**; only that tool's own process can read and write them. Removal and "Clear login" are under "Settings → CLI" (installation isn't done there, and removal isn't in the model's hands either).
- **Images / video / audio / subtitles: 15 tools, all processed locally on the phone, no network**:
  - Images: HEIC / WebP / AVIF conversion, compressing to a target size, crop / rotate / color / filters / watermark, long-image / 3×3 collages, first frame of an animated image, dominant color. Images over 12 megapixels are scaled down first; the result says "original X megapixels, processed at Y megapixels".
  - Video: probing, frame extraction (extracted frames are shown to the model directly), image sequences into video (AI-generated video goes this route), trim / concatenate / transcode / compress to a target size / speed change / rotate / aspect ratio / remove audio track, output QA. Output defaults to 1080p (no 4K); long tasks can run in the background with progress and cancel.
  - Audio: probing, waveform drawing, extracting audio tracks from video, dubbing tracks onto video, trim / concatenate / mix / volume / fade in and out / transcode.
  - Subtitles: transcripts into SRT (segmentation, characters per line, and timing are all computed by the tool), retiming existing subtitles, burning subtitles into the picture (long lines are automatically shrunk or wrapped; not a single character is lost). MP4 can't hold a subtitle track, so for soft subtitles the `.srt` is delivered alongside the finished video.
  - Artifacts appear on artifact cards in the conversation; video and audio play directly when tapped.
- **The Python process memory limit went from 500 MB to 1 GB**, so handling somewhat larger data no longer gets the process killed so easily.
- **Five gaps closed in the guardrail** (all present since earlier versions): environment variables can no longer change the guardrail's own rules (previously, putting a variable in front of a command made it log only, not block); several ways of starting programs are now covered (`execveat`, `posix_spawnp` by name, `system` / `popen`, which could be used to get around it before); symlinks containing ".." can no longer get into protected directories (previously the token in preferences could be read); hard links can no longer be used to link a protected file into the workspace and rewrite it; protected directories can no longer even be listed.
- Fixed: media tools failing to start (the media process couldn't be launched); the command-line tools passing subcommands twice (`libtv status` erroring); failure when dubbing an audio track onto video; failure when making a video from an image sequence; a video with no audio track gaining a silent audio track after trimming.
- More gates in the release checks: the engine inside the package must be the one just built, key files and skills must all be present, and the CLI native libraries must be in the APK; if anything doesn't match, no package is produced (this version was bitten by exactly this kind of problem once).

**1.6.5** — Five new things, plus three fixes for problems that only showed up on real devices.

- **Wireless debugging**: like adb on a computer — pair once under "Settings → Permissions → Remote debugging → Wireless debugging" (enter the IP, port, and 6-digit pairing code shown in the other Android device's "Pair device with pairing code" window), and it works from then on; only one device at a time. The model has 6 `adbw_*` tools (view device, connect, run commands, push files, pull files, install apps), each step requires your confirmation, and remote commands likewise pass the local command hard limits first. The pairing private key is kept by the app, encrypted with the system keystore (in hardware on devices with a secure chip) and stored in the app's private directory; the model can't read it, and neither can `cat` on the command line.
- **Building Android apps on a tablet**: `zc init <name> --gradle` generates a Kotlin + Compose project, and `gradle assembleDebug` builds an APK. The JDK, Kotlin, Gradle, and Android SDK skeleton are all project-level dependencies (downloaded automatically on first use, cleaned up per project under "Settings → Project management"), and Gradle's heap is set automatically from the device's memory budget.
- **Python upgraded to 3.13**, with numpy / pandas / matplotlib / Pillow / lxml all moved to 3.13 builds; it also works on phones with 16 KB memory pages (freetype / libxml2 / libxslt / libgfortran rebuilt).
- **Frontend toolchain**: three Android native modules are allowed through (lightningcss, @tailwindcss/oxide, rolldown), so `vite build` and Tailwind 4 install and build for real on the device.
- **`Session not found` when sending a message after the page has been idle for a long time**: the task currently open in the UI is no longer reclaimed when idle; and if it is reclaimed anyway, sending a message automatically brings it back and sends again instead of just reporting a cold error.

The three fixes (all of which only showed up on real devices):
- The Gradle worker process that actually does the work only got the default 512 MB, so building Kotlin + Compose from scratch ran out of memory at the packaging step — the memory now goes to the right place.
- After the system killed the Python process to reclaim memory, it never came back (it kept reporting "Python process is not running" until the app was restarted) — it is now launched on demand, with a wait of a second or two at most.
- Wireless debugging "paired but can't connect": the pairing window is one-shot, and the port closes once pairing succeeds; also, "Forget" should not have replaced this phone's key (after that, the other phone still had the old one on record and could never connect).

**1.6.4** — The guardrail actually blocks: Python switched to **a subprocess + the native guardrail preloaded at startup** (previously it was loaded later inside the process, after the system libraries, so neither SQLite's ATTACH nor ssl's certificate loading was caught); the native guardrail gained the fortify entry points (`__open_2` / `__openat_2` / `__readlink_chk`) and normalizes `/data/user/0` to `/data/data`; the `sqlite3` command (using Node's built-in SQLite, no size increase) and the `py-db` package group (MySQL / PostgreSQL / Redis); the `py-office` package group (lxml + python-docx + python-pptx); relative paths for `document_screenshot` / `document_pdf` are resolved against the project directory; fixed the page being snapped back to the bottom as soon as the mouse wheel stopped, and waiting for the acknowledgment after sending a message having no time limit and giving no sound on failure.

**1.6.3** — Only outdated statements in the built-in skills were corrected (no functional changes): `git` is no longer nine `git_` tools; `gcc` / `g++` are GNU GCC, not TinyCC; the built-in browser has 13 tools (including `document_pdf`) and plain http is allowed across the board; leftover claims in the document skill such as "can't convert to PDF / no plotting library / can only view the first page"; `zc build` supports `.so` files in `jniLibs`; and the old claim in the NAS skill that "the phone has no JDK / kotlinc". The Capabilities section of the README was corrected to match.

**1.6.2** — Version control switched to **real git commands** (2.56.1, shipped with the package, depending only on system libraries): `clone / commit / push / pull / branch / merge / rebase / stash / submodule / tag` all work, in scripts too; only https repositories are supported (no ssh), and no git-lfs. The old `git_*` tools were retired as a whole (their registrations in old configurations are cleaned up automatically at startup, and old tokens are migrated automatically). Android doesn't allow executing `#!` scripts directly, so git's remote helpers and bundled scripts are handed off through a very small ELF launcher (https goes through the app's own Node; no extra curl / openssl is bundled). Hooks **do not run by default**, on the principle that "project hooks need to be trusted"; the user turns them on for the repositories that need them. Also: Office documents to PDF (`document_pdf`, image-based PDF), a PDF toolbox (`pypdf`, project-level dependency `py-pdf`), and `zc build` support for packing `.so` files from `jniLibs` into the APK (uncompressed, 16 KB aligned). The `dynamic-workflows` skill docs were translated into Chinese. **Tablet adaptation completed** (wide screens automatically use the left-dock layout; tested working on a tablet). Size grew by only about 1.75 MB.

**1.6.1** — Python package installation: `py-data` (the matplotlib group) became a project-level dependency, handled the same way as the JDK — a fixed manifest, downloads from external sources, per-file verification, extraction into the project cache's `deps/py-data/site-packages`, no pip; the first `zc_dep_install py-data` is about 9 MB. Fixed saving PDF / EPS (the `timeit` that fontTools needs is now preloaded before sealing). Compression and extraction: 7-Zip's `7zz` is now in the package (only this one program, about 1.2 MB larger); it compresses and extracts 7z / zip / gzip / bzip2 / xz / tar and also extracts rar, zstd, iso, wim, and the like; the docs now lead with `7zz`. Trial plan: fixed the benefits display (it used to show "failed to fetch" or mix in the paid plan). **It cannot be claimed here** — the trial plan has to be claimed in the official ZCode desktop app, after which it works directly in this app. Also fixed two Start Plans with the same name, and the missing `android-aarch64` platform identifier (the reason the built-in configuration refresh always returned 400). Intermediate artifacts (screenshots, screen recordings, PDF conversions, document screenshots) are now stored in each session's own folder, `<workspace>/.zcode/artifacts/<session ID>/`, instead of the public Downloads directory (images no longer go into the gallery). The panel that expands from the "Goals / To-dos / Background activity" pill is height-limited and scrollable; fixed a crash when opening the panel while both browser tabs were occupied by the model. Processes: idle reclamation tightened to match the official setup (session pool residency 8/16/10 minutes → 2/4/5 minutes, the agent process tree reclaimed after 30 minutes without requests, plugin processes after 10 minutes). The Python process also preloads the same native guardrail (in this version it starts in `observe` mode, logging only; blocking is turned on after a round of verification).

**1.6.0** — Toolchain: the JDK / Kotlin / Gradle made project-level dependencies (downloaded on first use from public Termux mirrors / official sources, converted and verified on the phone by fixed steps; if the default source is slow, speeds are measured automatically and the fastest is chosen, or you can specify a mirror yourself); GCC 16.2.0 is in the package, compiling both C and C++ (`-O2`, C17, C++17, `as`/`ld`/`ar`, mixed C/C++), with the resulting shared libraries run using `zc-run`, while TinyCC stays for "change a line and run immediately". Workflows: the official skill that teaches the model to write workflows is bundled, with the on-phone rules added to the usage guide (no scheduled automations). Reading documents: pages of a PDF without a text layer are listed by page number, and `document_screenshot` can view any page; image files can be read directly (small images are sent to the model, large ones are converted to screenshots). Fixed: crashes when saving to Downloads (a toast popped from a background thread) and when showing the permission prompt, a crash from duplicate keys in the conversation list, treating directory names as project names in project management, images read as blank, go-run failing to start in the terminal, and `java -version` not finding the JDK directory.

**1.5.9** — General office work: document viewer panel (view PDF / Word / Excel / PPT under the "Files" tab), artifact cards in the conversation (view / share / save to the Downloads folder), writing Word / Excel / PPT with self-checks; Python gains numpy and pandas; the full Go toolchain is in the package, with downloaded dependencies and build caches kept per project and cleaned up together under "Settings → Project management"; the tool call line shows the Chinese type name plus a one-line summary; automatic update prompts (checked once when the app opens; the same new version is prompted only once). Built-in skills can only be switched on or off, and built-in MCP servers can't be removed (they are installed again on every startup); retired built-in skills are cleaned up automatically on upgrade. Fixed: the terminal showing only one line on some system WebViews, `go-run` / `go-test` failing to start, `pandas` failing to import under the guardrail, the confirmation-exemption list written at the wrong nesting level, and two gaps in NAS address validation.

**1.5.8** — Terminal (switched in Settings, off by default; every command line passes through the guardrail first, and the whole process tree gets the native guardrail); C projects (TinyCC, cc/ar, make; compiled programs run directly); the command shell switched to Android's dynamically linked bash (redirections are now visible to the guardrail too); session folding now includes reasoning; the UI font can follow the system; new "App documents"; browser tabs, with hangs/crashes fixed; new NAS assist (pairing, health check, downloading the tool station).

**1.5.7** — Fixed UI stutter: the gate that merges model rebuilds changed from a `Job` to a boolean flag (the return value of `launch` overwrote the null cleared in `finally`). The gap-recovery state is also marked `@Volatile` (frames are received and resynchronized on different threads).

**1.5.6** — Fixed stutter introduced in 1.5.4 (the merge gate was in the wrong place, amplifying rebuilds to once per frame); merge interval 16 → 50 ms.

**1.5.5** — Fixed overlapping text on the "Project dependencies" card (wrong container); "Rescan" shows the scan time; skill docs now say to put artifacts in the workspace.

**1.5.4** — Fixed the conversation not scrolling to the bottom after the screen locked (received frames are no longer dropped; gap recovery rewritten to match the desktop); tool call folding; six command-line tools (patch / make / tree / zip / xz / jq, with the ELF RUNPATH rewritten to `$ORIGIN` at packaging time); viewing and cleaning project dependencies.

**1.5.3** — Two-bar portrait layout; system status bar adaptation; separate package name and signing; browser screenshot tool (including off-screen rendering); engine heap cap set to 15% of device memory; fixed being pulled back after "Stop engine", and Python reconnection.

## License

This project's own code is licensed under the MIT license (see [LICENSE](LICENSE)). The third-party parts distributed with the package each carry their own license:

| Component | Source | License |
|---|---|---|
| Engine runtime (the Android native Node 24 library, etc.), ripgrep | Prebuilt artifacts from [jackwener/DSH-Android](https://github.com/jackwener/DSH-Android). `libnode.so` has 8 bytes changed (`DF_1_GLOBAL` added to `DT_FLAGS_1` so that native npm packages in a project can resolve Node's symbols; see `tools/patch-node-global.py`) | Node.js license / Apache-2.0 |
| bash 5.3.20, readline 8.3 | Termux's `bash` / `readline` packages (dynamic builds for Android, bundled; unpatched) | GPL-3.0-or-later |
| ncurses, libiconv, libandroid-support | Termux's packages of the same names (dependencies of the two above); the terminal capability tables are taken from `ncurses` | X11 / LGPL-2.1 / Apache-2.0 |
| TinyCC 0.9.28 C compiler; Android system headers | Termux's `tcc` and `ndk-sysroot` packages | LGPL-2.1 / Android SDK license |
| GCC 16.2 | Cross-compiled by this project | GPL-3.0 (with GCC Runtime Library Exception) |
| git 2.56.1 | Built from source by this project | GPL-2.0 |
| Go 1.27 | Cross-compiled from source by this project | BSD-3-Clause |
| esbuild | The binary in the npm package `@esbuild/android-arm64` | MIT |
| Command-line tools (patch / make / tree / zip / xz / jq and their libraries) | Prebuilt packages from the Termux repository | GPL-3.0 / GPL-2.0 / Info-ZIP / MIT / BSD-2 |
| 7-Zip (`7zz`, 26.06) | The `7zip` package from the Termux repository (only `bin/7zz` is bundled) | LGPL-2.1-or-later (most of the code); BSD-3-Clause (the LZFSE / ZSTD decompression parts); unRAR license (RAR extraction; must not be used to recreate RAR compression) |
| Native guardrail, launchers, cc shim, ar | Written by this project (`tools/native/`, built with the NDK) | MIT |
| Agent and server | [zai-org/ZCode](https://github.com/zai-org/ZCode) v4.0.0 | Apache-2.0 |
| Built-in Python | [Chaquopy](https://chaquo.com/chaquopy/) + CPython | MIT / PSF |
| Document parsing | pdfjs and others | Apache-2.0 |
| Document-writing libraries and formula engine (full text in `engine/vendor/office/LICENSES.txt`) | npm packages `docx` 9.16.2, `pptxgenjs` 4.0.1, and dependencies; `xlsx-calc` 0.9.2 + `@formulajs/formulajs` 4.6.1 (`bessel`, `jstat`). The code is unmodified, bundled by esbuild into single CommonJS files | MIT; bessel is Apache-2.0; jszip is MIT OR GPL-3.0-or-later (used under MIT) |
| Media processing | [AndroidX Media3](https://github.com/androidx/media) 1.11.1 (transformer / effect / common / exoplayer / muxer), androidx.heifwriter 1.2.0, androidx.exifinterface 1.3.7 | Apache-2.0 |
| glibc 2.31 runtime and loader (for the official Linux command-line tools; libpthread has 3 patched spots, one 4-byte instruction each; see `tools/fetch-glibc.py`) | Official Debian 11 (bullseye) packages | LGPL-2.1-or-later / GPL-3.0-with-GCC-exception |
| freetype 2.9.1, libxml2 2.9.8, libxslt 1.1.32 (modified: only rebuilt with 16 KB page alignment; versions and interfaces unchanged) | Built by this project from the same upstream source versions with the NDK (`tools/build-python-libs.py`); the upstream builds come from Chaquopy's `chaquopy-freetype` / `chaquopy-libxml2` / `chaquopy-libxslt` | FTL / MIT (libxml2, libxslt); modification notes are in this table row |
| libgfortran 4.9 (rebuilt, simplified: exports only the 11 symbols openblas needs, aligned to 16 KB pages; see `tools/build-gfortran-wheel.py` and `tools/gfortran/`) | Upstream GCC 4.9.4 source (official tarball) | GPL-3.0 (with GCC Runtime Library Exception); modification notes are in this table row |
| External command-line tool (downloaded by the user from upstream under "Settings → CLI"; not distributed with the package): CPython 3.13.18 (`python-build-standalone`) | [astral-sh/python-build-standalone](https://github.com/astral-sh/python-build-standalone) | PSF-2.0 and the licenses of the libraries bundled in CPython |
| External command-line tool (as above): FFmpeg 9.1 end-of-month build, only the single `ffmpeg` program is installed | [FFmpeg-Builds](https://github.com/FFmpeg-Builds/FFmpeg-Builds) (formerly BtbN) | GPL-3.0-or-later (`--enable-gpl --enable-version3`); downloaded separately and run as a separate subprocess, not linked with this app |
| External command-line tool (official Debian 11 packages downloaded on the device directly from the official Debian archive and mirror sites; not distributed with the package): curl 7.74.0 and the 29 shared libraries that come with it | 27 official Debian 11 (bullseye) packages — `curl`, `libcurl4`, `libssl1.1`, `libnghttp2-14`, etc. — original files, unmodified, dynamically linked; at install time the app downloads them from the official Debian archive (`archive.debian.org`) and the Alibaba Cloud / Huawei Cloud mirror sites and verifies them against the byte counts and sha256 pinned in the manifest | curl license (MIT-style); OpenSSL License + SSLeay License; MIT; BSD-3-Clause; BSD-4-Clause; OpenLDAP Public License 2.8; LGPL-2+ / LGPL-2.1+ / LGPL-3+ or GPL-2+ (all dynamic libraries that are separate files). The 27 copyright files and 6 common license texts (Apache-2.0 / GPL-2 / GPL-3 / LGPL-2 / LGPL-2.1 / LGPL-3, taken from Debian base-files) are installed under `LICENSES/`; the corresponding source is Debian's source packages, found in the Debian archive (https://archive.debian.org/) by package name and version |
| External command-line tool (as above): the official Rust 1.100.1 toolchain (`rustc` / `cargo` / `rust-std` / `rustdoc`, `aarch64-unknown-linux-gnu`) | [rust-lang/rust](https://github.com/rust-lang/rust), [rust-lang/cargo](https://github.com/rust-lang/cargo) | MIT OR Apache-2.0 (Rust itself); includes LLVM (Apache-2.0 with LLVM-exception), libbacktrace (BSD-2-Clause, etc.), and the OpenSSL / libcurl / libgit2 / libssh2 etc. statically linked into cargo; full texts in the tool directory's `COPYRIGHT`, `LICENSE-*`, and `share/doc/rust/licenses/`; downloaded separately and run as a separate subprocess |
| Linking environment for external Rust (**distributed with the engine package** in `engine/cli/rust-support/`, copied into the tool directory's `sysroot/` when Rust is installed): 11 crt objects and static libraries from Debian 11's `libc6-dev` / `libgcc-10-dev`, plus 8 copies of glibc runtime libraries (byte-identical to the glibc row above; only for the linker to resolve symbols); the text linker scripts and three wrapper programs are written by this project (`tools/rust-support/`) | Official Debian 11 (bullseye) packages | LGPL-2.1-or-later (glibc's crt objects and runtime library copies; libz is under the zlib license); GPL-3.0-with-GCC-exception (libgcc's crt objects and static libraries); MIT (wrapper programs, text linker scripts). Full license texts are in `engine/cli/rust-support/licenses/` |
| External command-line tool (downloaded by the user from upstream under "Settings → CLI"; not distributed with the package): JDK 21.0.13.1 (Temurin / Adoptium, full OpenJDK 21 LTS) | Official release package from [adoptium/temurin21-binaries](https://github.com/adoptium/temurin21-binaries) (downloaded at install time from the official address or the Tsinghua TUNA Adoptium mirror) | GPL-2.0-with-classpath-exception; downloaded separately and run as a separate subprocess |
| UTF-8 locale data bundled for the external JDK (**distributed with the engine package** in `engine/cli/jdk-support/locale/`, copied into the tool directory's `locale/` when the JDK is installed): `C.UTF-8` from Debian 11's `libc-bin` package (12 files, original bytes unmodified) | Official Debian 11 (bullseye) packages | LGPL-2.1-or-later; source, per-file checksums, and corresponding source are documented in `engine/cli/jdk-support/SOURCES.txt` |
| External command-line tool (downloaded by the user from upstream under "Settings → CLI"; not distributed with the package): Dart SDK 3.13.7 (official Linux arm64 build, the whole SDK directory tree) | Official release package from [dart-lang/sdk](https://github.com/dart-lang/sdk) (downloaded at install time from the official address or mirrors in China) | BSD-3-Clause (full text in the SDK directory's `LICENSE`); downloaded separately and run as a separate subprocess |
| Public CA root certificate bundle (for HTTPS verification by external tools: `engine/cli-certs/cacert.pem`) | [curl's official caextract](https://curl.se/ca/cacert.pem) (taken from the Mozilla root store) | MPL-2.0 |
| Handwritten font | [站酷庆科黄油体 (ZCOOL QingKe HuangYou)](https://github.com/googlefonts/zcool-qingke-huangyou) | SIL Open Font License 1.1 |

The corresponding source for GPL components is available from [Termux packages](https://github.com/termux/termux-packages). The corresponding source for the LGPL / GPL libraries bundled with external curl is Debian's source packages, found in the Debian archive (`https://archive.debian.org/`) by package name and version.
