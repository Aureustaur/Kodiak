<div align="center">
  <a id="readme-top"></a>
  <img src="src/assets/kodiak-icon.svg" alt="Kodiak Logo" width="96" height="96" />

  # Kodiak

  **Autonomous Desktop Orchestrator & Local-First AI Development Partner for Linux & Windows**

  [![Version: v1.4.0](https://img.shields.io/badge/Version-v1.4.0-success.svg)](https://github.com/Aureustaur/Kodiak/releases)
  [![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
  [![Platform: Linux | Windows | Arch | Debian](https://img.shields.io/badge/Platform-Linux_%7C_Windows_%7C_Arch_%7C_Debian-orange.svg)](#prebuilt-packages)
  [![Tech: Rust | Tauri v2 | TypeScript](https://img.shields.io/badge/Stack-Rust_%7C_Tauri_v2_%7C_TypeScript-red.svg)](#system-architecture)
  [![AI: Ollama | Proton Lumo](https://img.shields.io/badge/AI-Ollama_%7C_Proton_Lumo-purple.svg)](#the-four-charter-security-model)

  [**Releases**](https://github.com/Aureustaur/Kodiak/releases) · [**Report Bug**](https://github.com/Aureustaur/Kodiak/issues) · [**Request Feature**](https://github.com/Aureustaur/Kodiak/issues) · [**Security Advisories**](https://github.com/Aureustaur/Kodiak/security/advisories)

  ---

  [Why Kodiak](#why-kodiak) · [Bear Built Ecosystem](#bear-built-ecosystem) · [Security Model](#the-four-charter-security-model) · [Architecture](#system-architecture) · [Features](#feature-highlights) · [Packages](#prebuilt-packages) · [Quick Start](#quick-start-from-source) · [BenchBear](#benchbear-companion-kodiak-benchbear) · [Config](#configuration-reference) · [FAQ](#faq)
</div>

---

![Kodiak Workbench Interface](docs/screenshots/kodiak-ui.png)

---

## Bear Built Ecosystem

Kodiak sits alongside the Bear Built suite of local-first creative and hardware desktop tools, each maintained as an independent repository:

| Application | Focus | Repository |
| :--- | :--- | :--- |
| **Kodiak** | Local-first AI task delegation workbench and autonomous desktop orchestrator | **This repository** |
| **[BenchBear](https://github.com/Aureustaur/BenchBear)** | Hardware project wiki, parts inventory, BOMs, and driverless thermal barcode labels | `Aureustaur/BenchBear` |
| **[ImageBear](https://github.com/Aureustaur/ImageBear)** | Raster and vector image editing, text, layer styles, and animation (`editor-core`) | `Aureustaur/ImageBear` |
| **[InkBear](https://github.com/Aureustaur/InkBear)** | Layer-based painting and illustration studio built on `editor-core` | `Aureustaur/InkBear` |
| **[CutBear](https://github.com/Aureustaur/CutBear)** | Sign-vinyl cutting, nesting, preflight, and HP-GL / GP-GL / DMPL plotter output | `Aureustaur/CutBear` |
| **[SliceBear](https://github.com/Aureustaur/SliceBear)** | Deterministic Rust 3D slicer for TOML-described Klipper/Marlin printers | `Aureustaur/SliceBear` |
| **[SyncBear](https://github.com/Aureustaur/SyncBear)** | Strictly RAM-capped multi-provider and local/NAS file sync engine | `Aureustaur/SyncBear` |

---

## Why Kodiak?

Conventional cloud coding agents require blanket filesystem access, execute unverified shell pipelines, and silently stream proprietary source code across third-party APIs. Fragile CLI wrappers add latency and brittleness on top.

**Kodiak** takes a different path: it is a native cross-platform desktop orchestrator for Linux and Windows built with **[Rust](https://www.rust-lang.org/) ([Tauri v2](https://v2.tauri.app/))**, the **[Tokio](https://tokio.rs/)** async runtime, and modern **[TypeScript](https://www.typescriptlang.org/)**. Cloud models plan and verify using *sanitized metadata only*, while local **[Ollama](https://ollama.com/)** models execute every raw file read, code generation step, and diff draft directly on your hardware. Every action is governed by an explicit permission matrix and recorded to an immutable local audit trail.

> **Core Philosophy:** High-reasoning cloud synthesis + zero-cost local GPU execution + cryptographically verifiable filesystem boundaries.

---

## The Four-Charter Security Model

Kodiak enforces four strict, non-negotiable principles:

* **§ 1. Your Files Stay Home (Local-First Isolation):** Kodiak touches nothing outside explicitly whitelisted project directories. Cloud synthesis is strictly isolated to sanitized architectural plans and metadata. Local models (`local-delegation_local-ollama` running `llama3.2:3b` and `qwen2.5-coder:7b`/`14b`) handle raw file inspection, register maps, compiler output parsing, and unified diff reviews at zero cloud token cost.
* **§ 2. Nothing Happens Without You (Human Authority):** File writes, command executions, and deletions require explicit human consent or must match strict, downward-only grant levels (`READ`, `CREATE`, `BUILD`, `AUTONOMOUS`). An unbypassable hard deny-list protects root system directories, SSH keys, cloud credentials, `.env` secrets, shell profiles, and `.git/` history — even in `AUTONOMOUS` mode.
* **§ 3. Standby Failover & Automated Cascade:** Kodiak uses **Proton Lumo** (via the local `lumo-tamer` bridge) as its primary zero-access cloud reasoning engine. When cloud quotas are exhausted or rate limits (`429`/`503`) hit, Kodiak never crashes or loses state. It either executes an opt-in **Automated Failover Cascade** across configured standby OpenAI-compatible endpoints ([Google Gemini](https://aistudio.google.com/), [Groq](https://groq.com/), [OpenRouter](https://openrouter.ai/)) or presents interactive **Choice Cards** to pivot to local Ollama execution.
* **§ 4. BenchBear Project Wiki & Inventory (`kodiak-benchbear`):** An optional, loosely coupled companion subsystem that pairs **[MkDocs Material](https://squidfunk.github.io/mkdocs-material/)** project documentation (`http://benchbear.localhost:8000` / `http://127.0.0.1:8000`) with the integrated **[BenchBear](https://github.com/Aureustaur/BenchBear)** Rust inventory, storage bin, supplier, cost, BOM, and 1D/2D thermal barcode engine (`http://127.0.0.1:8090`).

---

## System Architecture

Kodiak's backend pipelines decouple reasoning from execution across an asynchronous Tokio runtime, ensuring deterministic state verification at every phase:

```mermaid
flowchart TD
    Prompt["1. User Prompt & Scoped Memory"] --> Plan["2. Cloud Synthesis & Plan (Proton Lumo / Cascade)"]
    Plan --> Enforcer{"3. Enforcer (Grant Matrix & Hard Deny Check)"}

    Enforcer -->|Blocked by Deny-List| Reject["Hard Abort & Security Alert"]
    Enforcer -->|Permitted / Scoped| Delegation["4. Local Delegation (local-delegation_local-ollama)"]

    subgraph Local Execution Engine
        Delegation --> Summary["Zero-Token Context Summaries (llama3.2:3b)"]
        Delegation --> CodeGen["Raw File Inspection & Diff Drafting (qwen2.5-coder:7b / 14b)"]
        Delegation --> Failover["Standby Cascade / Interactive Choice Card"]
    end

    Summary & CodeGen & Failover --> Approval{"5. Action Audit & Human Approval"}
    Approval -->|Approved / Covered by Grant| Apply["Atomic Filesystem Write / Subprocess Exec"]
    Approval -->|Declined| Discard["Discard Diff & Log Rejection"]

    Apply & Discard & Reject --> Journal[("6. Append-Only Audit Journal<br/>~/.local/share/kodiak/journal.jsonl")]
```

---

## Feature Highlights

### Granular Grant Matrix & Destructive Diff Interceptor

Permissions are configured per whitelisted directory and never escalate without explicit session approval:

| Grant | Capabilities |
| :--- | :--- |
| **`READ`** | Inspect files and propose unified diffs only; every modification queues for manual human approval. |
| **`CREATE`** | Everything in `READ`, plus creating new, pre-planned files (never overwrites existing files). |
| **`BUILD`** | Everything in `CREATE`, plus directory creation (`mkdir`) and sandboxed build/test toolchain execution. |
| **`AUTONOMOUS`** | Full read/write/execute within the target project tree, strictly bounded by the global hard deny-list. |

> **Safety Gate:** At any grant level, the **Destructive Diff Interceptor** flags any patch that modifies or deletes **≥ 40%** of an existing file for mandatory manual review.

### Task Story, Undo, and Details

* **Task story:** each task opens with four steps: Plan, Changes, Checks, and Result. Each step has one sentence and one status badge. The Changes step counts written files, added and removed lines, commands, and pending approvals. The Result step names the next action.
* **Details:** all rounds, raw action cards, execution logs, the full file list, and the undo button sit under one **Details** panel. It opens by itself when the task waits for you, fails, or is still running.
* **Plain block reasons:** when a change is blocked, the task card says which rule stopped it, such as **Blocked: ".env" is a protected dotfile. The protected-file rule always blocks dotfiles.** A large deletion shows **Needs review: this changes 62% of the file. The review limit is 40%.** The action card shows the same reason, and the raw enforcer text stays available.
* **Plain audit trail:** the task **Details** panel and Settings show the journal as sentences, such as **14:02 You approved a change to `src/main.ts`.** and **14:03 Kodiak checked the result: pass.** Settings also keeps the raw `journal.jsonl` entries under **Raw journal.jsonl**. The journal stays the only source of truth.
* **Diff viewer:** **Details** lists each changed file as its own collapsible block. Tabs switch between **Changes** (a line-numbered diff), **Before** (the saved copy from before the task), and **After** (the content the task wrote). Changed words are highlighted inside added and removed lines. **Open in editor** uses the system default editor. Tasks from before the undo feature have no saved **Before** copy.
* **Undo this task:** Kodiak saves a copy of each target file before it writes. One click puts the copies back and removes files the task created. The button sits under **Details** and appears only when saved copies exist for that task.
* **Undo storage:** saved copies live in `~/.local/share/kodiak/runs/<task-id>/undo/`. The folder holds `manifest.jsonl` (the path, saved copy, and written hash of each file) and `files/*.bak` (the copies). On Windows the base folder is `%LOCALAPPDATA%\kodiak\runs\<task-id>\undo\`.
* **Undo limits:** the first copy of a file wins, so undo returns the whole task to its state before round one. Undo touches only paths inside the project directory. It does not undo commands that ran, and it removes files, not folders the task created. Each run can be undone once; a later round of the same task starts a new undo group.
* **Later changes are safe:** undo compares each file with the content the task wrote. If a later task or a manual edit changed the file, undo stops, lists the files, and changes nothing until you choose **Undo anyway**. The journal records the undo and its result.
* **Compare two attempts:** **Compare** in the task toolbar lists the other tasks in the same project. Pick one and Kodiak shows both side by side: the plan and its steps, the files each task changed, and each check result. The view uses the task history already on your machine, so no model runs.
* **Shared session recap:** a session **Catch me up** also writes its five lines to `benchbear-data/session-recap.json` in the Kodiak data folder. BenchBear reads them at `GET /session-recap` and shows them in a small card above the tabs, with the model name and the update time. The card says when no recap exists yet. A recap of one task is not shared.
* **Export report:** **Export report** in the task toolbar saves the task as a Markdown file and opens it. The file lists the request, the plan, the files changed, the commands, the check, the result, and any problems. Kodiak builds it from the task record, so no model runs. Reports go to the `reports` folder in the Kodiak data folder, and the project folder does not change.
* **File history:** each file in **Files changed** has **History**. It lists the recent changes to that file from `journal.jsonl` as plain sentences, with the time, the task, and the decision. No second audit store is added.
* **Revert one file:** each file in **What changed** has **Revert this file**. It puts back the saved copy of that file only. The other files from the task stay as they are, and a later **Undo this task** skips the reverted file. If the file changed after the task, the revert stops and asks before it overwrites newer work.
* **What changed:** the full file list lists the files written, lines added and removed, commands that ran, and the verify verdict. Reverted files stay visible in the list. The list sits under **Details**.
* **Project recipes:** the empty workbench shows saved prompts for the active project as small buttons above the prompt box. A click fills the box and does not send. **Edit recipes** opens a dialog to add, change, or remove them. Recipes are stored as memories with the `recipe` tag and the active project scope, so they stay local and persist. They are not sent to the model as task memory and do not show in the Memories sidebar, the `@` picker, or search. The recipe dialog is the only place to manage them. The command palette also opens the dialog with **Project recipes**.
* **Catch me up:** a task toolbar button, and a button on the empty workbench, ask the local fast model for a five-line recap. The task button sums up that task. The empty-workbench button sums up the newest five tasks, so a returned session is quick to read. The card names the model and has a **Close** button. The fast model keeps the recap quick and does not hold the heavy model, so other local work can go on. The model reads task facts only, such as the request, plan steps, files, commands, and the check result. No file content leaves the machine. When the local model is busy with a task, a recap stops at once and asks you to try again after the task ends.
* **Approve by file:** pending change cards now group by file. Each group shows the file path, the number of cards, and one **Approve all safe changes in this file** button. A safe change is a file write or folder create with no safety warning and no large deletion. Commands, requests for access or information, and changes marked for review keep their own **Approve & Execute** button. The backend owns the safe rule. It supplies the count on the button and applies the same list when it writes, so the two cannot differ. When more than one file waits, one **Approve all safe changes** button sits above the file groups and applies every safe card in the task with the same rule. **Approvals** in the top bar opens one panel for the whole project. It lists every pending card, grouped by task and then by file. Each file has the safe-file button, and each card has a **Reject** choice that asks for a short reason. The reason is written into the journal entry, so the audit trail says why the card was rejected. One button at the top approves every safe change in the project, and it shows the count before you click it. The per-task cards do not change. **Approvals** holds the only pending count in the top bar and is the place for safe bulk approval. The Queue drawer keeps a **Review cards** list for picking cards by hand and running the test hook, and a note in that list points to **Approvals**.
* **Suggested next step:** when a project is idle, Kodiak reads its planning files, such as `ROADMAP.md` and `TODO.md`, and offers the first unchecked item in a strip above the prompt box. The strip names the source file. A click fills the prompt box and does not send. Kodiak reads the files again when a task finishes, so the strip does not offer work that the task just did. **Rescan** reads the files again at any time. The scan is local and uses no model. A project with no open checklist item shows no strip.

### Iterative Multi-Round & Conversational Orchestration (v1.2.0)

* **Plan Approval Gate (`pause_after_plan`, enabled by default):** Pauses after Stage 1 so you can inspect the interpreted plan, toggle per-step execution checkboxes, click **Approve & Execute Plan**, submit guidance via **Revise Plan**, or **Discard Plan**.
* **Unified Conversational Thread:** Displays chronological `You` -> `Kodiak` turns with a bottom follow-up composer (`Ctrl+Enter` to send), Stage 3 synthesized `Kodiak Response` blocks, and an explicit **Not yet written to disk** banner whenever write cards await **Approve & Execute**.
* **Per-Stage & Per-Step Recovery:** Re-run from any boundary (**Re-plan**, **Re-execute**, **Re-verify**), retry or revise individual steps (**Retry Step** / **Revise with Feedback**), pause cleanly on **REQUEST** steps (**Provide & Resume** / **Grant & Resume**), use two-phase discovery (`discovery_pass_enabled`), or enable bounded **Auto-Repair** (`auto_repair_enabled`).
* **One Status Line & Docked Workbench Controls:** Cloud, Local, and BenchBear state, the active project and grant, the open task, the approval mode, and a notice count sit in one row. **Details** opens the service, project, task, and notice cards, plus the bridge, health, and task buttons. The 4-segment stage progress bar stays pinned below the status line while you scroll. File discovery scans projects breadth-first with per-subdirectory capping so large `docs/` trees never hide root entrypoints or sibling source folders from Stage 1 (all under Charter § 1 metadata-only isolation).
* **Optional GitHub Releases Update Checker & SHA-256 Verified Downloader:** Disabled by default (`check_for_updates = false`), with opt-in startup checks or manual **Check for Updates** in Settings and About. Verifies downloads from GitHub Releases via SHA-256 into `~/Downloads/kodiak-updates/v<ver>/` and provides copyable install commands (`sudo pacman -U ...` / `sudo dpkg -i ...`) or direct AppImage/Windows installer launching without ever invoking `sudo` or system package managers.

### BenchBear Inventory, Locations, Suppliers, Costs & Thermal Barcodes (v1.3.0)

Integrated directly from **[BenchBear](https://github.com/Aureustaur/BenchBear)** (`benchbear v1.0.0`) inside `BenchBear/`:

* **Portable SQLite Inventory & Markdown Sync:** Stores parts, bins, suppliers, quotes, BOMs, and stock movements in `inventory.db` (`PRAGMA journal_mode = DELETE`, `PRAGMA synchronous = FULL` for clean Nextcloud/Syncthing sync), mirroring atomic `snapshot.json` exports and Markdown tables (`inventory/` and `docs/inventory/`).
* **Storage Locations & Bins:** Structured bin records (`code`, `area`, `rack`, `drawer`, `BIN:<CODE>` barcodes) with per-bin SKU counts, unit totals, and valuation rollups.
* **Suppliers, Costs & Low-Stock Reorder Sheet:** Seeded and custom vendors with multi-supplier quotes, lead times, MPN/supplier SKU tracking, inventory valuation breakdowns (by category, location, and supplier), and a supplier-grouped reorder sheet.
* **URL Product Scraper & Photo/Pinout Picker:** Paste store URLs (Amazon, Adafruit, SparkFun, LCSC, DigiKey, etc.) to extract titles, specs, descriptions, canonical URLs, pack-divided unit costs (with a **Packs / Final Qty / Final Cost** calculator), and product gallery candidates with **Possible Pinout** hints and zoomable **Part Detail** modals.
* **Project BOMs & Atomic Deduction:** Parses `` `SKU` xN `` lines from project Markdown or UI forms, tracks readiness/shortage costs, and deducts complete builds atomically.
* **1D/2D Thermal Labels & Scanning:** Pure-Rust Code 128 and QR generation (`2x1`, `2.25x1.25`, Brother QL `ql62x29`/`ql62x42`, Phomemo sizes, and custom dimensions) in SVG, vector PDF, 203-DPI PNG, and driverless Phomemo ESC/POS `.phomemo` output, plus USB scanner, browser camera, photo upload, and DigiKey/Mouser/LCSC 2D bag resolution.
* **18-Tool Stdio MCP Server:** Built-in `benchbear mcp` (and `BenchBear/mcp/server.py` wrapper) exposing inventory, bin, supplier, valuation, reorder, BOM, label, and barcode scan tools to AI assistants.

<details>
<summary><strong>Standby Failover, Live Model Discovery & Memory Bank (Click to expand)</strong></summary>
<br />

* **Automated Failover Cascade:** Configure an ordered list of standby providers. With explicit privacy consent (`cascade.consent = true`), Kodiak automatically routes planning metadata to secondary endpoints upon primary failure.
* **Interactive Choice Cards:** When cascade is disabled or exhausted, Kodiak pauses the pipeline and surfaces an in-app Choice Card — switch to local Ollama inference (`qwen2.5-coder:7b` or `14b`), retry an alternate provider, or defer the run.
* **Live Model Discovery & Auto-Tiering:** Uses `ModelService.ListModels` for Google AI Studio (Gemini) and standard `/models` endpoints for OpenAI-compatible providers (Groq, OpenRouter, Lumo, Ollama). Discovered models are mapped into `Low`, `Medium`, and `High` execution tiers.
* **Scoped Memory Bank (`@memory-tag`):** Persist architectural decisions, hardware pinouts, and coding conventions per project. Delivery receipts (**Memory Chips**) verify injected context nodes, backed by an append-only decision journal (`~/.local/share/kodiak/journal.jsonl`) and per-run logs (`~/.local/share/kodiak/runs/<task-id>/run.log`).

</details>

<details>
<summary><strong>Ergonomic Desktop UI Features (Click to expand)</strong></summary>
<br />

* **Zero-Jump Scroll Persistence:** Dual-`requestAnimationFrame` (dual-RAF) viewport locking prevents scroll resets during live streaming and background runs.
* **Custom Slim Scrollbars:** Clean dark theme (`docs/THEME.md`) with custom WebKit scrollbars that eliminate bulky GTK stepper collisions.
* **Collapsible Workspace Panels:** Toggle Project Whitelists, Alternate Providers, Memory Bank, and the Local Decision Journal in one keystroke.
* **Right-Click Project Exclusions:** Right-click any project in the left sidebar to exclude it from the active workspace listing (`exclusion_list` in **Settings → Excluded Projects**).
* **Live Custom CSS Styling:** Inject custom styles into the main interface in real-time from **Settings → Custom CSS (Main Window)**, persisted in `config.toml`.

</details>

<div align="right"><a href="#readme-top">↑ Back to top</a></div>

---

## Prebuilt Packages

Download ready-to-run binaries from the [**GitHub Releases**](https://github.com/Aureustaur/Kodiak/releases) page. Select your operating system below for installation commands:

<details open>
<summary><strong>Arch Linux & Derivatives (CachyOS, EndeavourOS, Manjaro)</strong></summary>
<br />

Kodiak provides a split `PKGBUILD` producing the desktop orchestrator (`/usr/bin/kodiak`) and the optional BenchBear companion (`kodiak-benchbear`, installed to `/usr/share/kodiak/benchbear/`).

```bash
# Install both Core Orchestrator and BenchBear Inventory & Wiki Companion
sudo pacman -U kodiak-1.4.0-1-x86_64.pkg.tar.zst kodiak-benchbear-1.4.0-1-x86_64.pkg.tar.zst

# Or install Core Orchestrator only
sudo pacman -U kodiak-1.4.0-1-x86_64.pkg.tar.zst
```

To build and install directly from source via `makepkg` / `make`:

```bash
git clone https://github.com/Aureustaur/Kodiak.git
cd Kodiak
make install
```

</details>

<details>
<summary><strong>Linux Universal AppImage</strong></summary>
<br />

Single standalone binary with zero dependencies — works on all modern Linux distributions:

```bash
chmod +x Kodiak_1.4.0_amd64.AppImage
./Kodiak_1.4.0_amd64.AppImage
```

</details>

<details>
<summary><strong>Debian / Ubuntu (.deb)</strong></summary>
<br />

```bash
sudo dpkg -i dist/deb/kodiak_1.4.0-1_amd64.deb dist/deb/kodiak-benchbear_1.4.0-1_amd64.deb
sudo apt-get install -f
```

</details>

<details>
<summary><strong>Windows 10 & 11 (NSIS Setup Installers)</strong></summary>
<br />

Two Windows NSIS installers are published on [GitHub Releases](https://github.com/Aureustaur/Kodiak/releases):

* **Full Bundle (With BenchBear):** **`Kodiak_1.4.0_x64-with-benchbear-setup.exe`**
  * Packages the **Kodiak** desktop orchestrator, the BenchBear project wiki runner (`kodiak-benchbear.exe`), and the **[BenchBear](https://github.com/Aureustaur/BenchBear)** inventory & barcode binary (`benchbear.exe`).
  * Zero Python or pip setup required: includes an embedded MkDocs Material runtime, Sync API, SQLite inventory hub, and automated catalog generator.
* **Core Orchestrator Only (Without BenchBear):** **`Kodiak_1.4.0_x64-without-benchbear-setup.exe`**
  * Smaller installer containing only the **Kodiak** desktop orchestrator without bundled **BenchBear** resources.

**Windows Prerequisites:**
1. Install [Ollama for Windows](https://ollama.com/download/windows) (running on `http://127.0.0.1:11434`).
2. Pull the required local models in PowerShell:
   ```powershell
   ollama pull llama3.2:3b
   ollama pull qwen2.5-coder:7b
   ```
3. Microsoft Edge WebView2 runtime (pre-installed on Windows 10/11).

**Building from Source on Windows:**
```powershell
git clone [https://github.com/Aureustaur/Kodiak.git](https://github.com/Aureustaur/Kodiak.git)
cd Kodiak
npm install
npm run build
python scripts/build_windows_wiki.py
cargo tauri build --bundles nsis
```

</details>

<details>
<summary><strong>Systemd User Service Integration (Linux Wiki Daemon)</strong></summary>
<br />

`kodiak-benchbear` ships an opt-in systemd user unit at `/usr/lib/systemd/user/benchbear.service`. Start it via the Kodiak UI or manually from your terminal:

```bash
systemctl --user daemon-reload
systemctl --user start benchbear.service

# Optional: Enable automatically at login
systemctl --user enable --now benchbear.service
```

</details>

---

## Quick Start (From Source)

### 1. Prerequisites
* **[Rust](https://rustup.rs/)** `1.78+` & **[Node.js](https://nodejs.org/)** `v20+`
* **[Ollama](https://ollama.com/)** running locally
* **Linux:** Tauri v2 WebKitGTK headers (`webkit2gtk-4.1`)

### 2. Pull Local Models & Build

```bash
# 1. Pull required Ollama models
ollama pull llama3.2:3b
ollama pull qwen2.5-coder:7b
ollama pull qwen2.5-coder:14b

# 2. Clone and install frontend dependencies
git clone [https://github.com/Aureustaur/Kodiak.git](https://github.com/Aureustaur/Kodiak.git)
cd Kodiak
npm install

# 3a. Run in development mode (with hot-reload)
npm run tsc && cargo tauri dev

# 3b. Or build optimized production binaries
npm run build && cargo tauri build
```

The compiled binary is output to `src-tauri/target/release/kodiak`. A default configuration is created at `~/.config/kodiak/config.toml` on first launch.

<div align="right"><a href="#readme-top">↑ Back to top</a></div>

---

## BenchBear Companion (`kodiak-benchbear`)

![Kodiak BenchBear Interface](docs/screenshots/wiki.png)

For makers, embedded engineers, and polyglot developers, project catalogs fragment quickly across Git repositories, datasheets, parts bins, and BOM spreadsheets. **BenchBear** is an optional, 100% local companion subsystem (packaged as `kodiak-benchbear`) that monitors your project directories, indexes schematics/manuals, uses local Ollama models to generate standardized documentation, and embeds the standalone **[BenchBear](https://github.com/Aureustaur/BenchBear)** Rust inventory, storage bin, supplier, cost, BOM, and thermal barcode engine.

> **Standalone Project:** The inventory, locations, suppliers, costs, BOM, and barcode label engine is developed in **[github.com/Aureustaur/BenchBear](https://github.com/Aureustaur/BenchBear)** and synced directly into Kodiak's `BenchBear/` subsystem.

### BenchBear Operations

| Operation | Kodiak BenchBear Tab Button | CLI Command |
| :--- | :--- | :--- |
| Start wiki & BenchBear services | `Start BenchBear Server` | `wiki.sh start` |
| Open embedded Inventory Hub | `Inventory Hub` | `xdg-open http://127.0.0.1:8090` |
| Rescan & export inventory/nav | `Sync Catalog` | `wiki.sh sync` |
| Index PDFs & schematics | `Rebuild Assets` | `wiki.sh rebuild` |
| Generate docs via AI | `AI Build Doc` | `python build_wiki.py --project <name>` |
| Generate thermal barcode labels | Label Studio in Inventory Hub | `wiki.sh labels --kind part --id <SKU> --out label.pdf` |
| Run BenchBear MCP stdio server | — | `benchbear mcp` (or `BenchBear/mcp/server.py`) |
| Stop wiki & inventory services | `Stop` | `wiki.sh stop` |
| Open in system browser | `External` / `Hub :8090` | `xdg-open http://benchbear.localhost:8000` |

<details>
<summary><strong>View Wiki & BenchBear Architecture Diagram & Pipeline (Click to expand)</strong></summary>
<br />

```text
┌────────────────────────────────────────────────────────────────────────┐
│                           KODIAK DESKTOP APP                           │
│  [Workbench]   [BenchBear Tab (Wiki :8000 / Hub :8090)]  [Settings]│
└───────────────────────┬────────────────────────────────────────────────┘
                        │ Embeds via iframe or launches in system browser
                        ▼
┌────────────────────────────────────────────────────────────────────────┐
│                   WIKI WEB SERVER (Port 8000)                          │
│  MkDocs Material • Explorer + Inventory Strip • Embedded Inventory Hub │
│  http://benchbear.localhost:8000   (fallback: http://127.0.0.1:8000)            │
└──────────▲──────────────────────────────────────▲──────────────────────┘
           │ Serves compiled HTML & assets        │ Embeds /inventory-hub/
┌──────────┴───────────────────────────┐ ┌────────┴──────────────────────┐
│      SYNC & ASSET API (Port 8765)    │ │ BENCHBEAR RUST HUB (Port 8090)│
│  Python daemon (sync_api.py)         │ │ benchbear (SQLite + Axum)     │
│  • Monitors projects_dir             │ │ • Parts, bins, suppliers, BOMs│
│  • Manages project_overrides.json    │ │ • URL scraper & cost rollups  │
│  • Serves project files & Smart Tune │ │ • Code 128/QR labels & scan   │
└──────────▲───────────────────────────┘ │ • 18-tool stdio MCP server    │
           │                             └───────────────────────────────┘
┌──────────┴─────────────────────────────────────────────────────────────┐
│                   LOCAL AI DOCUMENTATION GENERATOR                     │
│  Local Ollama Engine (qwen2.5-coder:7b / llama3.2:3b)                  │
│  • Reads codebases, Git logs, pin definitions, wiring notes            │
│  • Synthesizes structured Markdown: Overview, BOM, Pinouts, Setup      │
│  • Zero cloud cost, zero third-party data exfiltration                 │
└────────────────────────────────────────────────────────────────────────┘
```

#### Five-Component Pipeline
1. **MkDocs Material Documentation Engine (Port 8000):** Compiles structured Markdown into a fast static web app with instant search, category filtering, dark slate & burnt orange theme, live inventory KPI strip, and embedded `inventory-hub/` view.
2. **[BenchBear](https://github.com/Aureustaur/BenchBear) Rust Inventory & Barcode Engine (Port 8090):** Single Rust binary (`benchbear`) managing portable SQLite storage (`inventory.db`), atomic `snapshot.json` and Markdown exports, bin locations, multi-supplier quotes, URL product scraping, BOM cost rollups, Code 128/QR thermal labels (SVG/PDF/PNG/Phomemo), barcode decoding, and an 18-tool stdio MCP server.
3. **Sync & Asset Daemon (Port 8765):** Local Python REST service (`sync_api.py`) that discovers directories, serves raw project media/files, and preserves manual overrides in `project_overrides.json`.
4. **Automated Directory Scanner (`wiki.sh sync` / `make_wiki.py`):** Exports BenchBear inventory Markdown tables, traverses your projects root, auto-categorizes repositories, and regenerates `projects.json` and `mkdocs.yml`.
5. **Local AI Documentation Generator (`build_wiki.py`):** Feeds directory structures, code comments, and README excerpts to local Ollama (`qwen2.5-coder:7b`) to generate standardized engineering docs.

#### Integration & Security Boundaries
* **Strictly Optional:** Install `kodiak` standalone without `kodiak-benchbear`; the BenchBear tab hides cleanly when absent.
* **Zero-Sudo Hostname (`benchbear.localhost`):** Mapping `127.0.0.1 benchbear.localhost` in `/etc/hosts` happens only with explicit consent; otherwise falls back to `http://127.0.0.1:8000`.
* **Writable User Data Fallback:** Packaged installs under `/usr/share/kodiak/benchbear/` automatically store SQLite inventory data and snapshots in `~/.local/share/kodiak/benchbear-data/` (or `%LOCALAPPDATA%\kodiak\benchbear-data` on Windows) unless overridden by `data_dir` in `wiki.toml`.

</details>

---

## Workflow & Keyboard Shortcuts

1. **Scope Workspace (`Ctrl + K`):** Select a whitelisted project directory in the sidebar or the command palette, and verify its grant level (`READ`, `CREATE`, `BUILD`, `AUTONOMOUS`).
2. **Submit Task (`Ctrl + Enter`):** Enter a plain-language prompt (use `@memory-tag` to inject pinouts or specs).
3. **Local Inspection & Cloud Plan:** `llama3.2:3b` summarizes local files at zero token cost; sanitized metadata goes to Proton Lumo (or standby cascade) for planning.
4. **Local Code Drafting:** Local `qwen2.5-coder:7b` / `14b` workers inspect source trees and draft unified diffs.
5. **Audit & Apply (`Ctrl + Shift + A`):** Review diffs and any Destructive Diff warnings in the open task, then approve the first pending change. `Ctrl + Shift + D` rejects it.

<details>
<summary><strong>Full Keyboard Shortcut Reference (Click to expand)</strong></summary>
<br />

| Shortcut | Action |
| :--- | :--- |
| `Ctrl + K` | Open or close the command palette |
| `Ctrl + Enter` | Submit the current task prompt |
| `Ctrl + Shift + A` | Approve the first pending change in the open task |
| `Ctrl + Shift + D` | Reject the first pending change in the open task |
| `Ctrl + 1` | Open the **Workbench** tab |
| `Ctrl + 2` | Open the **Dashboard** tab |
| `Ctrl + 3` | Open the **BenchBear** tab (when installed) |
| `Ctrl + 4` | Open the **Settings** tab |
| `Ctrl + 5` | Open the **About** tab |
| `Ctrl + L` | Open the run log of the current task |
| `Ctrl + W` | Open the **BenchBear** tab (when installed) |
| `Ctrl + ,` | Open the **Settings** tab |
| `Esc` | Close the command palette, the context menu, the open dialog, the recipe dialog, the Wiki setup wizard, or the queue drawer |

Open this list inside the app: press `Ctrl + K` and choose **Keyboard shortcuts**.

The command palette also searches task prompts, task titles, memories, and journal entries from one box. Journal results appear after two typed characters. Choose a journal result to open its task, or the Settings audit trail for system entries.

</details>

---

## Configuration Reference

Kodiak generates default configuration files on first launch. Expand the sections below for complete, annotated production examples:

<details>
<summary><strong>1. Core Orchestrator — <code>~/.config/kodiak/config.toml</code> (Click to expand)</strong></summary>
<br />

```toml
# Kodiak v1.4.0 Core Orchestrator Configuration

[general]
theme = "kodiak-dark"
journal_path = "~/.local/share/kodiak/journal.jsonl"
runs_dir = "~/.local/share/kodiak/runs"
run_log_level = "info"          # Options: "debug" | "info" | "warn" | "error"
run_log_max_mb = 50             # Max disk usage for per-run diagnostic logs
run_log_keep_runs = 20          # Recent run logs retained (journal.jsonl is never pruned)
destructive_diff_threshold = 0.40
pause_after_plan = true         # Pause after Stage 1 for step selection, approval, or revision
pause_on_request = true         # Pause Stage 2 at REQUEST cards until answered/granted
discovery_pass_enabled = true   # Two-phase read-only discovery before multi-file implementation
auto_repair_enabled = false     # Bounded automatic repair loop on Verify FAIL or shell errors
max_auto_repair_rounds = 2      # Max automatic repair iterations when auto_repair_enabled = true
check_for_updates = false       # Opt-in GitHub Releases update check on startup (off by default)

# Project Exclusions (managed via sidebar right-click or Settings -> Excluded Projects)
exclusion_list = [
  "~/Nextcloud/Projects/archived-experiment"
]

# Custom CSS Overrides (managed via Settings -> Custom CSS)
custom_css = """
/* Injected live into the desktop interface at runtime */
"""

[primary_provider]
name = "lumo"
protocol = "openai-compat"
base_url = "[http://127.0.0.1:3003/v1](http://127.0.0.1:3003/v1)"
tier_low = "lumo-lite"
tier_medium = "lumo"
tier_high = "lumo-max"
timeout_secs = 120

[local_delegation]
pipeline_id = "local-delegation_local-ollama"
ollama_base_url = "[http://127.0.0.1:11434](http://127.0.0.1:11434)"
summary_model = "llama3.2:3b"            # Zero-cloud-token file & log summarizer
worker_model_fast = "qwen2.5-coder:7b"   # Standard local diff & code generation
worker_model_deep = "qwen2.5-coder:14b"  # Heavy refactoring & Choice Card fallback
max_context_tokens = 32768

[cascade]
enabled = true
consent = true                           # Explicit consent to route prompts to standby providers on failure
order = ["gemini", "groq", "openrouter"]
allow_choice_card_on_exhaustion = true

[[alternate_providers]]
id = "gemini"
label = "Google AI Studio (Gemini)"
discovery_mode = "google-native"         # Uses native ModelService.ListModels
base_url = "[https://generativelanguage.googleapis.com/v1beta/openai/](https://generativelanguage.googleapis.com/v1beta/openai/)"
api_key_env = "GEMINI_API_KEY"
tier_low = "gemini-3.0-flash"
tier_medium = "gemini-3.0-flash"
tier_high = "gemini-2.5-pro"

[[alternate_providers]]
id = "groq"
label = "Groq Cloud"
discovery_mode = "openai-models"         # Queries the standard /v1/models endpoint
base_url = "[https://api.groq.com/openai/v1](https://api.groq.com/openai/v1)"
api_key_env = "GROQ_API_KEY"
tier_low = "llama-3.1-8b-instant"
tier_medium = "llama-3.3-70b-versatile"
tier_high = "qwen-2.5-coder-32b"

[[alternate_providers]]
id = "openrouter"
label = "OpenRouter"
discovery_mode = "openai-models"
base_url = "[https://openrouter.ai/api/v1](https://openrouter.ai/api/v1)"
api_key_env = "OPENROUTER_API_KEY"
tier_low = "google/gemini-3.0-flash"
tier_medium = "anthropic/claude-3.5-sonnet"
tier_high = "deepseek/deepseek-r1"

# Granular Project Whitelist Matrix
# Valid grant levels: "READ" | "CREATE" | "BUILD" | "AUTONOMOUS"
[[whitelist]]
path = "~/Nextcloud/Projects/kodiak"
grant = "BUILD"
memory_scope = "kodiak-core"

[[whitelist]]
path = "~/Nextcloud/Projects/embedded-firmware"
grant = "CREATE"
memory_scope = "firmware-hardware"

[[whitelist]]
path = "~/Nextcloud/Projects/datasheets"
grant = "READ"
memory_scope = "hardware-docs"

[security]
# Hard deny-list: globally enforced, even under AUTONOMOUS grant
hard_deny_patterns = [
  "**/.git/**",
  "**/.env*",
  "**/credentials.json",
  "**/*.pem",
  "**/*.key",
  "~/.ssh/**",
  "~/.aws/**",
  "~/.gcp/**",
  "~/.config/gcloud/**",
  "~/.bashrc",
  "~/.zshrc",
  "/etc/**",
  "/root/**"
]
```

</details>

<details>
<summary><strong>2. BenchBear — <code>~/.config/benchbear/wiki.toml</code> (Click to expand)</strong></summary>
<br />

BenchBear’s wiki and inventory subsystem reads configuration from `~/.config/benchbear/wiki.toml` or `./wiki.toml`, and preserves manual metadata edits in `~/.config/benchbear/project_overrides.json`.

```toml
# Kodiak BenchBear Configuration (~/.config/benchbear/wiki.toml)

site_name = "BenchBear"
projects_dir = "~/Nextcloud/Projects"
data_dir = "~/.local/share/kodiak/benchbear-data"
site_domain = "benchbear.localhost"              # Zero-sudo fallback to 127.0.0.1:8000 if unmapped in /etc/hosts

ollama_url = "http://127.0.0.1:11434"
ollama_model = "qwen2.5-coder:7b"       # Primary local model for AI Build Doc synthesis

port_web = 8000                         # MkDocs Material documentation server port
port_api = 8765                         # Python Sync & Asset REST API daemon port
port_inventory = 8090                   # BenchBear Rust Inventory & Barcode Hub port

default_currency = "USD"
default_label_preset = "2x1"            # 2x1 | 2.25x1.25 | ql62x29 | ql62x42
overrides_file = "~/.config/benchbear/project_overrides.json"
```

</details>

---

## FAQ

<details>
<summary><strong>Does my source code ever leave my machine?</strong></summary>
<br />
No. Cloud models only ever receive sanitized structural metadata and architectural summaries — never raw file contents. All raw file reads, code generation, and diff drafting happen locally via Ollama.
</details>

<details>
<summary><strong>What happens when my cloud quota runs out mid-task?</strong></summary>
<br />
Nothing is lost. Kodiak either fails over automatically to your configured cascade providers (with prior consent) or pauses and displays an interactive Choice Card so you can switch to local Ollama execution or defer the run.
</details>

<details>
<summary><strong>Can Kodiak modify my dotfiles or SSH keys?</strong></summary>
<br />
No. The hard deny-list is globally enforced — even in <code>AUTONOMOUS</code> mode — and cannot be bypassed from the UI.
</details>

<details>
<summary><strong>Do I have to install the BenchBear companion?</strong></summary>
<br />
No. It is completely optional. Without it, Kodiak runs as a standalone coding orchestrator and automatically hides the Wiki tab.
</details>

<details>
<summary><strong>Can I undo a task?</strong></summary>
<br />
Yes. Before Kodiak writes a file, it saves a copy. The **Undo this task** button under <strong>Details</strong> puts the copies back and removes files the task created. Saved copies live in <code>~/.local/share/kodiak/runs/&lt;task-id&gt;/undo/</code>, or <code>%LOCALAPPDATA%\kodiak\runs\&lt;task-id&gt;\undo\</code> on Windows.
<br /><br />
The limits: undo returns each file to its state before the whole task, because the first copy wins. It touches only paths inside the project directory. It does not undo commands that ran, and it removes files, not folders the task created. If a later task or a manual edit changed a file, undo stops and lists the files. Choose **Undo anyway** to overwrite them. Each run can be undone once, and the journal records the result.
</details>

<details>
<summary><strong>Which operating systems and desktop environments are supported?</strong></summary>
<br />
Kodiak supports native Linux desktops via WebKitGTK (<code>webkit2gtk-4.1</code>) with packaged builds for Arch/CachyOS, Debian/Ubuntu, and universal AppImage, as well as Windows 10 & 11 via Microsoft Edge WebView2.
</details>

---

## Contributing & Security

Bug reports, security reviews, and pull requests are welcome at [github.com/Aureustaur/Kodiak](https://github.com/Aureustaur/Kodiak).

1. Fork the repository and create a feature branch.
2. Run `npm run tsc && cargo tauri dev` to verify your changes compile and pass checks.
3. For behavioral changes, update `DECISIONS.md` and relevant documentation.
4. Submit a Pull Request against `main` with a clear summary of changes.

> **Security Vulnerability Reporting:** Found a vulnerability touching the grant matrix, deny-list, or filesystem boundaries? **Do not open a public issue.** Please report it privately via [GitHub Security Advisories](https://github.com/Aureustaur/Kodiak/security/advisories).

---

## License & Acknowledgements

Copyright © 2026 **Aureus K'Tharr**. Licensed under the **[Apache License, Version 2.0](http://www.apache.org/licenses/LICENSE-2.0)**.

<details>
<summary><strong>View Full Acknowledgements, AI Collaborators & Open-Source Stack (Click to expand)</strong></summary>
<br />

### Primary Author & Systems Architecture
* **Aureus K'Tharr** — Creator, systems architecture, security model design, multi-platform packaging, and engineering direction.

### AI Model Collaborators
* **Proton Lumo** — Privacy-first collaborative peer and debugging partner via the local `lumo-tamer` bridge.
* **Google Gemini Models** — DeepMind Antigravity agentic orchestration, Gemini 2.5 Pro and Gemini 2.5 Flash for architectural reasoning, multi-tier delegation design patterns, and autonomous verification workflows.
* **OpenAI ChatGPT & o-Series Models** — Architectural planning, systems engineering, reasoning, and core implementation.
* **Anthropic Claude Models** — Claude 3.7 Sonnet and Claude 3.5 Sonnet for deep analytical reasoning, architectural synthesis, and test scaffolding.
* **Local Ollama Models** — `llama3.2:3b`, `qwen2.5-coder:7b`, and `qwen2.5-coder:14b` running offline on local hardware for zero-cloud-token code drafting, diff inspection, compiler log digestion, register map extraction, and syntax verification.

### Core Technologies, Languages & Runtimes
* **Python Ecosystem:** [Python 3](https://www.python.org/), [MkDocs](https://www.mkdocs.org/) & [MkDocs Material](https://squidfunk.github.io/mkdocs-material/), [PyInstaller](https://pyinstaller.org/), PyYAML, and Jinja2.
* **Rust Ecosystem:** [Rust](https://www.rust-lang.org/), [Tauri v2](https://v2.tauri.app/), [Tokio](https://tokio.rs/), Reqwest, Serde & `serde_json`, Sysinfo, Notify, Chrono, and `parking_lot`.
* **Web & Interface:** [TypeScript](https://www.typescriptlang.org/), [Vite](https://vitejs.dev/), HTML5, and modern CSS3 custom properties.
* **Platform Packaging & Tooling:** Arch Linux / CachyOS (`pacman`, `makepkg`), Debian / Ubuntu (`dpkg-deb`), [AppImageKit](https://github.com/AppImage/AppImageKit), and [NSIS](https://nsis.sourceforge.io/).
* **Hardware & Inference:** NVIDIA CUDA & `nvidia-smi` GPU telemetry, and the [Ollama](https://ollama.com/) local inference runtime.

</details>

### Reference Dev Machine ("Frank")

You do not need a multi-GPU workstation or enterprise server rack to build and run Kodiak. The entire system was built and runs daily on **Frank**, a compact 13-inch laptop with 6 GB of VRAM:

| Component | Specification |
| :--- | :--- |
| **System** | ASUS ProArt PX13 (13-inch laptop) |
| **CPU** | AMD Ryzen AI 9 HX 370 (12 cores / 24 threads, Radeon 890M iGPU) |
| **GPU** | NVIDIA GeForce RTX 4050 Laptop GPU (6 GB VRAM) |
| **Memory** | 32 GB System RAM |
| **Storage** | 2 TB NVMe SSD |
| **Operating System** | CachyOS Linux (Arch-based, KDE Plasma) |
| **Local AI Stack** | Ollama (`llama3.2:3b`, `qwen2.5-coder:7b` in-VRAM, `qwen2.5-coder:14b` hybrid offload) |

<div align="center">
  <br />
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/bear-built-logo-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/bear-built-logo-light.png" />
    <img src="assets/bear-built-logo-dark.png" alt="Bear Built" width="180" />
  </picture>
  <p><strong>Created and Engineered by Aureus K'Tharr</strong></p>
  <p><a href="#readme-top">↑ Back to top</a></p>
</div>
