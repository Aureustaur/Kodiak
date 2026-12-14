# Changelog

All notable changes to **Kodiak** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.4.0] - 2026-12-14

### Changed

- **One approval count and two clear roles (`src/main.ts`, `src/theme.css`)**: The top bar no longer shows a second pending count inside the Queue button. **Approvals** is the only count and the place for safe bulk approval. The Queue drawer keeps its card list, now named **Review cards**, for picking cards by hand and running the test hook. A short note in that tab says where safe bulk approval lives and has an **Open project approvals** button, so the two surfaces cannot be mistaken for each other.
- **Merged status line (`src/main.ts`, `src/theme.css`)**: The health strip, conversation header, posture text, and the separate banner stack now share one row. The row shows Cloud, Local, and BenchBear state, the active project and grant, the open task and its state, Dry-run, the Manual approval / Cruise switch, and a notice count. **Details** opens a panel with the Cloud, Local, Project, and Task cards, the bridge and health controls, the task actions, and the full notice messages with their buttons. The status row replaces the old header copy of Copy Task, Run Log, the Dry-run badge, and the Cruise switch. The workbench and Settings tab no longer render their own banner stacks.

### Added

- **Project approval panel (`src/main.ts`, `src/theme.css`, `src-tauri/src/lib.rs`)**: A new **Approvals** button in the top bar opens one panel for the active project. It lists every pending card in the project, grouped by task and then by file, with commands and requests under their own heading. Each file row has the same **Approve all safe changes in this file** button as the task view, and each card has **Reject**. The reject action opens a short reason field: the user types the reason, then confirms or cancels, and Enter confirms while Esc cancels. The reason goes to `batch_reject_cards` and into the journal entry through `apply_card_rejection`, so the audit trail says why the card was rejected. An empty field keeps the existing fallback text. One button at the top of the panel approves every safe change in the project and shows the count before the click. It uses the new `approve_project_safe_cards` command, which visits each task and file with the same `safe_file_plans` rule and the same apply step. The panel reads the loaded records through the new `project_file_approval_groups` command and the existing unified inbox, so no model runs and the project folder is not touched. The task view keeps its own cards unchanged.
- **Approve all safe changes in one task (`src/main.ts`, `src/theme.css`, `src-tauri/src/inbox.rs`, `src-tauri/src/lib.rs`)**: When more than one file waits for approval, a task-level **Approve all safe changes** button sits above the file groups. It shows the count of safe cards and applies every one of them, file by file. It uses the same Rust group rule as the per-file button, through the new `safe_file_plans` helper and the new `approve_task_safe_cards` command, so the task button cannot apply a card that a file button would leave for review. Flagged cards stay pending, and the note reports how many cards were approved, failed, or left for review.
- **Session recap card in BenchBear (Later Ideas, `BenchBear/src/ui_page.html`, `BenchBear/src/web.rs`)**: The BenchBear inventory page now shows the shared session recap as one small card above the tabs. It lists the five lines, the model name, and the update time. The card says **No recap yet. Use Catch me up in Kodiak to make one.** when the file is missing or holds no lines. The new `GET /session-recap` route reads `session-recap.json` from the BenchBear data folder and returns empty values on a missing or unreadable file, so the page never fails. The card reads the file again when the page becomes visible, so a new recap shows without a reload.
- **Compare two attempts (Later Ideas, `src/main.ts`, `src/theme.css`)**: **Compare** in the task toolbar opens a small dialog with the other tasks in the same project. Pick one and Kodiak shows two columns: the plan with its steps, the files each task changed, and each check result. The view reads the loaded task history only, so no model runs and nothing leaves the machine.
- **Shared session recap, start (Later Ideas, `src-tauri/src/lib.rs`, `src-tauri/src/config.rs`, `BenchBear/sync_api.py`)**: A session **Catch me up** now writes its five lines to `benchbear-data/session-recap.json` in the Kodiak data folder. BenchBear serves them at `GET /session-recap`, with an empty list when the file is missing. A single-task recap is not shared. The BenchBear page does not show the card yet.
- **Report export (Later Ideas, `src/main.ts`, `src-tauri/src/lib.rs`, `src-tauri/src/config.rs`)**: **Export report** in the task toolbar saves the task as a plain Markdown file and opens it in the default program. The report lists the request, the plan and its steps, the files changed, the commands, the check verdict and result, and any problems or follow-ups. It comes from the task record only, so no model runs and the project folder is not touched. Files go to the `reports` folder in the Kodiak data folder. The journal records the export.
- **File history (Later Ideas, `src/main.ts`, `src/theme.css`, `src-tauri/src/lib.rs`)**: Each file in **Files changed** now has **History**. It lists the recent journal entries for that file as plain sentences: which task changed it, when, and what Kodiak decided. The data comes from `journal.jsonl`, so no new store is added, and the panel stays short because it loads ten entries when you ask.
- **Revert one file (Phase 4.5, `src/main.ts`, `src-tauri/src/undo.rs`, `src-tauri/src/lib.rs`)**: Each file row in **What changed** now has **Revert this file**. It puts back that file's saved copy and leaves the other files from the task alone. The file's entry leaves the undo record, so a later **Undo this task** skips it. A file that changed after the task stops the revert until the user chooses **Revert anyway**. The new `undo_file` command writes a journal entry and marks only that file's cards as reverted. The undo code now shares its plan and apply steps with the whole-task undo, so both follow the same rules.
- **Approve by file (Phase 4.4, `src/main.ts`, `src/theme.css`, `src-tauri/src/inbox.rs`, `src-tauri/src/lib.rs`)**: Pending write cards now group by file in the task view. Each block shows the file path, the count of cards that await approval, and one **Approve all safe changes in this file** button. A card is safe when it is a create, overwrite, or mkdir with no safety warning chip, no inconsistency note, and no deletion above the review limit. Commands, requests, and flagged changes keep their own buttons. The new `file_approval_groups` command is the only place that decides which cards are safe: the button count comes from it, and `approve_file_cards` applies the same list. The approval command reports how many cards it approved and how many it left for review.
- **Catch me up (Phase 4.3, `src/main.ts`, `src/theme.css`, `src-tauri/src/pipeline.rs`, `src-tauri/src/lib.rs`)**: **Catch me up** in a task toolbar, or on the empty workbench, asks the local fast Ollama model for a five-line recap, so a recap does not hold the heavy model. The task button sums up one task. The empty-workbench button sums up the newest five tasks, for a returned session. The prompt gets task facts only (request, plan steps, files, commands, rounds, check result), never file content. The card shows the model name and has a **Close** button. When the local model is busy with a task, a recap stops at once and asks the user to try again after the task ends, so the button never looks stuck.
- **Next-step suggestion (Phase 4.2, `src/main.ts`, `src/theme.css`, `src-tauri/src/mission.rs`, `src-tauri/src/lib.rs`)**: When a project is idle, Kodiak reads its planning files (`ROADMAP.md`, `TODO.md`, `PLAN.md`, and the other mission document names) and shows the first unchecked item in a strip above the prompt box, with its source file. A click fills the prompt box and does not send. Kodiak reads the files again when a task finishes, so the hint does not point at an item the task just closed. **Rescan** reads the files again at any time. The scan is local and uses no model, and it never reads a file outside the project.
- **Project recipes (Phase 4.1, `src/main.ts`, `src/theme.css`)**: The empty workbench now shows saved prompts for the active project as small buttons above the prompt box. A click fills the box and does not send. **Edit recipes** opens a dialog to add, change, or remove a recipe. Recipes are memories with the `recipe` tag and `project:<path>` scope, so no new store is added. The command palette has a **Project recipes** action, and Esc closes the dialog. Recipes stay out of task memory context, the Memories sidebar, the `@` picker, and search, so the recipe dialog is the only place to manage them.
- **Global search (Phase 3.5, `src/main.ts`)**: The command palette now searches task prompts, task titles, memories, and journal entries from one box. Task results show a prompt snippet. Journal results match the plain sentence, the raw reason, the path, and the decision, and open the task or the Settings audit trail. Journal results appear after two typed characters, so the default list stays short.
- **Plain audit trail (Phase 3.4, `src/main.ts`, `src/theme.css`, `src-tauri/src/lib.rs`)**: The task **Details** panel and the Settings audit trail now read `journal.jsonl` as plain sentences with times, such as **You approved a change to `src/main.ts`.** and **Kodiak checked the result: pass.** Entries group by day. Settings keeps the raw entries under **Raw journal.jsonl**. The verify stage now writes a `verification_result` entry, and the panel loads 200 recent entries. `journal.jsonl` is still the only audit store.
- **Plain block reasons (Phase 3.3, `src/main.ts`, `src/theme.css`)**: A blocked task now says which rule stopped it. Protected dotfiles and system paths name the protected-file or protected-path rule. Large deletions say **Needs review: this changes 62% of the file. The review limit is 40%.** The reason appears on the task story card and on the action card. The raw enforcer text stays as a tooltip and a muted line.
- **Word-level diff highlight (`src/main.ts`, `src/theme.css`)**: Added and removed lines in the diff viewer now mark the words that changed. The mark compares each removed line with the added line after it and keeps the common words plain. Line numbers and the **Before** and **After** tabs are unchanged. Very long lines fall back to a whole-line mark.
- **Per-file diff viewer (Phase 3.2, `src/main.ts`, `src/theme.css`, `src-tauri/src/undo.rs`, `src-tauri/src/lib.rs`)**: **Details** lists each changed file in its own collapsible block with added and removed counts. Each block has **Changes**, **Before**, and **After** tabs. The diff shows old and new line numbers. **Before** reads the saved undo copy through the new `read_undo_copy` command. **After** shows the content the task wrote. **Open in editor** uses the system default editor through the new `open_project_file` command, which only accepts files inside the project. The old flat colored block in `renderDiffLines` is replaced.
- **Task story (Phase 3.1, `src/main.ts`, `src/theme.css`)**: A task now opens as one story card with four steps: Plan, Changes, Checks, and Result. Each step has one sentence and one status badge. The Changes step counts written files, added and removed lines, commands, and pending approvals. The Result step names the next action. All rounds, action cards, execution logs, the full file list, and the undo button now sit under one **Details** panel. That panel opens by itself when the task waits for you, fails, or is still running.
- **Shortcut help (`src/main.ts`, `src/theme.css`, `README.md`)**: The command palette has a **Keyboard shortcuts** action. It opens a small dialog with every key, and Esc, **Close**, or a click outside closes it. The dialog and the README table list the same keys.
- **First-run checklist (`src/main.ts`, `src/theme.css`)**: The Workbench now shows four steps instead of a stack of first-run banners. Step 1 starts the bridge or opens Lumo re-authentication. Step 2 lists the missing local models and copies the `ollama pull` commands. Step 3 opens the New Project dialog. Step 4 focuses the prompt. Each step shows **Done** when it is complete, the header counts finished steps, and the card hides when all four are done. **Hide for now** closes it, and a **Setup checklist** command opens it again. While the card is visible, the status line leaves the first-run messages to it.
- **Command palette (`src/main.ts`, `src/theme.css`)**: Press **Ctrl+K** or click **Commands** in the header to open one search box. It lists projects, recent tasks, memories, settings pages, and actions. Type to filter, use Up and Down to move, and press Enter to run. The palette closes with Esc or a click outside.
- **Working keyboard shortcuts (`src/main.ts`)**: `Ctrl+1` to `Ctrl+5` open Workbench, Dashboard, BenchBear, Settings, and About. `Ctrl+L` opens the run log of the current task. `Ctrl+,` opens Settings. `Ctrl+W` opens BenchBear. `Ctrl+Shift+A` approves the first pending change in the open task, and `Ctrl+Shift+D` rejects it. `Esc` closes the palette, the run log, a memory dialog, or a delete dialog. The README table now lists only shortcuts that exist.
- **Undo a task (`src-tauri/src/undo.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/pipeline.rs`, `src/main.ts`)**: Kodiak saves a copy of each target file before it writes, in `runs/<task-id>/undo/` with a `manifest.jsonl` record. The first copy for a file wins, so undo returns every file to its state before the task, across all rounds. The new **Undo this task** button restores the copies and removes files the task created, then marks the write cards as `Reverted` and writes an `undo_applied` journal entry. The restore only touches paths inside the project directory, and commands that ran are not undone. If the saved copy of a file fails, the write does not happen.
- **Undo later-change guard (`src-tauri/src/undo.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/pipeline.rs`, `src/main.ts`, `src/theme.css`)**: Each write now stores a SHA-256 of the content it wrote in the undo manifest. Before undo restores or removes a file, it hashes the current content. If the file changed after the task, or the hash is missing, undo stops, lists the files in a red banner, and changes nothing. **Undo anyway** runs the undo with `force = true` and reports the overwritten files. New tests cover a later edit to a changed file, a later edit to a created file, and a manifest without a hash. Old manifests without hashes now ask for confirmation before the first undo.
- **What changed card (`src/main.ts`, `src/theme.css`)**: Each finished task now shows one block with the number of files written, lines added and removed, commands that ran, and the verify verdict. A file list shows new files, changed files, and reverted files, plus the **Undo this task** button. Four unit tests cover restore, removal of created files, the project boundary, and a second undo.

