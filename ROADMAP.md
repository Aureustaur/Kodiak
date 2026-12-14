# Kodiak Roadmap

This roadmap lists how Kodiak becomes more useful, smoother to use, and easier to follow.
It is a working document. Each phase ships as one or more small releases.

## Status Legend

- `[ ]` Not started
- `[~]` In progress
- `[x]` Done

## Rules For Every Slice

1. Keep the local-first model. Cloud models plan. Local models build. Raw code stays home.
2. Use plain words in the interface. Keep formal terms in the docs.
3. One idea per screen. If two panels show the same status, merge them.
4. Every slice ends with a passing build and a short changelog entry.
5. No emojis in code, UI, docs, or release notes.

---

## Phase 1: Trust And Clarity

Goal: the user can try a change and reverse it. The user can see what a task did without reading logs.
Target release: v1.4.0

- [x] **1.1 Undo a task.**
  Save a copy of every target file before Kodiak writes it. Add an **Undo this task** button that puts the copies back and removes files the task created.
  Saved copies live in `runs/<task-id>/undo/`. The journal records the undo.
  The button appears only when saved copies exist for that task, so older tasks show no broken action. The task also stores a hash of the content it wrote. Before undo restores or removes a file, it checks the current content. If a later task or the user changed the file, undo stops, lists the files, and changes nothing. The user can then choose **Undo anyway**.
- [x] **1.2 What changed card.**
  Show one block for each finished task: files written, lines added and removed, commands run, and the verify verdict.
  The block replaces the need to scan rounds and action cards for a summary.
- [x] **1.3 Undo in the docs.**
  Add the undo behavior, its limits, and the storage path to the README and the FAQ.
  The README feature list gives the behavior, the limits, and the storage path. The FAQ answers **Can I undo a task?** with the same facts.

Done when: a user can apply a multi-file task, undo it, and see the original files again. The verify step and the journal still agree with the result.

---

## Phase 2: Move Faster

Goal: reach any project, task, memory, or setting in one or two actions.
Target release: v1.5.0

- [x] **2.1 Make the documented shortcuts real.**
  `Ctrl+1` to `Ctrl+5` open the five tabs. `Ctrl+L` opens the run log. `Ctrl+,` opens Settings. `Ctrl+W` opens BenchBear. `Ctrl+Shift+A/D` approve or reject the first pending change in the open task. `Esc` closes the palette and the open dialogs. The README table lists only these shortcuts.
- [x] **2.2 Command palette (`Ctrl+K`).**
  One search box for projects, tasks, memories, settings, and actions. Type a few letters, press Enter, and go.
- [x] **2.3 One status line.**
  The health strip, the conversation header, the posture text, and the banners repeat the same state.
  They now share one row: Cloud, Local, and BenchBear state, project, grant, open task, approval mode, and a notice count. **Details** opens the services, project, task, and full notice list.
- [x] **2.4 First-run checklist.**
  The Workbench shows four steps: start the bridge, install the models, add a project, run the first task. Each step shows **Done** when it is complete, and the card hides when all four are done. The checklist carries the first-run prompts, so the status line does not repeat them. **Hide for now** closes it, and the command palette can open it again.

Done when: a new user reaches the first plan in under five minutes, and a returning user can jump to any item by keyboard.

---

## Phase 3: Understand At A Glance

Goal: the user reads one story, not four layers of panels.
Target release: v1.5.x

- [x] **3.1 Story view.**
  The default view for a task is one story card with four steps: Plan, Changes, Checks, and Result. Each step has one sentence and one status. Rounds, action cards, execution logs, the full diff list, and undo live under one **Details** panel, which opens by itself when the task needs you or is still running.
- [x] **3.2 Real diff viewer.**
  **Details** now lists each changed file in its own collapsible block. Each block has **Changes**, **Before**, and **After** tabs, old and new line numbers, word-level highlight inside added and removed lines, and **Open in editor**. Before content comes from the saved undo copy. After content comes from the content the task wrote. The old flat colored block in `renderDiffLines` is replaced.
- [x] **3.3 Say why it blocked.**
  The task card and the action card now name the rule in plain words. Protected dotfiles and system paths name the protected-file or protected-path rule. Large deletions name the change percentage and the current review limit. The raw enforcer reason stays on the action card.
- [x] **3.4 Plain audit trail.**
  The task **Details** panel and the Settings audit trail read `journal.jsonl` as plain sentences with a time for each entry. Verify results now write a `verification_result` entry, so the trail includes checks. The Settings panel keeps the raw entries under **Raw journal.jsonl**. `journal.jsonl` remains the only source of truth.
