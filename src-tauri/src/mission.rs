//! Missions: turn one user prompt into a run of queue steps that is planned one
//! step at a time from the project's own planning documents (roadmap.md, todo.md, ...).
//!
//! Kodiak stays local-first: the planner only picks the next step. Each step still
//! runs through the normal interpret/execute/verify pipeline with the same grant
//! matrix, approval cards, and deny list.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

/// Default number of steps a mission may plan when the user gives no limit.
pub const DEFAULT_MAX_STEPS: usize = 8;
/// Hard upper bound so one prompt can never queue an unbounded amount of work.
pub const MAX_STEPS_LIMIT: usize = 20;
/// Per-document character cap sent to the planner.
pub const MAX_DOC_CHARS: usize = 24_000;
/// Total character cap across all documents sent to the planner.
pub const MAX_TOTAL_DOC_CHARS: usize = 60_000;
/// Event channel that carries the mission list to the UI.
pub const MISSION_EVENT_CHANNEL: &str = "kodiak://mission-event";

/// Planning documents Kodiak looks for, in priority order, relative to the project root.
const DOC_CANDIDATES: &[&str] = &[
    "roadmap.md",
    "ROADMAP.md",
    "docs/roadmap.md",
    "docs/ROADMAP.md",
    "todo.md",
    "TODO.md",
    "docs/todo.md",
    "docs/TODO.md",
    "tasks.md",
    "TASKS.md",
    "docs/tasks.md",
    "docs/TASKS.md",
    "backlog.md",
    "BACKLOG.md",
    "docs/backlog.md",
    "plan.md",
    "PLAN.md",
    "docs/plan.md",
    "next.md",
    "NEXT.md",
];

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MissionStepPlan {
    #[serde(default)]
    pub title: String,
    /// Self-contained instruction for one queue step.
    #[serde(default)]
    pub prompt: String,
    /// Where in the project documents this step comes from, if anywhere.
    #[serde(default)]
    pub source: Option<String>,
}

/// One planner answer: the next step, or a note that the list is empty.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct NextStepPlan {
    #[serde(default)]
    pub summary: String,
    /// The next step, when the planner found work.
    #[serde(default)]
    pub step: Option<MissionStepPlan>,
    /// True when no work is left on the list.
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone)]
pub struct MissionDoc {
    pub path: String,
    pub content: String,
    pub truncated: bool,
}