### Fixed

- **Per-file diff across rounds**: The diff viewer now uses the last write for each file. The **Changes** tab is built from the saved copy to the task's final content, so it includes every round. **Before**, **Changes**, and **After** now describe the same start and end state. Added a two-round test in `undo.rs`.
- **Esc closes every overlay (`src/main.ts`, `README.md`)**: Esc now closes the project context menu, the New Folder / Project dialog, the Wiki AI dialog, the run log, the memory view or edit dialog, the delete memory and delete task dialogs, the Wiki setup wizard, and the queue drawer. The README shortcut table now says exactly that.
- **Undo button visibility (`src-tauri/src/undo.rs`, `src-tauri/src/lib.rs`, `src/main.ts`)**: The **Undo this task** button now appears only when the task has an open undo group with saved copies. The new `list_undo_tasks` command lists tasks with a non-empty `runs/<task-id>/undo/manifest.jsonl`, and the Workbench refreshes this list with the rest of the state. Tasks from before the undo feature no longer show a button that fails with "Nothing to undo".

## [1.3.9] — 2026-12-08

### Added

- **Missions (`src-tauri/src/mission.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/prompts.rs`, `src/main.ts`)**: Run a goal as a mission that works through the project planning documents one step at a time. A mission plans only its first step, then re-reads the documents and plans the next step after each step finishes, so it adapts when a step changes the list. It stops when no open items are left, and it keeps its record in `missions.json` so a restart continues it. The mission strip shows the goal, the step state, **Stop mission** while it runs and **Dismiss** when it is done, and the new `list_missions` command returns the stored records. A new `kodiak://mission-event` event carries each change to the window.
- **Mission command line (`src-tauri/src/lib.rs`)**: The new `--mission "<goal>"`, `--max-steps N` and `--cruise` options start a mission from a script.

### Changed

- **Strict roadmap done match (`src-tauri/src/mission.rs`)**: A finished step marks a roadmap item done only when the step names every file the item names and its words cover at least 90 percent of the item's words. A later item about the same file therefore stays open, and the mission does not end early. Two tests cover the later same-file item and the other-file item.
- **Repeat guard and empty-list stop (`src-tauri/src/lib.rs`)**: A step that repeats a finished step is rejected once, and the mission then stops. Finished items are marked in the document text and the open item count is checked, so the stop on an empty list is deterministic.
- **Planner model (`src-tauri/src/pipeline.rs`)**: The planner sends the configured cloud model name instead of the fixed name `lumo`, which returned HTTP 404 on an Ollama endpoint.
- **Mission strip header (`src/main.ts`)**: The header shows the mission goal instead of the planner's summary of step one, and falls back to the summary only when the goal is empty. The rest of the strip is unchanged.

## [1.3.8] — 2026-12-07

### Changed

- **Aureustaur GitHub Migration**: Updated repository URLs, updater endpoints (`GITHUB_LATEST_RELEASE_URL` and `ALLOWED_DOWNLOAD_PREFIX`), and project metadata to `Aureustaur/Kodiak`.

## [1.3.7] — 2026-12-07

### Added

- **BenchBear v1.5.0 Multiple Wiki Project Folders (`BenchBear/wiki_config.py`, `BenchBear/make_wiki.py`, `BenchBear/sync_api.py`, `BenchBear/docs/extra.js`)**:
  - Index projects from any number of folders via `projects_dirs = [...]` or `PROJECTS_DIRS`, with `realpath` de-duplication and automatic disambiguation of identically named projects across roots. The legacy single `projects_dir` key keeps working.
  - Added `GET /folders`, `GET /folders/suggest`, `GET /folders/list`, and `POST /folders` (`add` / `remove` with automatic catalog rescan), plus a **Wiki Project Folders** card in Settings with a red **Remove** button and a **Browse...** in-browser folder picker (Home, drive and mount shortcuts, **Up**, **Show hidden**, **Use Path**, **Add This Folder**).