- [x] **3.5 Global search.**
  The command palette now searches task prompts, task titles, memories, and journal entries from one box. A typed query searches the whole task history, and task results show a prompt snippet. Journal results match the plain sentence, the raw reason, the path, and the decision, and open the task or the Settings audit trail. The default palette stays short because journal results need two typed characters.

Done when: a user can explain what a task did to a colleague without opening a log file.

---

## Phase 4: Do More Per Task

Goal: Kodiak helps at the start of work, not only after a prompt.
Target release: v1.6.0

- [x] **4.1 Project recipes.**
  Save short prompts per project: "run the tests", "review the last commit", "fix lint".
  They show as buttons above the prompt box, and a click fills the box without sending. **Edit recipes** opens a small dialog to add, change, or remove them. Recipes are stored as memories with the `recipe` tag and the active project scope, so they persist and stay local. The command palette also opens the dialog.
- [x] **4.2 Next-step suggestion.**
  On an idle project, read the roadmap, TODOs, and open plan items. Offer one suggested next step as a button.
  The scan is local and needs no model. It reads the planning files, takes the first unchecked item, and shows its text in a strip above the prompt box with its source file. A click fills the prompt box and does not send. **Rescan** reads the files again.
- [x] **4.3 Catch me up.**
  Summarize a long task or a returned session in five lines with a local model.
  **Catch me up** sits in the task toolbar for one task, and in the empty workbench for the newest tasks. It reads the task facts or the last five tasks and asks the local model for exactly five plain lines. No file content leaves the machine. The card shows the model name and has a **Close** button.
- [x] **4.4 Approve by file.**
  Group pending cards per file. Add "approve all safe changes in this file".
  Pending write cards now sit in one block per file, with the file path, the count, and one **Approve all safe changes in this file** button. A card is safe when it is a create, overwrite, or mkdir with no safety warning and no large deletion. Execute and request cards, and cards with a caution chip, keep their own buttons. The Rust code owns the safe rule: it supplies the count on the button and applies the same list when it writes. When more than one file waits, one task-level **Approve all safe changes** button applies every safe card in the task, file by file, with the same rule.
- [x] **4.5 Revert one file, not the whole task.**
  Undo a single file from the What changed card. Phase 1 already stores the copies.
  Each file row in **What changed** now has **Revert this file**. It puts back that file's saved copy and leaves the other files as they are. The file's entry leaves the undo record, so a later **Undo this task** does not touch it again. A file that changed after the task stops the revert until the user chooses **Revert anyway**. The journal records the revert.

Done when: the user can start a day of work from a project button, not from a blank prompt.

---

## Later Ideas

These are useful but need a design pass first.

- Shared session recap between Kodiak and BenchBear. Started. Design: Kodiak writes `benchbear-data/session-recap.json` after a session **Catch me up** (time, model, five lines). BenchBear serves `GET /session-recap` from that file with a short cache header, and returns an empty list when the file is missing. No network call and no new service. Done: the BenchBear inventory page reads `GET /session-recap` and shows the five lines in a small card above the tabs, with the model name and the update time. The card says when no recap exists yet.
- A side-by-side compare of two task attempts in the same project. Done. **Compare** in the task toolbar asks for the other task in the same project, then shows two columns with the plan and steps, the files, and the check result. It reads the loaded history only, so no model runs and nothing leaves the machine.
- One approval panel for the whole project. Done: **Approvals** in the top bar lists every pending card in the active project, grouped by task and file, with the safe-file button on each file and a reject choice on each card that asks for a short reason and writes it into the journal. One button at the top approves every safe change in the project with the same rule, and shows the count before the click. **Approvals** holds the only pending count in the top bar. The Queue drawer keeps its **Review cards** list for picking cards by hand and running the test hook, and a note there points to **Approvals**. The task view keeps its own cards.
- A run history per file: which task changed it and when. Done: **History** on each file in **Files changed** reads `journal.jsonl` and lists the recent changes with plain sentences. No new store is added.
- A plain-language report export (Markdown or PDF) for a task. Done as Markdown: **Export report** saves the task as a Markdown file in the Kodiak data folder and opens it. No model is used, and the project is not touched.

## Not Planned

- Cloud storage of source code.
- Silent writes without a grant, a backup, or a journal entry.
- Package manager or `sudo` calls from the app.