/// One finished step, as given to the planner so it does not plan it again.
#[derive(Debug, Clone)]
pub struct DoneStep {
    pub step: usize,
    pub title: String,
    pub prompt: String,
    pub source: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MissionStatus {
    /// Still running, or waiting to plan its next step.
    Active,
    /// The planner found no work left, or the step limit was reached.
    Completed,
    /// A step failed, was stopped, or the planner could not answer.
    Stopped,
    /// The user stopped the mission.
    Cancelled,
}

impl Default for MissionStatus {
    fn default() -> Self {
        Self::Active
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MissionStepRecord {
    pub step: usize,
    pub title: String,
    /// The instruction the step was queued with.
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub queue_id: Option<String>,
    /// Mirrors the queue item status: queued, interpreting, completed, failed, ...
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MissionRecord {
    pub mission_id: String,
    /// The prompt the user typed to start the mission.
    pub goal: String,
    /// One-line statement of the whole mission.
    pub summary: String,
    pub project_root: String,
    /// Document paths the user asked for. Empty means the default candidates.
    #[serde(default)]
    pub doc_paths: Vec<String>,
    pub max_steps: usize,
    #[serde(default)]
    pub status: MissionStatus,
    #[serde(default)]
    pub steps: Vec<MissionStepRecord>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    /// True while a planner call is in flight. Reset on load.
    #[serde(default)]
    pub planning: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MissionStore {
    pub version: u32,
    pub missions: Vec<MissionRecord>,
}

/// Holds the mission records and keeps them in `missions.json`, so a mission
/// survives a restart: the worker reads the last step status from the queue and
/// continues, or stops when the list is empty.
pub struct MissionManager {
    missions: Arc<Mutex<Vec<MissionRecord>>>,
    path: Option<PathBuf>,
}

impl Default for MissionManager {
    fn default() -> Self {
        Self::new()
    }
}

impl MissionManager {
    pub fn new() -> Self {
        Self::with_path(crate::config::missions_file_path().ok())
    }

    pub fn with_path(path: Option<PathBuf>) -> Self {
        let missions = path
            .as_deref()
            .map(Self::read_file)
            .unwrap_or_default();
        Self {
            missions: Arc::new(Mutex::new(missions)),
            path,
        }
    }

    fn read_file(path: &Path) -> Vec<MissionRecord> {
        let Ok(raw) = fs::read_to_string(path) else {
            return Vec::new();
        };
        let Ok(store) = serde_json::from_str::<MissionStore>(&raw) else {
            return Vec::new();
        };
        store
            .missions
            .into_iter()
            .map(|mut mission| {
                // A planner call cannot survive a restart. Let the worker plan again.
                mission.planning = false;
                mission
            })
            .collect()
    }

    fn save_locked(&self, missions: &[MissionRecord]) {
        let Some(path) = self.path.as_ref() else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let store = MissionStore {
            version: 1,
            missions: missions.to_vec(),
        };
        if let Ok(serialized) = serde_json::to_string_pretty(&store) {
            let _ = fs::write(path, serialized);
        }
    }

    pub fn get_all(&self) -> Vec<MissionRecord> {
        self.missions
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn get(&self, mission_id: &str) -> Option<MissionRecord> {
        self.missions
            .lock()
            .ok()?
            .iter()
            .find(|m| m.mission_id == mission_id)
            .cloned()
    }

    /// Stores a new mission record, or replaces the record with the same id.
    pub fn insert(&self, record: MissionRecord) {
        let mut guard = match self.missions.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        guard.retain(|m| m.mission_id != record.mission_id);
        guard.push(record);
        let snapshot = guard.to_vec();
        drop(guard);
        self.save_locked(&snapshot);
    }

    /// Changes one mission in place and returns the updated record.
    pub fn mutate<F: FnOnce(&mut MissionRecord)>(&self, mission_id: &str, f: F) -> Option<MissionRecord> {
        let mut guard = self.missions.lock().ok()?;
        let record = guard.iter_mut().find(|m| m.mission_id == mission_id)?;
        f(record);
        record.updated_at = chrono::Utc::now().to_rfc3339();
        let out = record.clone();
        let snapshot = guard.to_vec();
        drop(guard);
        self.save_locked(&snapshot);
        Some(out)
    }

    /// Marks a mission as planning, but only when it is still active and idle.
    pub fn claim(&self, mission_id: &str) -> Option<MissionRecord> {
        let mut guard = self.missions.lock().ok()?;
        let record = guard.iter_mut().find(|m| m.mission_id == mission_id)?;
        if record.status != MissionStatus::Active || record.planning {
            return None;
        }
        record.planning = true;
        record.updated_at = chrono::Utc::now().to_rfc3339();
        let out = record.clone();
        let snapshot = guard.to_vec();
        drop(guard);
        self.save_locked(&snapshot);
        Some(out)
    }

    /// Copies the live queue status of each step into its mission record.
    /// Returns true when something changed.
    pub fn sync_from_queue(&self, items: &[crate::queue::QueueItem]) -> bool {
        let mut guard = match self.missions.lock() {
            Ok(g) => g,
            Err(_) => return false,
        };
        let mut changed = false;
        for record in guard.iter_mut() {
            for step in record.steps.iter_mut() {
                let Some(queue_id) = step.queue_id.as_deref() else {
                    continue;
                };
                let Some(item) = items.iter().find(|i| i.queue_id == queue_id) else {
                    continue;
                };
                let status = item.status.to_string();
                if step.status != status {
                    step.status = status;
                    changed = true;
                }
                if step.note.is_none() {
                    if let Some(err) = item.error.as_deref().filter(|e| !e.trim().is_empty()) {
                        step.note = Some(err.to_string());
                        changed = true;
                    }
                }
            }
        }
        if changed {
            let snapshot = guard.to_vec();
            drop(guard);
            self.save_locked(&snapshot);
        }
        changed
    }
}

/// Sends the full mission list to the UI.
pub fn emit_missions(app: Option<&AppHandle>, missions: &[MissionRecord]) {
    if let Some(handle) = app {
        let _ = handle.emit(MISSION_EVENT_CHANNEL, missions.to_vec());
    }
}

/// Collects the finished steps of a mission for the planner prompt.
pub fn done_steps(record: &MissionRecord) -> Vec<DoneStep> {
    record
        .steps
        .iter()
        .filter(|s| s.status == "completed")
        .map(|s| DoneStep {
            step: s.step,
            title: s.title.clone(),
            prompt: s.prompt.clone(),
            source: s.source.clone(),
        })
        .collect()
}

/// Reads the planning documents for a mission.
///
/// When `explicit` is empty the well-known names in `DOC_CANDIDATES` are used.
/// When nothing matches, `README.md` is used as a fallback so a prompt still has
/// some project context. Paths that leave the project root are ignored.
pub fn collect_docs(project_root: &Path, explicit: &[String]) -> Vec<MissionDoc> {
    let generated: Vec<String> = crate::enforcer::get_pipeline_generated_files(project_root)
        .into_iter()
        .map(|p| p.replace('\\', "/").to_lowercase())
        .collect();

    let requested: Vec<String> = if explicit.is_empty() {
        DOC_CANDIDATES.iter().map(|s| s.to_string()).collect()
    } else {
        explicit.to_vec()
    };

    let mut docs: Vec<MissionDoc> = Vec::new();
    let mut total = 0usize;

    for rel in requested {
        if total >= MAX_TOTAL_DOC_CHARS {
            break;
        }
        let Some(full) = safe_join(project_root, &rel) else {
            continue;
        };
        if !full.is_file() {
            continue;
        }
        if docs.iter().any(|d| d.path == rel) {
            continue;
        }
        let rel_key = rel.replace('\\', "/").to_lowercase();
        if generated.contains(&rel_key) {
            // Past AI output is not a trustworthy source of work items.
            continue;
        }
        let Ok(raw) = fs::read_to_string(&full) else {
            continue;
        };
        if raw.trim().is_empty() {
            continue;
        }
        let remaining = MAX_TOTAL_DOC_CHARS.saturating_sub(total);
        let cap = MAX_DOC_CHARS.min(remaining);
        let truncated = raw.chars().count() > cap;
        let content: String = if truncated {
            raw.chars().take(cap).collect()
        } else {
            raw
        };
        total += content.chars().count();
        docs.push(MissionDoc {
            path: rel,
            content,
            truncated,
        });
    }

    if docs.is_empty() {
        if let Some(full) = safe_join(project_root, "README.md") {
            if let Ok(raw) = fs::read_to_string(&full) {
                let truncated = raw.chars().count() > MAX_DOC_CHARS;
                let content: String = if truncated {
                    raw.chars().take(MAX_DOC_CHARS).collect()
                } else {
                    raw
                };
                docs.push(MissionDoc {
                    path: "README.md".to_string(),
                    content,
                    truncated,
                });
            }
        }
    }

    docs
}

/// One open checklist item found in a planning document.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NextStepSuggestion {
    /// Short plain label for the button.
    pub title: String,
    /// Full prompt that the button puts in the prompt box.
    pub prompt: String,
    /// Planning document that holds the item, relative to the project root.
    pub source: String,
    /// 1-based line number in that document.
    pub line: usize,
}

/// Reads the planning documents of `project_root` and returns the first open item.
///
/// The scan is local and deterministic: no model runs, so an idle project shows a
/// hint at once. A document with no unchecked item gives no hint.
pub fn suggest_next_step(project_root: &Path) -> Option<NextStepSuggestion> {
    first_open_item(&collect_docs(project_root, &[]))
}

/// Returns the first unchecked checklist item, in document order.
pub fn first_open_item(docs: &[MissionDoc]) -> Option<NextStepSuggestion> {
    for doc in docs {
        for (index, line) in doc.content.lines().enumerate() {
            let Some(text) = open_item_text(line) else {
                continue;
            };
            let title = clean_item_title(&text);
            if title.is_empty() {
                continue;
            }
            let line_number = index + 1;
            let prompt = format!(
                "Work on this open item from {} (line {}):\n\n{}\n\nKeep the change small. Run the project checks when done.",
                doc.path,
                line_number,
                text.trim()
            );
            return Some(NextStepSuggestion {
                title,
                prompt,
                source: doc.path.clone(),
                line: line_number,
            });
        }
    }
    None
}

/// Reads an unchecked Markdown checklist item: `- [ ]`, `* [ ]`, `+ [ ]`,
/// or a numbered item such as `1. [ ]`. Checked items return `None`.
fn open_item_text(line: &str) -> Option<String> {
    let trimmed = line.trim_start();
    let after_marker = if let Some(rest) = trimmed
        .strip_prefix("- ")
        .or_else(|| trimmed.strip_prefix("* "))
        .or_else(|| trimmed.strip_prefix("+ "))
    {
        rest
    } else {
        let digits = trimmed.chars().take_while(|c| c.is_ascii_digit()).count();
        if digits == 0 {
            return None;
        }
        let rest = &trimmed[digits..];
        rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") "))?
    };
    let text = after_marker.strip_prefix("[ ]")?.trim();
    if text.is_empty() {
        return None;
    }
    Some(text.to_string())
}

/// Removes Markdown marks from an item and caps its length for a button label.
fn clean_item_title(text: &str) -> String {
    let plain = text.replace("**", "").replace('`', "");
    let trimmed = plain.trim().trim_end_matches('.').trim();
    if trimmed.chars().count() > 90 {
        format!("{}...", trimmed.chars().take(87).collect::<String>())
    } else {
        trimmed.to_string()
    }
}

fn safe_join(project_root: &Path, rel: &str) -> Option<PathBuf> {
    let trimmed = rel.trim();
    if trimmed.is_empty() {
        return None;
    }
    let candidate = project_root.join(trimmed);
    let normalized = candidate.canonicalize().ok()?;
    let root = project_root.canonicalize().ok()?;
    if normalized.starts_with(&root) {
        Some(normalized)
    } else {
        None
    }
}

/// Builds the user prompt for one "plan the next step" call.
///
/// The documents are re-read for every call, so the planner sees the project as
/// the earlier steps left it and can adapt when a step changed the list.
pub fn build_next_step_prompt(
    goal: &str,
    summary: &str,
    docs: &[MissionDoc],
    done: &[DoneStep],
    step_number: usize,
    max_steps: usize,
) -> String {
    let mut out = String::new();
    out.push_str(&format!("Mission goal from the user:\n{}\n\n", goal.trim()));
    if !summary.trim().is_empty() {
        out.push_str(&format!("Mission summary:\n{}\n\n", summary.trim()));
    }
    out.push_str(&format!(
        "You plan step {step_number} only. The mission stops at {max_steps} steps.\n\n"
    ));

    if done.is_empty() {
        out.push_str("Steps finished so far: none. Plan the first step.\n\n");
    } else {
        out.push_str("Steps finished so far. Treat every item below as done:\n");
        for step in done {
            out.push_str(&format!("{}. {}\n", step.step, step.title.trim()));
            let brief: String = step.prompt.trim().chars().take(200).collect();
            if !brief.is_empty() {
                out.push_str(&format!("   Did: {brief}\n"));
            }
            if let Some(source) = step.source.as_deref().filter(|s| !s.trim().is_empty()) {
                out.push_str(&format!("   Source: {}\n", source.trim()));
            }
        }
        out.push('\n');
        out.push_str("The steps do not edit the documents, so a finished item can still look open below. Skip it anyway.\n\n");
    }

    if docs.is_empty() {
        out.push_str("Project planning documents: none found. Plan the next step from the mission goal and the steps finished so far.\n");
    } else {
        out.push_str("Project planning documents, read again now. Earlier steps may have changed them:\n");
        for doc in docs {
            out.push_str(&format!("\n----- begin {} -----\n", doc.path));
            out.push_str(&doc.content);
            if doc.truncated {
                out.push_str("\n[document truncated]");
            }
            out.push_str(&format!("\n----- end {} -----\n", doc.path));
        }
    }

    out.push_str(
        "\nReturn the single next step that is still open after the finished steps above. If every item is done, return done true with no step. Never return a finished step.\n",
    );
    out
}

/// Extracts the JSON object from a model reply, tolerating Markdown fences.
pub fn extract_json(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    if end <= start {
        return None;
    }
    Some(&trimmed[start..=end])
}

pub fn parse_next_step(raw: &str) -> Result<NextStepPlan, String> {
    let json = extract_json(raw)
        .ok_or_else(|| "The planner did not return a JSON object.".to_string())?;
    let mut plan: NextStepPlan = serde_json::from_str(json)
        .map_err(|e| format!("Could not read the mission plan: {e}"))?;

    let empty = match plan.step.as_mut() {
        Some(step) => {
            if step.title.trim().is_empty() {
                step.title = step.prompt.trim().chars().take(60).collect();
            }
            if step.prompt.trim().is_empty() {
                step.prompt = step.title.clone();
            }
            step.title.trim().is_empty() && step.prompt.trim().is_empty()
        }
        None => true,
    };
    if empty || plan.done {
        plan.step = None;
    }
    Ok(plan)
}

/// Normalizes the requested step limit into the allowed range.
pub fn clamp_max_steps(requested: Option<usize>) -> usize {
    requested
        .unwrap_or(DEFAULT_MAX_STEPS)
        .clamp(1, MAX_STEPS_LIMIT)
}

/// Marks the document list items that finished steps already covered and counts
/// the open items left.
///
/// The steps do not edit the documents, so a local planner keeps seeing the same
/// open items. Marking them done makes "the list is empty" visible in the text.
/// Returns `None` when the documents have no list items to count.
pub fn mark_done_docs(docs: &[MissionDoc], done: &[DoneStep]) -> (Vec<MissionDoc>, Option<usize>) {
    let mut open_total = 0usize;
    let mut saw_item = false;
    let mut out = Vec::with_capacity(docs.len());

    for doc in docs {
        let mut lines: Vec<String> = Vec::new();
        for line in doc.content.lines() {
            if !is_list_item(line) {
                lines.push(line.to_string());
                continue;
            }
            saw_item = true;
            match done.iter().find(|step| covers_line(line, step)) {
                Some(step) => lines.push(format!("{line} [DONE in step {}]", step.step)),
                None => {
                    open_total += 1;
                    lines.push(line.to_string());
                }
            }
        }
        out.push(MissionDoc {
            path: doc.path.clone(),
            content: lines.join("\n"),
            truncated: doc.truncated,
        });
    }

    (out, if saw_item { Some(open_total) } else { None })
}

fn is_list_item(line: &str) -> bool {
    let trimmed = line.trim_start();
    if trimmed.starts_with("- ") || trimmed.starts_with("* ") || trimmed.starts_with("+ ") {
        return true;
    }
    let digits: String = trimmed.chars().take_while(|c| c.is_ascii_digit()).collect();
    !digits.is_empty() && trimmed[digits.len()..].starts_with(". ")
}

/// True when a finished step already did this list item.
///
/// A shared file is not enough: a later item about the same file would be
/// skipped, and the mission could end with work left. The step must name every
/// file the item names, and the item must say nothing more than the step says.
fn covers_line(line: &str, step: &DoneStep) -> bool {
    let step_text = format!("{} {}", step.title, step.prompt);
    let line_paths = paths_in(line);
    let step_paths = paths_in(&step_text);
    if !line_paths.is_empty()
        && (step_paths.is_empty() || !line_paths.iter().all(|path| step_paths.contains(path)))
    {
        return false;
    }
    word_coverage(&words(line), &words(&step_text)) >= 0.9
}

/// The share of the first word list that the second word list contains.
///
/// Unlike `similarity`, extra words in the second list do not help, so a short
/// item is only covered by a step that repeats what the item asks for.
fn word_coverage(a: &[String], b: &[String]) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let mut used = vec![false; b.len()];
    let mut common = 0usize;
    for word in a {
        for (idx, other) in b.iter().enumerate() {
            if !used[idx] && other == word {
                used[idx] = true;
                common += 1;
                break;
            }
        }
    }
    common as f64 / a.len() as f64
}

/// File and folder paths mentioned in a line of text.
fn paths_in(text: &str) -> Vec<String> {
    text.split(|c: char| c.is_whitespace() || c == '`' || c == '(' || c == ')' || c == ',' || c == '"')
        .map(|token| token.trim_matches(|c: char| c == '.' || c == ':' || c == ';').to_lowercase())
        .filter(|token| {
            let has_dot = token.contains('.');
            let extension = token.rsplit('.').next().unwrap_or("");
            has_dot && extension.len() >= 2 && extension.len() <= 5 && extension.chars().all(|c| c.is_alphanumeric())
        })
        .collect()
}

/// True when the planner returned a step that already finished.
///
/// The project documents are not edited by the steps, so a model can pick the
/// same item again. Compare the title and the instruction, so a new step on the
/// same file is still allowed when the wording and the work differ.
pub fn is_repeat_step(step: &MissionStepPlan, done: &[DoneStep]) -> bool {
    let title = words(&step.title);
    if title.is_empty() {
        return false;
    }
    let body = words(&format!("{} {}", step.title, step.prompt));
    done.iter().any(|previous| {
        let previous_title = words(&previous.title);
        if !previous_title.is_empty() && previous_title == title {
            return true;
        }
        let previous_body = words(&format!("{} {}", previous.title, previous.prompt));
        similarity(&body, &previous_body) >= 0.8
    })
}

fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() > 2)
        .map(|w| w.to_string())
        .collect()
}