- **BenchBear v1.5.0 Project Article PDF Export & Print (`BenchBear/wiki_pdf.py`, `BenchBear/sync_api.py`, `BenchBear/docs/extra.js`)**:
  - Added a zero-dependency pure-Python PDF renderer and `GET /export-pdf?slug=...` with `realpath` containment, plus **Export PDF** and **Print** buttons under every project summary title, **Export PDF** in Quick Peek, and a clean `@media print` layout.
- **BenchBear v1.5.0 Database & Storage Sizes in Settings (`BenchBear/src/web.rs`, `BenchBear/docs/extra.js`, `BenchBear/docs/settings.md`)**:
  - Extended `/api/health` with a `storage` block (database including `-wal` / `-shm`, part media size and count, snapshot, audit log, total data directory and wiki docs size) and added **Database Size** / **Part Media** tiles plus a **Storage Breakdown** row.
- **BenchBear v1.5.0 41-Category Parts Taxonomy (`BenchBear/src/db.rs`, `BenchBear/src/scrape.rs`, `BenchBear/src/ui_page.html`)**:
  - Replaced the 5 default categories with 41 canonical categories (including `MCU`, `Sensors`, `Displays`, `BMS`, `Motor Drivers`, `Relays & SSRs`, `RF & Wireless`, `3D Printer Parts` and `Completed Projects`), each with a unique 3-letter SKU prefix and readable display name.
  - Added an `app_meta` table and a one-time automatic category rescan on upgrade that reclassifies legacy parts while preserving manual and custom categories, plus a generated wiki inventory page per category.
- **BenchBear v1.5.0 Quick Thermal Print Dialog (`BenchBear/src/barcodes/labels.rs`, `BenchBear/src/ui_page.html`)**:
  - Added **Print Label** and **Print Barcode** buttons on every inventory row and in Part Details, opening a compact `#quickPrintDialog` with live SVG preview, a style switcher (`Part Label`, `Barcode`, `QR`, `Combo`), Phomemo M110 roll presets (default `m110_40x30`), direct Phomemo print, system print, and **Open in Label Studio**.

### Changed

- **BenchBear v1.5.0 Inventory Table & Status Colors (`BenchBear/src/ui_page.html`, `BenchBear/docs/extra.css`)**:
  - Moved the part photo (or a `No Photo` placeholder) into a `76x76px` far-left **Item** column with the SKU and category stacked below, and stacked row actions into two rows (`Pinout`, `Edit`, delete on top; `Print Label`, `Print Barcode` below).
  - The delete button is always red, all low-stock indicators use amber instead of red, and the **Clear** filter button is highlighted in amber while a category filter is active.
- **BenchBear v1.5.0 Header & Settings Layout (`BenchBear/docs/extra.css`, `BenchBear/docs/extra.js`, `BenchBear/docs/settings.md`, `BenchBear/mkdocs.yml`)**:
  - Moved the Project Explorer, Inventory & Parts, and Settings buttons into the main header row, collapsed top-level navigation to those three entries, and switched the BenchBear docs logo and palette to the BenchBear icon and PCB emerald.
  - Stacked **Scans, Sync & Maintenance** under a compact **Startup & Updates** card in Settings.
- **Bundled BenchBear Engine (`BenchBear/`)**: BenchBear is now v1.5.0; `wiki_pdf.py` ships inside Kodiak's BenchBear bundle, `mkdocs.example.yml` is included, and `mkdocs.yml` gains the Settings page.

### Fixed

- **BenchBear v1.5.0 Hidden Pages & Release Packages (`BenchBear/make_wiki.py`)**: Dotfiles in `docs/` are no longer indexed as project pages, and the PDF renderer no longer depends on browser plugins or network access.

## [1.3.6] — 2026-12-06

### Added

- **BenchBear v1.3.0 Category Dropdowns, Inline Creation & Auto-SKU Sync (`BenchBear/src/ui_page.html`, `BenchBear/src/web.rs`, `BenchBear/docs/extra.js`)**:
  - Replaced text/datalist inputs in the Add/Edit Part modal for `Category *`, `Location / Bin`, and `Primary Supplier` with `<select>` dropdowns supporting inline `+ Add new ...` creation, `Enter`/`Escape` dialog handling, category slug normalization, and auto-commit on save.
  - Added `GET /api/parts/next-sku` (`next_sku_handler`) to auto-generate SKUs on open in Add mode and keep SKU prefixes synchronized when changing categories.
- **BenchBear Category Audit & Bulk Reclassification (`BenchBear/src/db.rs`, `BenchBear/src/web.rs`, `BenchBear/src/scrape.rs`, `BenchBear/src/ui_page.html`)**:
  - Added `GET /api/parts/audit-categories` and `POST /api/parts/reclassify` backed by `Database::update_part_categories()` and `classify_part_category_with_reason()` (compatibility-clause stripping, word-boundary matching, and expanded sensor/module/audio/RF/charger/relay/hardware rules).
  - Added the **Audit Categories** modal (`#catAuditDialog`) in the Inventory toolbar to review flagged mismatches, inspect classification reasons, override any target category, and apply updates atomically.
- **BenchBear Existing-Part Duplicate Detection & Stock Merge (`BenchBear/src/ui_page.html`)**:
  - Added live multi-signal duplicate detection across SKU, normalized Product URL / Amazon ASIN, Supplier SKU, MPN, and Part Name / IC model tokens, surfacing `#pfDupBanner` with **`+ Add <qty> to Stock`**, **`Edit <SKU>`**, and **`Ignore & Keep as New`** actions plus a save-time confirmation guard.
- **BenchBear Dev Live UI Reload Hook (`BenchBear/src/ui.rs`)**:
  - Added optional `BENCHBEAR_UI_HTML` template reading so local development edits to `ui_page.html` reflect immediately on refresh without rebuilding.

### Changed

- **BenchBear Compact Full-Page UI Revamp & Modal Productivity (`BenchBear/src/ui_page.html`)**:
  - Streamlined the topbar (`44px` sticky header with clickable **Low** filter pill), unified tabs and scanner into `.app-nav`, consolidated the Inventory filter toolbar onto a single row with `/` search shortcut, compressed the Inventory table to 7 columns with inline stock steppers, added clickable valuation drill-downs, and made the Label Studio preview sticky.
  - Widened the 4-column Add/Edit Part modal grid and added external URL quick-open buttons, bidirectional qty/cost sync, image drag-and-drop and clipboard paste, **Save & Add Another**, and package/project datalists.

## [1.3.5] — 2026-12-04

### Added

- **Automatic `lumo-tamer` Shutdown on Exit (`src-tauri/src/config.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/pipeline.rs`, `src/main.ts`)**:
  - Added `stop_lumo_on_exit` (defaulting to `true`) in `AppConfig`, hooked into `tauri::RunEvent::Exit` to stop `lumo-tamer` when Kodiak closes.
  - Added the `Automatically stop lumo-tamer when Kodiak closes` checkbox in **Settings -> Lumo Bridge Authentication** and an on-demand **Stop Bridge** button (`stop_lumo_bridge`) in the Health Strip.
- **Startup Lumo Auth Verification (`src/main.ts`, `src-tauri/src/pipeline.rs`)**:
  - Added an automatic one-shot `check_lumo_auth` probe on application load, surfacing a dismissible **Lumo Bridge Authentication Needed** banner and a **Needs Re-auth** + **Re-auth Lumo** shortcut in the Health Strip when tokens are invalid or expired.
- **BenchBear v1.2.0 Inventory Export & Clipboard Copy (`BenchBear/`)**:
  - Added Markdown, CSV, and JSON inventory export and clipboard copy support synced from BenchBear v1.2.0.

### Changed

- **Conversational Workbench Layout (`src/main.ts`, `src/theme.css`)**:
  - Refined conversational thread styling, header metadata layout, and workbench visual hierarchy.

### Fixed

- **Systemd `lumo-tamer.service` Crash-Loop Battery Drain (`src-tauri/src/pipeline.rs`)**:
  - Added `systemctl --user show` + `journalctl --user -u lumo-tamer` inspection (`parse_lumo_systemd_crash_state`, `journal_indicates_lumo_auth_failure`) to detect crash-looping refresh-token failures, automatically stop `lumo-tamer.service` when unauthenticated or when startup health polling times out, and block `start_lumo_bridge` until re-authenticated.

## [1.3.4] — 2026-11-27