fn similarity(a: &[String], b: &[String]) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let mut used = vec![false; b.len()];
    let mut common = 0usize;
    for word in a {
        for (idx, other) in b.iter().enumerate() {
            if !used[idx] && other == word {
                used[idx] = true;
                common += 1;
                break;
            }
        }
    }
    (2.0 * common as f64) / ((a.len() + b.len()) as f64)
}

/// Builds the prompt for one queue step of a mission.
///
/// The step must stand alone: the interpreter only sees this text.
pub fn build_step_prompt(
    mission_prompt: &str,
    summary: &str,
    step: &MissionStepPlan,
    index: usize,
) -> String {
    let source_line = match step.source.as_deref().map(str::trim) {
        Some(src) if !src.is_empty() => format!("Source in project documents: {src}\n"),
        _ => String::new(),
    };
    format!(
        "You are running step {index} of a multi-step mission. Do only this step.\n\n\
Mission goal: {mission_prompt}\n\
Mission summary: {summary}\n\
{source_line}\n\
Current step: {title}\n\
{detail}\n\n\
Rules:\n\
- Do only the work for this step. Do not start later steps.\n\
- Do not repeat work that earlier steps already completed.\n\
- Keep the change small and verifiable.\n",
        mission_prompt = mission_prompt.trim(),
        summary = summary.trim(),
        source_line = source_line,
        title = step.title.trim(),
        detail = step.prompt.trim(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kodiak_mission_{name}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.join("missions.json")
    }

    #[test]
    fn reads_next_step_from_fenced_reply() {
        let raw = "```json\n{\"summary\":\"Ship it\",\"step\":{\"title\":\"A\",\"prompt\":\"Do A\"},\"done\":false}\n```";
        let plan = parse_next_step(raw).unwrap();
        assert_eq!(plan.summary, "Ship it");
        assert!(!plan.done);
        assert_eq!(plan.step.unwrap().title, "A");
    }

    #[test]
    fn done_reply_has_no_step() {
        let plan =
            parse_next_step(r#"{"summary":"s","step":null,"done":true,"note":"List is empty"}"#)
                .unwrap();
        assert!(plan.done);
        assert!(plan.step.is_none());
        assert_eq!(plan.note.unwrap(), "List is empty");
    }

    #[test]
    fn rejects_reply_without_json() {
        assert!(parse_next_step("No plan today.").is_err());
    }

    #[test]
    fn fills_missing_step_fields() {
        let plan = parse_next_step(r#"{"step":{"prompt":"Only a prompt"}}"#).unwrap();
        assert!(!plan.step.unwrap().title.is_empty());
    }

    #[test]
    fn clamps_step_limit() {
        assert_eq!(clamp_max_steps(None), DEFAULT_MAX_STEPS);
        assert_eq!(clamp_max_steps(Some(0)), 1);
        assert_eq!(clamp_max_steps(Some(500)), MAX_STEPS_LIMIT);
    }

    #[test]
    fn planner_prompt_lists_finished_steps_and_skips_them() {
        let docs = vec![MissionDoc {
            path: "roadmap.md".to_string(),
            content: "- Ship the parser\n- Write docs\n".to_string(),
            truncated: false,
        }];
        let done = vec![DoneStep {
            step: 1,
            title: "Ship the parser".to_string(),
            prompt: "Ship the parser in src/parse.rs".to_string(),
            source: Some("roadmap.md".to_string()),
        }];
        let prompt = build_next_step_prompt("Finish the roadmap", "Do the list", &docs, &done, 2, 8);
        assert!(prompt.contains("You plan step 2 only"));
        assert!(prompt.contains("1. Ship the parser"));
        assert!(prompt.contains("Write docs"));
    }

    #[test]
    fn marks_finished_items_and_counts_open_ones() {
        let docs = vec![MissionDoc {
            path: "roadmap.md".to_string(),
            content: "# Roadmap\n\n- Create notes/step-one.txt with the line step one done.\n- Create notes/step-two.txt with the line step two done.\n"
                .to_string(),
            truncated: false,
        }];
        let done = vec![DoneStep {
            step: 1,
            title: "Create `notes/step-one.txt`".to_string(),
            prompt: "Create the file notes/step-one.txt with the single line step one done."
                .to_string(),
            source: Some("roadmap.md".to_string()),
        }];

        let (marked, open) = mark_done_docs(&docs, &done);
        assert_eq!(open, Some(1));
        assert!(marked[0].content.contains("[DONE in step 1]"));
        assert!(marked[0].content.contains("notes/step-two.txt with the line step two done."));
        assert!(!marked[0].content.contains("step-two.txt with the line step two done. [DONE"));

        let both = vec![done[0].clone(), DoneStep {
            step: 2,
            title: "Create `notes/step-two.txt`".to_string(),
            prompt: "Create the file notes/step-two.txt with the single line step two done."
                .to_string(),
            source: Some("roadmap.md".to_string()),
        }];
        let (_, open_both) = mark_done_docs(&docs, &both);
        assert_eq!(open_both, Some(0));
    }

    #[test]
    fn later_item_about_the_same_file_stays_open() {
        let docs = vec![MissionDoc {
            path: "roadmap.md".to_string(),
            content: "- Create notes/app.txt with the line app done.\n- Add a test for notes/app.txt.\n"
                .to_string(),
            truncated: false,
        }];
        let done = vec![DoneStep {
            step: 1,
            title: "Create notes/app.txt".to_string(),
            prompt: "Create the file notes/app.txt with the line app done.".to_string(),
            source: Some("roadmap.md".to_string()),
        }];

        let (marked, open) = mark_done_docs(&docs, &done);
        assert_eq!(open, Some(1), "the later item about the same file must stay open");
        assert!(marked[0]
            .content
            .contains("Create notes/app.txt with the line app done. [DONE in step 1]"));
        assert!(!marked[0].content.contains("Add a test for notes/app.txt. [DONE"));
    }

    #[test]
    fn item_with_another_file_is_not_marked_by_this_step() {
        let docs = vec![MissionDoc {
            path: "roadmap.md".to_string(),
            content: "- Create notes/two.txt with the line two done.\n".to_string(),
            truncated: false,
        }];
        let done = vec![DoneStep {
            step: 1,
            title: "Create notes/one.txt".to_string(),
            prompt: "Create the file notes/one.txt with the line one done.".to_string(),
            source: Some("roadmap.md".to_string()),
        }];

        let (marked, open) = mark_done_docs(&docs, &done);
        assert_eq!(open, Some(1));
        assert!(!marked[0].content.contains("[DONE"));
    }

    #[test]
    fn detects_a_repeated_finished_step() {
        let done = vec![DoneStep {
            step: 1,
            title: "Create step-one.txt".to_string(),
            prompt: "Create the file notes/step-one.txt with the single line step one done."
                .to_string(),
            source: Some("roadmap.md".to_string()),
        }];
        let same = MissionStepPlan {
            title: "Create step-one.txt".to_string(),
            prompt: "Create the file notes/step-one.txt with the single line step one done."
                .to_string(),
            source: Some("roadmap.md".to_string()),
        };
        assert!(is_repeat_step(&same, &done));

        let next = MissionStepPlan {
            title: "Add tests for the parser".to_string(),
            prompt: "Add unit tests for notes/step-two.txt handling in src/parse.rs."
                .to_string(),
            source: Some("roadmap.md".to_string()),
        };
        assert!(!is_repeat_step(&next, &done));
    }

    #[test]
    fn suggests_the_first_open_item_in_document_order() {
        let docs = vec![MissionDoc {
            path: "roadmap.md".to_string(),
            content: "# Roadmap\n\n- [x] Done item\n- [ ] **Add the undo button**\n- [ ] Later item\n"
                .to_string(),
            truncated: false,
        }];
        let suggestion = first_open_item(&docs).unwrap();
        assert_eq!(suggestion.title, "Add the undo button");
        assert_eq!(suggestion.source, "roadmap.md");
        assert_eq!(suggestion.line, 4);
        assert!(suggestion.prompt.contains("Work on this open item from roadmap.md"));
    }

    #[test]
    fn ignores_checked_items_and_plain_bullets() {
        let docs = vec![MissionDoc {
            path: "todo.md".to_string(),
            content: "- [x] Finished\n- Plain note\n1. [ ] Numbered open item\n".to_string(),
            truncated: false,
        }];
        let suggestion = first_open_item(&docs).unwrap();
        assert_eq!(suggestion.title, "Numbered open item");
        assert_eq!(suggestion.line, 3);
    }

    #[test]
    fn gives_no_suggestion_when_every_item_is_done() {
        let docs = vec![MissionDoc {
            path: "todo.md".to_string(),
            content: "- [x] Finished\n- [x] Also finished\n".to_string(),
            truncated: false,
        }];
        assert!(first_open_item(&docs).is_none());
    }

    #[test]
    fn reads_open_items_from_a_real_project_file() {
        let root = std::env::temp_dir().join("kodiak_mission_suggestion_test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::write(
            root.join("ROADMAP.md"),
            "# Roadmap\n\n- [x] One\n- [ ] Two\n",
        )
        .unwrap();

        let suggestion = suggest_next_step(&root).unwrap();
        assert_eq!(suggestion.title, "Two");
        assert_eq!(suggestion.source, "ROADMAP.md");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn reads_roadmap_and_ignores_escaping_paths() {
        let root = std::env::temp_dir().join("kodiak_mission_docs_test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("roadmap.md"), "- Ship the parser\n- Write docs\n").unwrap();

        let docs = collect_docs(&root, &[]);
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0].path, "roadmap.md");
        assert!(docs[0].content.contains("Ship the parser"));

        let escaping = collect_docs(&root, &["../etc/passwd".to_string()]);
        assert!(escaping.is_empty() || escaping[0].path == "README.md");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn mission_records_survive_a_reload_and_reset_planning() {
        let path = temp_path("store");
        let manager = MissionManager::with_path(Some(path.clone()));
        manager.insert(MissionRecord {
            mission_id: "m-1".to_string(),
            goal: "Finish the roadmap".to_string(),
            summary: "Do the list".to_string(),
            project_root: "/repo/p".to_string(),
            doc_paths: Vec::new(),
            max_steps: 4,
            status: MissionStatus::Active,
            steps: Vec::new(),
            note: None,
            created_at: "now".to_string(),
            updated_at: "now".to_string(),
            planning: true,
        });

        let reloaded = MissionManager::with_path(Some(path.clone()));
        let record = reloaded.get("m-1").unwrap();
        assert!(!record.planning);
        assert_eq!(record.max_steps, 4);

        assert!(reloaded.claim("m-1").is_some());
        assert!(reloaded.claim("m-1").is_none());

        let updated = reloaded
            .mutate("m-1", |r| {
                r.status = MissionStatus::Completed;
                r.note = Some("List is empty".to_string());
            })
            .unwrap();
        assert_eq!(updated.status, MissionStatus::Completed);

        let again = MissionManager::with_path(Some(path.clone()));
        assert_eq!(again.get("m-1").unwrap().note.unwrap(), "List is empty");

        let _ = fs::remove_dir_all(path.parent().unwrap());
    }
}