### Added

- **Browser Page Source Fallback for Bot-Gated Stores (`BenchBear/src/scrape.rs`, `BenchBear/src/web.rs`, `BenchBear/src/ui_page.html`)**:
  - When **Fetch Info** detects an anti-bot/CAPTCHA gate, `HTTP 202` challenge, or missing product HTML, BenchBear automatically reveals a **Paste HTML** box prompting the user to copy View Source (`Ctrl+U` -> `Ctrl+A` -> `Ctrl+C`) from their browser and parses title, specs, price, pack size, feature bullets, and product/pinout images locally (`8 MiB` body cap on `/api/parts/fetch-url`).

### Fixed

- **URL Slug Fallback False-Positive Scrape (`BenchBear/src/scrape.rs`)**:
  - Detected `HTTP 202` / AWS WAF challenge responses and empty HTML extraction (`!html_extracted`) even when a URL slug pre-populated `name`, returning `fetched = false, blocked = true` with an explicit warning instead of falsely reporting `"Imported from Amazon"` with zero extracted specs, price, or images.

## [1.3.3] — 2026-11-27

### Fixed

- **Product URL Soft-Block Detection & Inline Modal Error Feedback (`BenchBear/src/scrape.rs`, `BenchBear/src/ui_page.html`)**:
  - Detected Amazon `<html class="a-no-js">` soft-block shells and empty-metadata responses cleanly in `fetch_product_url()` (`blocked = true`, clear warning, `4 MiB` HTML scan cap) instead of returning `fetched = true` with empty `name`.
  - Replaced hidden top-layer `showToast` / native `required` modal validation failures with an inline `.modal-error` alert inside open `<dialog>` modals, field highlighting/focus on missing required inputs, and `Number.isFinite` guards on numeric form fields.

## [1.3.2] — 2026-11-27

### Fixed

- **Systemd `benchbear.service` Self-Termination & Symlink Resolution (`BenchBear/wiki.sh`)**:
  - Split `stop_processes()` from `stop_all()` so `wiki.sh daemon` (invoked by `benchbear.service`) stops leftover background processes without calling `systemctl --user stop benchbear.service` on itself.
  - Resolved `WIKI_DIR` via `readlink -f` so `/usr/bin/benchbear-wiki` and `/usr/bin/wiki` symlinks locate `/usr/share/kodiak/benchbear`, and replaced broken inline f-string escaping in the config loader with `shlex.quote` across Python 3.10–3.14.
- **Read-Only System Package Workspace Support (`BenchBear/`, `src-tauri/src/`)**:
  - Added `get_workspace_dir()` / `ensure_workspace_ready()` in `BenchBear/wiki_config.py` and `resolve_wiki_workspace_dir()` in `src-tauri/src/config.rs` so packaged installs under read-only `/usr/share/kodiak/benchbear` (or `Program Files`) write generated Markdown, `projects.json`, `projects_inventory.json`, and `mkdocs.yml` to `~/.local/share/kodiak/benchbear-workspace` (or `%LOCALAPPDATA%\kodiak\benchbear-workspace`) while preserving in-place writes for local repository checkouts.

## [1.3.1] — 2026-11-27

### Changed

- **Full BenchBear Migration (Removed Legacy ProjectsWiki Compatibility)**:
  - Renamed `ProjectsWiki/` directory to `BenchBear/` and staged Windows bundle directory to `src-tauri/resources/BenchBear/`.
  - Renamed Arch and Debian companion packages from `kodiak-projectswiki` to `kodiak-benchbear`, installing to `/usr/share/kodiak/benchbear`, providing `/usr/bin/benchbear-wiki` and `/usr/bin/wiki`, and shipping `/usr/lib/systemd/user/benchbear.service`.
  - Standardized Windows NSIS installers and updater asset matching to `Kodiak_<ver>_x64-with-benchbear-setup.exe` (`kodiak-benchbear.exe` + `benchbear.exe`) and `Kodiak_<ver>_x64-without-benchbear-setup.exe`.
  - Updated `src-tauri/src/config.rs`, `dashboard.rs`, `pipeline.rs`, `updater.rs`, `src/main.ts`, `BenchBear/wiki_config.py`, `wiki_server.py`, `sync_api.py`, `wiki.sh`, `src/config.rs`, and docs to use BenchBear paths (`~/.config/benchbear/wiki.toml`, `~/.local/share/kodiak/benchbear-data/`, `benchbear.localhost`, `benchbear.service`) without legacy fallbacks.

### Fixed

- **Ultrawide Layout & Table Overflow (`BenchBear/docs/extra.css`, `BenchBear/src/ui_page.html`)**:
  - Widened `.md-grid` for ultra-wide monitors and embedded Inventory Hub views, enabled `.md-tabs__list` and `.bb-inline-actions` flex wrapping so top tabs and table action buttons stay visible without horizontal scrolling.
- **No-Full-Refresh Inventory CRUD (`BenchBear/src/export.rs`, `BenchBear/src/web.rs`, `BenchBear/src/ui_page.html`, `BenchBear/docs/extra.js`)**:
  - Split `export::sync_portable` (writing `data/snapshot.json` and `inventory/*.md`) from `export::sync_all` so deleting, adding, or adjusting inventory parts no longer touches `docs/inventory/*.md` or triggers a ~1s MkDocs LiveReload full-page refresh; removed items disappear immediately from the table.
- **Dark-Theme `<select>` Dropdown Styling (`BenchBear/src/ui_page.html`, `BenchBear/docs/extra.css`, `src/theme.css`)**:
  - Applied `color-scheme: dark`, `appearance: none` with SVG chevrons, and dark `<option>` colors so `<select>` dropdowns in WebKitGTK render legibly with the dark theme.

## [1.3.0] — 2026-11-27

### Added

- **BenchBear v1.0.0 Rust Inventory, Locations, Suppliers, Costs & Barcode Engine Integration ([github.com/Aureustaur/BenchBear](https://github.com/Aureustaur/BenchBear), `ProjectsWiki/`)**:
  - Integrated the standalone **BenchBear** (`benchbear v1.0.0`) Rust engine into `ProjectsWiki/` (`ProjectsWiki/Cargo.toml`, `ProjectsWiki/Cargo.lock`, `ProjectsWiki/src/`, `ProjectsWiki/docs/inventory-hub.md`, `ProjectsWiki/docs/extra.js`, `ProjectsWiki/docs/extra.css`, `ProjectsWiki/app/wiki_app.py`, `ProjectsWiki/mcp/server.py`, `ProjectsWiki/mcp/README.md`).
  - **Portable SQLite Inventory & Markdown Sync**: `inventory.db` configured in `DELETE` journal mode with `FULL` synchronous writes, atomic `snapshot.json` mirroring, and regenerated category/location/supplier/valuation Markdown tables (`inventory/` and `docs/inventory/`).
  - **Locations, Suppliers, Costs & BOMs**: Structured bins (`area`, `rack`, `drawer`, `BIN:` barcodes), seeded and custom vendors, multi-supplier quotes, inventory valuation rollups, supplier-grouped low-stock reorder sheets, URL product scraper with packs/final-cost calculator and photo/pinout gallery picker, clickable part detail modals, and atomic project BOM stock deduction.
  - **1D/2D Thermal Labels & Barcode Scanning**: Pure-Rust Code 128 and QR generation (`2x1`, `2.25x1.25`, Brother QL `ql62x29`/`ql62x42`, Phomemo sizes, and custom dimensions) in SVG, vector PDF, 203-DPI PNG, and driverless Phomemo ESC/POS `.phomemo` raster output, plus USB keyboard-wedge, camera, image upload, and DigiKey/Mouser/LCSC 2D bag barcode resolution.
  - **18-Tool Stdio MCP Server**: `benchbear mcp` and `ProjectsWiki/mcp/server.py` wrapper exposing inventory, bin, supplier, valuation, reorder, BOM, label, and scan tools.
- **BenchBear Branding**: Rebranded Kodiak’s companion navigation, setup wizard, Settings, embedded inventory hub, wiki site, and documentation as BenchBear, using the current BenchBear logo while preserving existing Kodiak companion package names and user data paths.
- **Kodiak Wiki Tab Inventory Hub Surface (`src-tauri/src/pipeline.rs`, `src/main.ts`)**:
  - Extended `WikiStatusDetails` and `get_detailed_wiki_status` to probe `http://127.0.0.1:8090/api/health`, track `inventory_reachable`, `inventory_url`, and live SKU/bin/supplier/BOM counts, and exclude `inventory-hub.md` from `doc_count`.
  - Added the live `Inventory :8090` badge, `Inventory Hub` iframe button (`#open-wiki-inventory-btn`), and direct `Hub :8090` external link to the Projects Wiki toolbar, plus `benchbear.exe` cleanup in Windows `stop_wiki_service`.

### Changed

- **Packaged & Read-Only Deployment Hardening (`ProjectsWiki/wiki_config.py`, `ProjectsWiki/wiki_server.py`, `ProjectsWiki/wiki.sh`, `ProjectsWiki/src/main.rs`)**:
  - Added writable-directory detection (`_default_data_dir()`) falling back to `~/.local/share/kodiak/projectswiki-data` (Linux/macOS) or `%LOCALAPPDATA%\kodiak\projectswiki-data` (Windows) when `ProjectsWiki` lives under a read-only system install.
  - Updated `wiki_server.py` to resolve `WIKI_DIR` next to `sys.executable` when PyInstaller-frozen, guard `cargo build --release` on writable directories, pass `CREATE_NO_WINDOW` to `benchbear` on Windows, and clean up `inv_proc` cleanly when frozen `mkdocs.commands.serve` exits.
  - Updated `wiki.sh` `run_daemon_foreground()` to avoid calling `systemctl --user stop projects-wiki.service` inside systemd `ExecStart`, and made Markdown export errors non-fatal during `benchbear serve` when `ProjectsWiki` is read-only.
- Updated package versions, UI labels, `README.md` (with links to `https://github.com/Aureustaur/BenchBear`), and `CHANGELOG.md` to `v1.3.0`.

### Packaging & CI

- Updated `PKGBUILD`, `scripts/build_deb.sh`, `scripts/build_windows_wiki.py`, `Makefile`, `.gitignore`, and `.github/workflows/ci.yml` to compile, test, and package `benchbear` (`kodiak-projectswiki` switched to `x86_64` on Arch and `amd64` on Debian, and Windows `with-wiki` installer bundles both `kodiak-projectswiki.exe` and `benchbear.exe`).

## [1.2.1] — 2026-11-27

### Added

- **Optional GitHub Releases Update Checker & SHA-256 Verified Downloader (`src-tauri/src/updater.rs`, `src-tauri/src/config.rs`, `src-tauri/src/lib.rs`, `src/main.ts`)**:
  - Added opt-in `AppConfig.check_for_updates` (`false` by default) and `AppConfig.skipped_update_version` (`None` by default) so Kodiak makes zero unsolicited GitHub network calls unless enabled.
  - Added backend module `updater.rs` and 5 Tauri commands (`check_for_updates`, `download_kodiak_update`, `open_update_download_dir`, `launch_downloaded_installer`, `skip_update_version`) querying `api.github.com/repos/Aureustaur/Kodiak/releases/latest`, detecting host variant (`arch`, `debian`, `appimage`, `windows-with-wiki`, `windows-without-wiki`), validating release download URLs/filenames, verifying SHA-256 checksums via `sha2` before finalizing downloads into `~/Downloads/kodiak-updates/v<ver>/`, and generating copyable install commands (`sudo pacman -U ...` / `sudo dpkg -i ...`) without executing elevated package-manager commands.
  - Added the **Software Updates (GitHub Releases)** panel in Settings, a dismissible Workbench **Update Available** banner, a **Check for Updates** button and badge in About, and optional companion `kodiak-projectswiki` toggle on Arch/Debian.
  - Added 6 Rust unit tests in `updater::tests` covering semver comparison, platform asset selection, SHA-256 digest extraction, URL/filename safety validation, install command generation, and opt-in config defaults (`91` passing tests total).

### Changed

- Updated package versions, UI labels, `README.md`, `config.example.toml`, and `docs/DECISIONS.md` to `v1.2.1` (`Kodiak_1.2.1_x64-with-wiki-setup.exe` and `Kodiak_1.2.1_x64-without-wiki-setup.exe`).

## [1.2.0] — 2026-11-27

### Added

- **Iterative Multi-Round & Conversational Pipeline (`src-tauri/src/history.rs`, `src-tauri/src/pipeline.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/config.rs`, `src-tauri/src/events.rs`)**:
  - Replaced the single-shot pipeline with multi-round archival (`TaskRoundSnapshot`, `TaskRecord::archive_current_round`) and Tauri commands (`rerun_task_from_stage`, `continue_task_round`, `retry_task_step`, `resume_paused_task`, `cancel_active_iteration`) while preserving Charter Section 1 metadata-only cloud isolation.
  - Added `PipelineEvent::RoundChanged`, `AppState.active_cancel`, Stage 2 `pause_on_request` pause/resume flow (`ExecuteStageOptions`, `run_execute_stage_advanced`, `run_single_step_with_events`), read-only two-phase discovery (`discovery_pass_enabled`), and opt-in bounded automatic repair (`auto_repair_enabled`, `max_auto_repair_rounds`).
  - Added `VerificationResult.response` and Stage 3 synthesis instructions in `VERIFY_SYSTEM_PROMPT` to deliver direct, grounded user answers alongside pass/concerns/fail verdicts.
- **Plan Approval Gate (`src-tauri/src/lib.rs`, `src/main.ts`)**:
  - Enabled `pause_after_plan` by default (`AppConfig.pause_after_plan = true`) with backend commands `approve_plan_and_execute`, `revise_pending_plan`, and `discard_pending_plan`.
  - Rendered an interactive Plan Review card with per-step selection checkboxes, revision input (`Revise Plan`), **Approve & Execute Plan**, and **Discard Plan** actions.
- **Unified Conversational Thread UI & Docked Stage Progress Bar (`src/main.ts`, `src/theme.css`)**:
  - Replaced flat output blocks with chronological `You` -> `Kodiak` conversation turns, bottom `Reply / Continue Conversation` composer (`Ctrl+Enter` shortcut), collapsible archived round details, inline Workbench toggles (`Pause for Plan Review`, `Auto-Repair`), collapsible **Live Event Ticker**, Settings controls, and Unified Inbox `Fix Test Errors` recovery action.
  - Docked the 4-segment stage progress bar (`Interpret | Execute | Verify | Done`) flush below the Health Strip on the Workbench tab so scrolled content never covers or peeks above it.
  - Added an explicit **Not yet written to disk** banner in active rounds when file/command Action Cards remain `pending_approval`.
- **Follow-Up Objective Promotion, Tool Normalization & Breadth-First Discovery (`src-tauri/src/pipeline.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/prompts.rs`)**:
  - Added `build_effective_round_prompt` so Round 2+ follow-up instructions take primary placement over initial Round 1 prompts, and `build_local_prior_round_context` to seed archived step summaries, shell outputs, and prior answers into local Stage 2 execution.
  - Added `normalize_plan_steps` to normalize common LLM tool aliases (such as `create_file`, `write_file`, `draft_doc`) onto `draft_code`, and updated `list_project_relative_files` to breadth-first traversal (all root files first, per-subdirectory cap of 8 files with `(+N more files)` indicator, limit raised to 80).
- **Unit Tests (`src-tauri/src/lib.rs`)**:
  - Added 15 Rust unit tests covering iterative config defaults, `TaskPlan` serde aliases, `TaskRecord` round archiving, `VerificationResult.response`, plan step filtering, Charter §1 context sanitization, Stage 2 `REQUEST` pause/resume, discovery detection, shell error detection, plan validation, tool normalization, follow-up prompt promotion, local prior-round context seeding, and BFS file discovery (85 tests passing, 0 failed, 3 ignored).

### Changed

- Updated package versions, UI labels, `README.md`, `config.example.toml`, and `docs/DECISIONS.md` to `v1.2.0` (`Kodiak_1.2.0_x64-with-wiki-setup.exe` and `Kodiak_1.2.0_x64-without-wiki-setup.exe`).
- Updated `VERIFY_SYSTEM_PROMPT` with an explicit `CRITICAL APPROVAL-STATUS RULE` so Stage 3 never claims `pending_approval` or `dry_run` files were already written to disk.

### Fixed

- Fixed cascade attempt classification (`classify_cascade_attempt_code`) so interpreter plan rejections log as `invalid_plan` rather than `429`.
- Fixed `TaskPlan` deserialization resilience for `files_included` / `files` / `target_files` aliases and missing `step.id` values, plus strict rejection of unsupported `route_tool` names in `validate_plan` (preventing silent fallthrough into `shell`).
- Replaced unsafe byte-slice string truncation in `build_iterative_interpret_context` and `build_verify_user_message` with UTF-8 character-safe `truncate_chars`.
- Fixed `validate_plan` to allow read-only `search_and_summarize` and `review_git_diff` steps on `.` or `""`.

## [1.1.9] — 2026-11-12

### Added

- **Light / Dark / Match System Theme (`index.html`, `src/theme.css`, `src/main.ts`)**:
  - Added an **Appearance & Theme** selector in Settings with **Match System (Currently Light/Dark)**, **Light**, and **Dark** modes.
  - Added synchronous FOUC-prevention in `index.html` and mapped `<meta name="color-scheme">` to `:root` `color-scheme` with full light-mode custom property overrides and live OS `prefers-color-scheme` / `localStorage` sync.
- **Integrated Lumo Bridge Authentication (`src-tauri/src/pipeline.rs`, `src-tauri/src/lib.rs`, `src/main.ts`)**:
  - Added Tauri commands (`check_lumo_auth`, `launch_lumo_login_browser`, `complete_lumo_auth`) and a **Lumo Bridge Authentication** panel in Settings to check `lumo-tamer` session status, launch Chrome/Chromium with CDP on port `9222` using a persistent `lumo-cdp` profile, extract tokens non-interactively, and restart `lumo-tamer`.
  - Added an actionable re-authentication hint to `HTTP 500` Lumo Bridge errors and a **Re-auth Lumo** button directly on `Cloud Lumo Bridge` stage failure banners.

### Changed

- Updated documentation and package versions to `v1.1.9` (`Kodiak_1.1.9_x64-with-wiki-setup.exe` and `Kodiak_1.1.9_x64-without-wiki-setup.exe`).

## [1.1.8] — 2026-11-11

### Fixed

- **Windows Release Staging Directory (`.github/workflows/release.yml`)**: Moved staged Windows NSIS installers out of `dist/windows-releases/` into `$env:RUNNER_TEMP\windows-releases` so Vite's `dist/` cleanup during the second Tauri build does not erase `Kodiak_<ver>_x64-without-wiki-setup.exe` before upload.

### Changed

- Updated documentation and package versions to `v1.1.8` (`Kodiak_1.1.8_x64-with-wiki-setup.exe` and `Kodiak_1.1.8_x64-without-wiki-setup.exe`).

## [1.1.7] — 2026-11-11

### Added

- **Dual Windows Release Installers (With & Without ProjectsWiki)**:
  - Added `src-tauri/tauri.nowiki.conf.json` (`bundle.resources: []`) to produce a standalone core Kodiak bundle without bundled `ProjectsWiki` resources.
  - Updated `.github/workflows/release.yml` to build and attach both `Kodiak_1.1.7_x64-with-wiki-setup.exe` (including `kodiak-projectswiki.exe`, templates, and docs) and `Kodiak_1.1.7_x64-without-wiki-setup.exe` (core orchestrator only) on Windows tags alongside Linux `.deb` and `.AppImage` bundles.

### Changed

- **Documentation & Version Bump**:
  - Updated `README.md` Windows installation instructions to document both `Kodiak_1.1.7_x64-with-wiki-setup.exe` and `Kodiak_1.1.7_x64-without-wiki-setup.exe` and bumped package versions to `v1.1.7`.

## [1.1.6] — 2026-11-11

### Added

- **In-App New Folder & Project Creation**:
  - Added backend services (`get_project_creation_context_service`, `create_project_or_folder_service`) and Tauri commands (`get_project_creation_context`, `create_project_or_folder`) in `src-tauri/src/pipeline.rs` and `src-tauri/src/lib.rs` with deny-list / system-path guards, relative subpath validation (`validate_relative_subpath`, `validate_safe_creation_target`), optional starter `README.md`, optional `git init`, optional whitelist registration (grant level `READ` / `CREATE` / `BUILD` / `AUTONOMOUS`), and active project switching.
  - Added a dedicated modal `<dialog>` (`#create-project-dialog` in `src/main.ts` and `src/theme.css`) with project vs folder modes, preset parent selector, custom parent input with live validation and resolved path preview, accessible labels/hints/validation feedback, and trigger actions from the Sidebar, Workbench, Settings, Dashboard, and project context menu (`New Subfolder Here...`).
  - Added Rust unit test `test_create_project_and_folder_lifecycle_and_safety` covering project/folder creation, subpath checks, deny-list protection, and whitelist enrollment.

### Changed

- **Author Copyright, Acknowledgements & Documentation**:
  - Enforced the repository-wide no-emojis policy across UI elements, documentation, and changelog entries.
  - Replaced the footer emblem with the bordered Morninglion Industries emblem (`src/main.ts`).
  - Updated copyright and systems architecture attribution to **Morgan Lowe** across `README.md`, `package.json`, `src-tauri/Cargo.toml`, `PKGBUILD`, `scripts/build_deb.sh`, and the desktop application's About panel (`src/main.ts`).
  - Added **Acknowledgements & Shout-Outs** (recognizing Morgan Lowe, AI model collaborators, open-source ecosystem, and Frank development hardware specifications) and improved `README.md` navigation and package install instructions.

### Fixed

- **Packaging Hygiene**: Strictly excluded non-template project markdown documentation files from packaged assets.
- **Settings Edit Provider Cancel Action**: Removed duplicate `cancel-edit-alt-provider-btn` element ID when editing an alternate provider (`#cancel-edit-alt-provider-bottom-btn`) and wired both Cancel buttons in `src/main.ts` to the same reset handler.

## [1.1.5] — 2026-11-10

### Added

- **Standalone Windows ProjectsWiki (`kodiak-projectswiki.exe`)**:
  - Created cross-platform unified runner `ProjectsWiki/wiki_server.py` supporting `serve`, `sync`, `build`, `rebuild`, and `stop` subcommands across Windows and Linux.
  - Automated Windows freeze build script (`scripts/build_windows_wiki.py`) using PyInstaller to package the complete Python runtime, MkDocs Material, PyYAML, and the ProjectsWiki Sync API into a self-contained executable.
  - Bundled ProjectsWiki assets, templates, and documentation directly into Kodiak's Windows installer (`src-tauri/resources/ProjectsWiki`) — zero Python or pip setup required for Windows users.
  - Cross-platform process execution in Tauri backend (`src-tauri/src/pipeline.rs`): runs `kodiak-projectswiki.exe` silently in the background with Windows `CREATE_NO_WINDOW` (no command prompt popups).
  - Cross-platform directory resolution in `src-tauri/src/config.rs` (`resolve_wiki_dir`) supporting installer resource directories, local development paths, and `%LOCALAPPDATA%`.
  - Platform-adaptive Wiki Setup Wizard in frontend (`src/main.ts`): provides Windows `hosts` path guidance (`C:\Windows\System32\drivers\etc\hosts`) and tailored background daemon management.

### Removed / Changed

- **Retired WiX / MSI Packaging in Favor of Single NSIS `.exe`**:
  - Dropped `msi` bundle target from `src-tauri/tauri.conf.json` and GitHub Actions release matrix.
  - Streamlined Windows distribution to a single, fast, self-contained NSIS installer (`Kodiak_1.1.5_x64-setup.exe`), cutting release build duration in CI.

## [1.1.4] — 2026-11-10

### Added

- **Automatic & Manual Project Directory Rescan**:
  - Automatically rescans the configured `projects_dir` (e.g. `~/Projects`) upon application launch via `rescan_projects_service` (`rescan_projects_dir`).
  - Detects new project folders and subfolders containing project markers (`.ino` Arduino sketches, `.git` repositories, `Cargo.toml`, `package.json`, `Makefile`, `CMakeLists.txt`, `platformio.ini`, `pyproject.toml`).
  - Automatically registers newly discovered projects into `cfg.whitelist` with `READ` grant level, persists `config.toml`, and updates documentation in the Projects Wiki catalog.
  - Added a dedicated manual rescan button (`↻`) on the sidebar **Projects** header with spin animation, tooltip, and duplicate-prevention state locking.
  - Added a companion **"↻ Rescan Directory"** button in **Settings** under *Project Whitelist & Grant Matrix*.
- **Directory Search on Main Side Window**:
  - Embedded real-time search input inside the sidebar's Projects section.
  - Instant case-insensitive filtering matching both project directory names and full paths.
  - Dynamic match counter badge (`matched / total`) displaying live results.
  - Keyboard navigation: press `Enter` to activate the first filtered project; press `Escape` or click 'Clear' to clear the filter.
  - Input focus and selection ranges are preserved during background UI re-renders.
- **Persistent UI Collapsed States**:
  - Persists all collapsible UI sections across application restarts and closes:
    - Entire sidebar toggle (`sidebarCollapsed`)
    - Projects list toggle (`sidebarProjectsCollapsed`)
    - Memories list toggle (`sidebarMemoriesCollapsed`)
    - Tasks list toggle (`sidebarTasksCollapsed`)
    - Settings Project Whitelist toggle (`settingsProjectsCollapsed`)
    - Local Decision Journal toggle (`journalCollapsed`)
  - Dual-layer storage ensures settings are saved in Web Storage (`localStorage`) and synced to `AppConfig.ui_collapsed` in `~/.config/kodiak/config.toml`.

## [1.1.3] — 2026-11-10

### Added

- **Workbench Active Context Card**:
  - Prominent context header above the Posture bar displaying the active whitelisted project directory path, whitelist grant badges (`[READ]`, `[BUILD]`, etc.), and live job status.
  - Interactive context badge clearly distinguishing `Live Workbench` from `Historical Job View`.
  - Quick action buttons: **`+ New Task`** (clears lingering card diagnostics, resets pipeline stages to idle, and focuses the prompt), **`[Dismiss Error]`** (clears failed/deferred error cards from workbench view without deleting records), and **`[Wiki]`** (one-click jump to project documentation).
  - Dynamic drafting indicator showing a live truncated prompt preview while entering instructions.
- **Configurable Alternate Provider Timeout**:
  - Added `timeout_secs` support to `AltProviderConfig` (persisted in `~/.config/kodiak/config.toml`).
  - Increased default alternate provider timeout from 60 seconds to 180 seconds (3 minutes), providing ample headroom for deep reasoning and thinking models (such as Gemini with extended thinking) and preventing premature client timeouts during provider capacity spikes.
  - Increased connection probe timeout from 10 seconds to 30 seconds.

### Fixed

- **Chained Read-Only Command Parsing**:
  - Updated `is_readonly_command` in `src-tauri/src/enforcer.rs` to evaluate chained command segments (`&&` and `;`). If all segments are read-only (`git status`, `ls`, `cat`, `pwd`, `rg`) and contain no redirects (`>`) or subshells (`$()`), they now execute cleanly under `READ` grants without triggering false-positive action class mismatch denials.
- **Action Class Alignment**:
  - If a cloud model planner marks a shell command as `read` when it requires `execute`, the pipeline aligns it to `execute` so the enforcer evaluates it against the project's whitelist grant level (prompting for approval if needed) rather than failing with an unrecoverable action-class mismatch error.
- **Project Switch State Isolation**:
  - Switching projects via the sidebar or dropdown now cleanly resets the live workbench (`state.currentTask = null`, stage indicators idle, draft cleared) so stale diagnostic cards from another project or past runs never linger or bleed over.
- **Gemini Model Optimization**:
  - Prioritized `gemini-flash-lite-latest` and `gemini-flash-latest` in the preset selector and model fetcher, ensuring sub-2-second response times and avoiding temporary Google 503 high-demand spikes on `gemini-3.8-flash`.

## [1.1.2] — 2026-11-10

### Added

- **Right-Click Project Exclusions**:
  - Custom right-click context menu on sidebar project items to easily exclude directories from view without deleting whitelist configuration.
  - Excluded directories persist across restarts in `~/.config/kodiak/config.toml` (`exclusion_list`).
  - Dedicated **Settings → Excluded Projects** panel to inspect and restore excluded directories with 1 click.
  - Suppressed default browser navigation context menu (Back/Forward/Reload) across the desktop app.
- **Runtime Custom CSS Engine**:
  - Live CSS style injection engine with dynamic `<style id="kodiak-custom-css">` mounting.
  - **Settings → Custom CSS (Main Window)** editor to write, test, and save custom styles directly in `config.toml`.
  - Instant live preview on saving settings without requiring app restarts.
- **Windows Packaging & Release Workflow**:
  - Windows platform support: generated multi-resolution icon bundle (`icon.ico`, `icon.icns`, and full PNG mipmaps) matching Linux desktop icons.
  - GitHub Actions multi-platform release matrix building on both `ubuntu-22.04` (deb, AppImage) and `windows-latest` (MSI and NSIS setup installer).
  - Documentation and prerequisites for Windows 10/11 installation and building from source.

### Fixed

- **AppConfig Struct Integrity**: Resolved duplicate field definitions and missing `whitelist` in default initialization.
- **Tauri IPC Command Registration**: Added missing `set_exclusion_list` and `set_custom_css` handlers to the Tauri command dispatcher.
- **Outdated Documentation**: Corrected version references in package installation examples for Arch Linux (`kodiak-1.1.2-1`) and Debian/Ubuntu (`kodiak_1.1.2-1_amd64.deb`).

## [1.1.1] — 2026-11-10

### Fixed

- **Alternate Provider TLS Root Certificates**: added `rustls-tls-webpki-roots` to `reqwest` in `Cargo.toml`. Previously, requests to external providers (such as Google Gemini at `https://generativelanguage.googleapis.com`) failed during TLS negotiation due to missing Mozilla root certificates in the default `rustls` configuration.
- **Proxy Loopback Bypassing**: configured `no_proxy()` to apply selectively to local test and Ollama endpoints (`127.0.0.1` and `localhost`), enabling external AI endpoints to route cleanly across host network setups.
- **Gemini OpenAI-Compatible Endpoint Headers**: added `x-goog-api-key` header to alternate provider requests to ensure Google Gemini OpenAI compatibility.
- **Detailed Transport Error Reporting**: enhanced reqwest error formatting (`format_reqwest_error`) to extract and report the underlying root-cause chain instead of a truncated top-level message.
- **Safe Makepkg Build Directory Isolation**: updated `Makefile` to pass `BUILDDIR=/tmp/kodiak-makepkg` to `makepkg`, isolating `$srcdir` from the repository root to avoid wiping local `./src`.

### Added

- **Task Stop / Cancel Control**:
  - Interactive **Stop Task** button in the Workbench action bar and Live Event Ticker header.
  - Runtime cancellation checks in `run_execute_stage_with_events` and `execute_queued_pipeline`, allowing immediate abort of active pipelines and background tasks.
  - Cancellation capability across active and waiting queue tasks in the Task Queue drawer.

## [1.1.0] — 2026-11-10

### Added

**Sequential Multi-Task Queue & VRAM-Aware Scheduling (§2.1 Slice 2)**

- Multi-task queue manager (`src-tauri/src/queue.rs`) enabling non-blocking prompt submission while tasks are executing in the background.
- **VRAM Serialization Mutex**: enforces strict serialization of local Ollama model inference across all tasks, preventing GPU Out-Of-Memory crashes on Frank's RTX 4050 6GB Laptop GPU.
- **Intra-Repository Dependency Chaining** (`wait_for_previous_approval`): automatically transitions subsequent tasks on the same project into `WaitingForDependency` until prior action cards are reviewed, preventing code edits against stale file trees.
- Inter-project concurrency: queued tasks targeting different whitelisted repositories can proceed without waiting on unrelated approvals.
- Full queue lifecycle state machine: `Queued`, `Interpreting`, `WaitingForDependency`, `LocalWorking`, `Verifying`, `WaitingApproval`, `Completed`, `Failed`, `Cancelled`.
- Append-safe queue persistence (`~/.local/share/kodiak/queue.json`) and real-time Tauri event notifications (`kodiak://queue-event`).
- Slide-over Task Queue Drawer with live item cards, project directory indicators, status pills, and direct 1-click jump to pending action cards.
- Non-blocking task prompt submission: typing a prompt and pressing Enter or clicking Run instantly enqueues the task, clears the input, and returns focus without freezing the workbench.

**Hardware-Aware Dynamic Profiling (§2.1 Slice 2)**

- Dynamic hardware profiling engine (`src-tauri/src/hardware.rs`) detecting host System RAM via `/proc/meminfo` and dedicated VRAM via `nvidia-smi` / `/sys/class/drm`.
- 4-Tier Hardware Envelope Classification (`Tier1Entry`, `Tier2Mid`, `Tier3Performance`, `Tier4Workstation`) automatically mapping hardware limits to safe, high-throughput Ollama models (`fast_model`, `coder_model`, `heavy_model`).
- Auto-seeding on fresh installations and interactive Settings UI card with one-click model adoption.

**Unified Queue Inbox, Diff Stack Review & Test Hooks (§2.2 Slice 2 Phase B)**

- **Unified Queue Inbox (`src-tauri/src/inbox.rs`, `src/main.ts`)**: aggregates pending action cards across all queued and historical tasks into a single filterable inbox view inside the slide-over Queue Drawer.
- **Diff Stack Overlap & Conflict Detection**:
  - Unified diff hunk header parser (`extract_diff_line_ranges`) extracting inclusive 1-based line ranges `[start, end]`.
  - Conflict detection engine (`detect_conflicts`) comparing proposed diff hunks across queued tasks targeting the same repository and same file path.
  - Automatic collision flagging (`has_conflict = true`) with descriptive collision notes when proposed changes intersect, preventing destructive overwrite of overlapping line edits before approval.
- **Batch Approval & Rejection IPC Commands**:
  - `batch_approve_cards`: sequentially applies approved action cards under Grant Matrix and Deny-List verification, updates audit journal and task records, and synchronizes queue item counts.
  - `batch_reject_cards`: bulk-rejects selected cards with user-specified rationale, records decision audit entries, and skips dependent downstream steps.
- **Post-Approval Local Test Hooks**:
  - Project verification command detector (`detect_project_test_command`) supporting `cargo check` (Rust), `npm test` (JavaScript/TypeScript), `pytest` (Python), and `make test` (C/C++/Makefiles).
  - Post-approval execution hook automatically running project test commands when directory grants satisfy `BUILD` or `AUTONOMOUS` posture.
  - **Local Compiler Log Digestion**: when test commands report compiler errors or warnings, automatically digests terminal logs via local `llama3.2:3b` under `vram_lock` serialization, returning a concise actionable summary.
- **Unified Inbox UI & Filter Controls**: sub-navigation drawer tabs, bulk selection controls (`Select Safe`, `All`, `Clear`), prominent diff collision callouts, and expandable test hook result panels.

**Multi-Project Health & Activity Dashboard (§2.3 Slice 2 Phase C)**

- **Multi-Project Aggregation View (`src-tauri/src/dashboard.rs`, `src/main.ts`)**: dedicated Dashboard view presenting all whitelisted repositories in a clean grid.
- **Git Working Tree Telemetry**: checks `.git` worktrees, displays active branches ('main'), and flags uncommitted files with real-time dirty status badges.
- **Granular Project Posture & Task History**: displays governing grant levels, total task executions, pending review cards, and most recent task verdicts (`PASS` / `FAIL`).
- **One-Click Workspace Actions**: instant switching of the workbench active project ('Set Active'), direct jump to Workbench (`Open Workbench →`), ProjectsWiki documentation access (`Wiki`), and pending card review.
- **Local-First Telemetry & Savings Calculator**: tracks local autonomy ratio (percentage of actions executed under Grant Matrix without cloud tokens), cloud tokens saved via zero-cost local Ollama delegation, and verified task pass rates.

**Projects Wiki Companion Refinements**

- Header typography & branding scale: expanded header height to `3.5rem` with `.md-header__topic` scaled to `2.4rem` to match bear logo height.
- Enhanced desktop text scale across `extra.css` for improved legibility on high-DPI displays.

## [1.0.0] — 2026-11-10

### Added

**Core Orchestrator**

- Native Linux desktop orchestrator built with Rust (Tauri v2), the Tokio async runtime, and TypeScript.
- **Four-Charter Security Model**: local-first isolation, human authority over every action, standby failover, and the Projects Wiki knowledge hub.
- **Granular Grant Matrix** — per-directory permission levels (`READ`, `CREATE`, `BUILD`, `AUTONOMOUS`) that never escalate without explicit session approval.
- **Hard deny-list** protecting SSH keys, cloud credentials, `.env` secrets, shell profiles, system directories, and `.git/` history — globally enforced, even under `AUTONOMOUS` grant.
- **Destructive Diff Interceptor** flagging any patch that modifies or deletes ≥ 40% of an existing file for mandatory review.
- **Proton Lumo integration** (via the local `lumo-tamer` bridge) as the primary zero-access cloud reasoning engine.
- **Standby Failover Cascade** across ordered OpenAI-compatible backup providers (Google Gemini, Groq, OpenRouter), gated behind explicit privacy consent (`cascade.consent`).
- **Interactive Choice Cards** for pivoting to local Ollama execution, retrying an alternate provider, or deferring a run when cascade is disabled or exhausted.
- **Live Model Discovery & Automatic Tier Resolution** — dynamic capability queries (Google-native `ModelService.ListModels`, OpenAI `/models`) mapped into `Low` / `Medium` / `High` execution tiers without hardcoded model lists.
- **Local Delegation pipeline** (`local-delegation_local-ollama`): `llama3.2:3b` for zero-cloud-token context summaries; `qwen2.5-coder:7b` and `qwen2.5-coder:14b` for raw file inspection, diff drafting, and heavy refactoring.
- **Memory Bank** with project-scoped context nodes, `@memory-tag` prompt references, and Memory Chip delivery receipts verifying injected context.
- **Append-only audit journal** (`~/.local/share/kodiak/journal.jsonl`) plus per-run diagnostic logs (`~/.local/share/kodiak/runs/<task-id>/run.log`) with retention controls (`run_log_max_mb`, `run_log_keep_runs`).
- **WebKitGTK desktop UI**: zero-jump dual-RAF scroll persistence, custom slim WebKit scrollbars, collapsible workspace panels, dark theme (`docs/THEME.md`), and full keyboard shortcuts (`Ctrl + Enter`, `Ctrl + Shift + A/D`, `Ctrl + 1–4`, `Ctrl + L`, `Ctrl + W`, `Ctrl + ,`).
- Atomic filesystem writes and sandboxed subprocess execution behind human approval.

**Projects Wiki Companion (`kodiak-projectswiki`)**

- Optional, fully local documentation subsystem: MkDocs Material portal (port 8000) with instant search and auto-categorized navigation (*Hardware & Electronics*, *Embedded & Firmware*, *Software & Utilities*, *Audio & Synthesizers*, *3D Printing & CAD*).
- Sync & Asset REST daemon (port 8765, `sync_api.py`) with Git remote parsing, language/file statistics, hardware asset indexing (datasheets, schematics, Gerbers, photos), and manual-edit preservation via `project_overrides.json`.
- Directory scanner (`wiki.sh sync` / `make_wiki.py`) with dynamic `mkdocs.yml` navigation generation.
- **AI Build Doc** generator (`build_wiki.py` / `wiki-ai`) producing standardized engineering docs (purpose, BOM, pinouts, build/flash instructions, known issues) via local Ollama — zero cloud cost.
- Onboarding wizard detection, port verification, optional whitelist enrollment (`READ` posture), and zero-sudo `wiki.local` hostname mapping with `127.0.0.1` fallback.
- Opt-in systemd user unit (`kodiak-projectswiki.service`) — never enabled behind the user's back.

**Packaging**

- Split Arch `PKGBUILD` producing `kodiak` and `kodiak-projectswiki` packages with dependency hooks (`python-mkdocs-material`, `python-requests`, `python-toml`).
- Debian/Ubuntu `.deb` binary packages with `apt` dependency resolution.

[Unreleased]: https://github.com/Aureustaur/Kodiak/compare/v1.4.0...HEAD
[1.4.0]: https://github.com/Aureustaur/Kodiak/compare/v1.3.9...v1.4.0
[1.3.9]: https://github.com/Aureustaur/Kodiak/compare/v1.3.8...v1.3.9
[1.3.0]: https://github.com/Aureustaur/Kodiak/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/Aureustaur/Kodiak/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/Aureustaur/Kodiak/compare/v1.1.9...v1.2.0
[1.1.9]: https://github.com/Aureustaur/Kodiak/compare/v1.1.8...v1.1.9
[1.1.8]: https://github.com/Aureustaur/Kodiak/compare/v1.1.7...v1.1.8
[1.1.7]: https://github.com/Aureustaur/Kodiak/compare/v1.1.6...v1.1.7
[1.1.6]: https://github.com/Aureustaur/Kodiak/compare/v1.1.5...v1.1.6
[1.1.5]: https://github.com/Aureustaur/Kodiak/compare/v1.1.4...v1.1.5
[1.1.4]: https://github.com/Aureustaur/Kodiak/compare/v1.1.3...v1.1.4
[1.1.3]: https://github.com/Aureustaur/Kodiak/compare/v1.1.2...v1.1.3
[1.1.2]: https://github.com/Aureustaur/Kodiak/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/Aureustaur/Kodiak/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/Aureustaur/Kodiak/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Aureustaur/Kodiak/releases/tag/v1.0.0
