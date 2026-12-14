//! Saved copies of files before Kodiak writes them, and restore of those copies.
//!
//! Each task keeps one undo group in `runs/<task-id>/undo/`:
//! - `manifest.jsonl` lists each target path, its saved copy, and the SHA-256 of
//!   the content the task wrote.
//! - `files/*.bak` holds the saved copies.
//!
//! The first copy for a target wins, so undo returns the file to its state
//! before the whole task, across all rounds.
//!
//! Before a file is put back, the current content is compared with the content
//! the task wrote. A different or unreadable state means a later task, or the
//! user, changed the file. Undo then stops and reports a conflict unless the
//! caller passes `force`.

use std::collections::hash_map::DefaultHasher;
use std::fs::{self, OpenOptions};
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::config::runs_dir_path;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BackupEntry {
    /// Canonical absolute path of the file that Kodiak wrote.
    target: String,
    /// Saved copy of the earlier content, or `None` when the file did not exist.
    backup: Option<String>,
    /// SHA-256 of the content this task wrote. `None` means the state is unknown.
    #[serde(default)]
    written_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UndoReport {
    pub restored: Vec<String>,
    pub removed: Vec<String>,
    pub skipped: Vec<String>,
    /// Files that changed after the task, or whose state is unknown.
    pub conflicts: Vec<String>,
    /// Conflicting files that the caller chose to overwrite.
    pub overwritten: Vec<String>,
}

fn undo_dir(base: &Path, task_id: &str) -> PathBuf {
    base.join(task_id).join("undo")
}

fn manifest_path(dir: &Path) -> PathBuf {
    dir.join("manifest.jsonl")
}

fn sha256_hex(content: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content);
    format!("{:x}", hasher.finalize())
}

fn read_manifest(dir: &Path) -> Vec<BackupEntry> {
    let Ok(raw) = fs::read_to_string(manifest_path(dir)) else {
        return Vec::new();
    };
    raw.lines()
        .filter_map(|line| serde_json::from_str(line.trim()).ok())
        .collect()
}

fn write_manifest(dir: &Path, entries: &[BackupEntry]) -> Result<(), String> {
    let mut body = String::new();
    for entry in entries {
        body.push_str(&serde_json::to_string(entry).map_err(|e| e.to_string())?);
        body.push('\n');
    }
    let temp = dir.join("manifest.jsonl.tmp");
    fs::write(&temp, body).map_err(|e| format!("Failed to update undo manifest: {e}"))?;
    fs::rename(&temp, manifest_path(dir)).map_err(|e| format!("Failed to save undo manifest: {e}"))?;
    Ok(())
}

/// Save the current content of `target` before a write.
///
/// A target is saved once per task. If the copy fails, the caller must not
/// write, so a task never changes a file that undo cannot restore.
pub fn record_before_write(task_id: &str, target: &Path) -> Result<(), String> {
    let base = runs_dir_path()?;
    record_before_write_in(&base, task_id, target)
}

pub fn record_before_write_in(base: &Path, task_id: &str, target: &Path) -> Result<(), String> {
    let dir = undo_dir(base, task_id);
    fs::create_dir_all(dir.join("files"))
        .map_err(|e| format!("Failed to create undo directory '{}': {e}", dir.display()))?;

    let target_str = target.to_string_lossy().to_string();
    if read_manifest(&dir).iter().any(|e| e.target == target_str) {
        return Ok(());
    }

    let backup = if target.exists() {
        let mut hasher = DefaultHasher::new();
        target_str.hash(&mut hasher);
        let backup_path = dir
            .join("files")
            .join(format!("{:016x}.bak", hasher.finish()));
        fs::copy(target, &backup_path).map_err(|e| {
            format!(
                "Failed to save an undo copy of '{}': {e}",
                target.display()
            )
        })?;
        Some(backup_path.to_string_lossy().to_string())
    } else {
        None
    };

    let entry = BackupEntry {
        target: target_str,
        backup,
        written_hash: None,
    };
    let line = serde_json::to_string(&entry).map_err(|e| e.to_string())?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(manifest_path(&dir))
        .map_err(|e| format!("Failed to open undo manifest: {e}"))?;
    writeln!(file, "{line}").map_err(|e| format!("Failed to update undo manifest: {e}"))?;
    Ok(())
}

/// Read the saved copy of a target for one task.
///
/// `Ok(None)` means the task has no saved entry for this path.
/// `Ok(Some(""))` means the file did not exist before the task.
pub fn read_before_copy(task_id: &str, target_path: &str) -> Result<Option<String>, String> {
    let base = runs_dir_path()?;
    read_before_copy_in(&base, task_id, target_path)
}

pub fn read_before_copy_in(
    base: &Path,
    task_id: &str,
    target_path: &str,
) -> Result<Option<String>, String> {
    if task_id.is_empty()
        || task_id.contains('/')
        || task_id.contains('\\')
        || task_id.contains("..")
    {
        return Err("Invalid task id.".to_string());
    }
    let dir = undo_dir(base, task_id);
    let entries = read_manifest(&dir);
    let entry = entries.iter().rev().find(|entry| {
        if entry.target == target_path {
            return true;
        }
        match (fs::canonicalize(&entry.target), fs::canonicalize(target_path)) {
            (Ok(saved), Ok(wanted)) => saved == wanted,
            _ => false,
        }
    });
    let Some(entry) = entry else {
        return Ok(None);
    };
    match &entry.backup {
        Some(path) => {
            let bytes = fs::read(path)
                .map_err(|e| format!("Failed to read the saved copy '{}': {e}", path))?;
            Ok(Some(String::from_utf8_lossy(&bytes).to_string()))
        }
        None => Ok(Some(String::new())),
    }
}

/// Unified diff from the saved copy to the task's final content.
///
/// `Ok(None)` means the task has no saved entry, so the before state is unknown.
pub fn diff_before_to(
    task_id: &str,
    target_path: &str,
    final_content: &str,
) -> Result<Option<String>, String> {
    let base = runs_dir_path()?;
    diff_before_to_in(&base, task_id, target_path, final_content)
}

pub fn diff_before_to_in(
    base: &Path,
    task_id: &str,
    target_path: &str,
    final_content: &str,
) -> Result<Option<String>, String> {
    let Some(before) = read_before_copy_in(base, task_id, target_path)? else {
        return Ok(None);
    };
    Ok(Some(crate::pipeline::make_unified_diff(
        target_path,
        &before,
        final_content,
    )))
}

/// Task ids that still have an open undo group with saved copies.
///
/// A task from before the undo feature has no manifest, so the interface can
/// hide its undo button instead of showing an action that fails.
pub fn tasks_with_undo() -> Result<Vec<String>, String> {
    let base = runs_dir_path()?;
    Ok(tasks_with_undo_in(&base))
}

pub fn tasks_with_undo_in(base: &Path) -> Vec<String> {
    let Ok(read_dir) = fs::read_dir(base) else {
        return Vec::new();
    };
    let mut ids = Vec::new();
    for entry in read_dir.flatten() {
        if !entry.path().is_dir() {
            continue;
        }
        let manifest = entry.path().join("undo").join("manifest.jsonl");
        let has_entries = fs::metadata(&manifest)
            .map(|meta| meta.len() > 0)
            .unwrap_or(false);
        if has_entries {
            if let Some(name) = entry.file_name().to_str() {
                ids.push(name.to_string());
            }
        }
    }
    ids.sort();
    ids
}

/// Store the hash of the content that was just written to `target`.
///
/// This is called after a successful write. If it fails, the entry keeps no
/// hash, and undo treats the file as a conflict instead of overwriting it.
pub fn record_after_write(task_id: &str, target: &Path, content: &[u8]) -> Result<(), String> {
    let base = runs_dir_path()?;
    record_after_write_in(&base, task_id, target, content)
}

pub fn record_after_write_in(
    base: &Path,
    task_id: &str,
    target: &Path,
    content: &[u8],
) -> Result<(), String> {
    let dir = undo_dir(base, task_id);
    let mut entries = read_manifest(&dir);
    let target_str = target.to_string_lossy().to_string();
    let hash = sha256_hex(content);
    let mut found = false;
    for entry in entries.iter_mut().rev() {
        if entry.target == target_str {
            entry.written_hash = Some(hash);
            found = true;
            break;
        }
    }
    if !found {
        return Ok(());
    }
    write_manifest(&dir, &entries)
}

struct PlannedRestore {
    entry: BackupEntry,
    target: PathBuf,
    conflict: bool,
}

/// Decide what one manifest entry would do. A target outside the project is
/// reported as skipped and returns `None`.
fn plan_entry(
    entry: &BackupEntry,
    project_dir: &Path,
    canonical_project: &Path,
    report: &mut UndoReport,
) -> Option<PlannedRestore> {
    let target = PathBuf::from(&entry.target);
    let inside = match fs::canonicalize(&target) {
        Ok(path) => path.starts_with(canonical_project),
        Err(_) => target.starts_with(project_dir) || target.starts_with(canonical_project),
    };
    if !inside {
        report.skipped.push(entry.target.clone());
        return None;
    }

    // A missing file cannot lose newer work. If the task created the file
    // and it is now missing, there is simply nothing to remove.
    let conflict = match fs::read(&target) {
        Ok(current) => entry.written_hash.as_deref() != Some(&sha256_hex(&current)),
        Err(_) => false,
    };
    if conflict {
        report.conflicts.push(entry.target.clone());
    }
    Some(PlannedRestore {
        entry: entry.clone(),
        target,
        conflict,
    })
}

/// Put one planned entry back and fill in the report.
fn apply_entry(item: &PlannedRestore, report: &mut UndoReport) -> Result<(), String> {
    if item.conflict {
        report.overwritten.push(item.entry.target.clone());
    }
    match &item.entry.backup {
        Some(backup) => {
            let backup_path = PathBuf::from(backup);
            if !backup_path.exists() {
                report.skipped.push(item.entry.target.clone());
                return Ok(());
            }
            if let Some(parent) = item.target.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create '{}': {e}", parent.display()))?;
            }
            fs::copy(&backup_path, &item.target)
                .map_err(|e| format!("Failed to restore '{}': {e}", item.target.display()))?;
            report.restored.push(item.entry.target.clone());
        }
        None => {
            if item.target.exists() {
                fs::remove_file(&item.target)
                    .map_err(|e| format!("Failed to remove '{}': {e}", item.target.display()))?;
                report.removed.push(item.entry.target.clone());
            }
        }
    }
    Ok(())
}

fn empty_report() -> UndoReport {
    UndoReport {
        restored: Vec::new(),
        removed: Vec::new(),
        skipped: Vec::new(),
        conflicts: Vec::new(),
        overwritten: Vec::new(),
    }
}

/// Build the manifest folder for a task and reject an id that could leave it.
fn undo_dir_for(base: &Path, task_id: &str) -> Result<PathBuf, String> {
    if task_id.is_empty()
        || task_id.contains('/')
        || task_id.contains('\\')
        || task_id.contains("..")
    {
        return Err("Invalid task id.".to_string());
    }
    Ok(undo_dir(base, task_id))
}

/// Plan every entry, newest first. A target outside the project is skipped.
fn plan_entries(entries: &[BackupEntry], project_dir: &Path) -> (UndoReport, Vec<PlannedRestore>) {
    let canonical_project =
        fs::canonicalize(project_dir).unwrap_or_else(|_| project_dir.to_path_buf());
    let mut report = empty_report();
    let mut planned = Vec::new();
    for entry in entries.iter().rev() {
        if let Some(item) = plan_entry(entry, project_dir, &canonical_project, &mut report) {
            planned.push(item);
        }
    }
    (report, planned)
}

fn apply_planned(planned: &[PlannedRestore], report: &mut UndoReport) -> Result<(), String> {
    for item in planned {
        apply_entry(item, report)?;
    }
    Ok(())
}

/// Put every saved copy back and remove files the task created.
///
/// Only paths inside `project_dir` are touched. A file that no longer matches
/// the content the task wrote is a conflict: with `force = false` nothing is
/// restored and the conflict list is returned. With `force = true` the restore
/// runs and the conflict list is copied to `overwritten`.
///
/// The manifest is archived after a successful undo, so a later round in the
/// same task starts a new group.
pub fn undo_task(task_id: &str, project_dir: &Path, force: bool) -> Result<UndoReport, String> {
    let base = runs_dir_path()?;
    undo_task_in(&base, task_id, project_dir, force)
}

pub fn undo_task_in(
    base: &Path,
    task_id: &str,
    project_dir: &Path,
    force: bool,
) -> Result<UndoReport, String> {
    let dir = undo_dir_for(base, task_id)?;
    let entries = read_manifest(&dir);
    if entries.is_empty() {
        return Err("Nothing to undo. This task has no saved file copies.".to_string());
    }

    let (mut report, planned) = plan_entries(&entries, project_dir);
    if !report.conflicts.is_empty() && !force {
        return Ok(report);
    }
    apply_planned(&planned, &mut report)?;

    if report.restored.is_empty() && report.removed.is_empty() {
        return Err("Undo found no files to restore.".to_string());
    }

    let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string();
    fs::rename(manifest_path(&dir), dir.join(format!("undone-{stamp}.jsonl")))
        .map_err(|e| format!("Undo finished but its record could not be closed: {e}"))?;

    Ok(report)
}

/// Put back the saved copy of one file from a task, and leave the other files
/// alone. The entry leaves the manifest, so a later `undo_task` does not touch
/// this file a second time.
///
/// A file that changed after the task is a conflict: with `force = false`
/// nothing is restored and the conflict is reported.
pub fn undo_task_file(
    task_id: &str,
    project_dir: &Path,
    target_path: &str,
    force: bool,
) -> Result<UndoReport, String> {
    let base = runs_dir_path()?;
    undo_task_file_in(&base, task_id, project_dir, target_path, force)
}

pub fn undo_task_file_in(
    base: &Path,
    task_id: &str,
    project_dir: &Path,
    target_path: &str,
    force: bool,
) -> Result<UndoReport, String> {
    let dir = undo_dir_for(base, task_id)?;
    let entries = read_manifest(&dir);
    if entries.is_empty() {
        return Err("Nothing to undo. This task has no saved file copies.".to_string());
    }

    let wanted = fs::canonicalize(target_path).ok();
    let entry = entries
        .iter()
        .rev()
        .find(|entry| {
            if entry.target == target_path {
                return true;
            }
            match (&wanted, fs::canonicalize(&entry.target)) {
                (Some(a), Ok(b)) => *a == b,
                _ => false,
            }
        })
        .cloned()
        .ok_or_else(|| "Nothing to undo for this file.".to_string())?;

    let (mut report, planned) = plan_entries(std::slice::from_ref(&entry), project_dir);
    if planned.is_empty() {
        return Err("That file is outside the project, so undo does not touch it.".to_string());
    }
    if !report.conflicts.is_empty() && !force {
        return Ok(report);
    }
    apply_planned(&planned, &mut report)?;
    if report.restored.is_empty() && report.removed.is_empty() {
        return Err("The saved copy for that file is missing.".to_string());
    }

    // Close this file's entry so a later task undo does not restore it again.
    let mut remaining: Vec<BackupEntry> = read_manifest(&dir);
    remaining.retain(|e| e.target != entry.target);
    write_manifest(&dir, &remaining)?;

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_base() -> PathBuf {
        let base = std::env::temp_dir().join(format!("kodiak-undo-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&base).unwrap();
        base
    }

    #[test]
    fn restores_changed_file_to_the_state_before_the_task() {
        let base = temp_base();
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        let file = project.join("notes.txt");
        fs::write(&file, "first version").unwrap();

        record_before_write_in(&base, "task-1", &file).unwrap();
        fs::write(&file, "second version").unwrap();
        record_after_write_in(&base, "task-1", &file, b"second version").unwrap();
        // A later step writes the same file again. The first copy must win.
        record_before_write_in(&base, "task-1", &file).unwrap();
        fs::write(&file, "third version").unwrap();
        record_after_write_in(&base, "task-1", &file, b"third version").unwrap();

        let report = undo_task_in(&base, "task-1", &project, false).unwrap();

        assert_eq!(fs::read_to_string(&file).unwrap(), "first version");
        assert_eq!(report.restored.len(), 1);
        assert!(report.removed.is_empty());
        assert!(report.conflicts.is_empty());
    }

    #[test]
    fn removes_a_file_that_the_task_created() {
        let base = temp_base();
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        let file = project.join("new-file.txt");

        record_before_write_in(&base, "task-2", &file).unwrap();
        fs::write(&file, "created by the task").unwrap();
        record_after_write_in(&base, "task-2", &file, b"created by the task").unwrap();

        let report = undo_task_in(&base, "task-2", &project, false).unwrap();

        assert!(!file.exists());
        assert_eq!(report.removed.len(), 1);
        assert!(report.restored.is_empty());
        assert!(report.conflicts.is_empty());
    }

    #[test]
    fn skips_a_target_outside_the_project() {
        let base = temp_base();
        let project = base.join("project");
        let outside = base.join("outside");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let file = outside.join("keep.txt");
        fs::write(&file, "before").unwrap();

        record_before_write_in(&base, "task-3", &file).unwrap();
        fs::write(&file, "after").unwrap();
        record_after_write_in(&base, "task-3", &file, b"after").unwrap();

        let report = undo_task_in(&base, "task-3", &project, false);

        assert!(report.is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "after");
    }

    #[test]
    fn second_undo_has_nothing_to_restore() {
        let base = temp_base();
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        let file = project.join("once.txt");
        fs::write(&file, "before").unwrap();

        record_before_write_in(&base, "task-4", &file).unwrap();
        fs::write(&file, "after").unwrap();
        record_after_write_in(&base, "task-4", &file, b"after").unwrap();
        undo_task_in(&base, "task-4", &project, false).unwrap();

        let second = undo_task_in(&base, "task-4", &project, false);
        assert!(second.is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "before");
    }

    #[test]
    fn later_change_blocks_undo_until_forced() {
        let base = temp_base();
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        let file = project.join("shared.txt");
        fs::write(&file, "before").unwrap();

        record_before_write_in(&base, "task-5", &file).unwrap();
        fs::write(&file, "written by task 5").unwrap();
        record_after_write_in(&base, "task-5", &file, b"written by task 5").unwrap();
        // A later task, or the user, changes the file again.
        fs::write(&file, "newer work").unwrap();

        let blocked = undo_task_in(&base, "task-5", &project, false).unwrap();
        assert_eq!(blocked.conflicts.len(), 1);
        assert!(blocked.restored.is_empty());
        assert!(blocked.overwritten.is_empty());
        assert_eq!(fs::read_to_string(&file).unwrap(), "newer work");

        let forced = undo_task_in(&base, "task-5", &project, true).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "before");
        assert_eq!(forced.restored.len(), 1);
        assert_eq!(forced.overwritten.len(), 1);
    }

    #[test]
    fn later_change_blocks_removal_of_a_created_file_until_forced() {
        let base = temp_base();
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        let file = project.join("created.txt");

        record_before_write_in(&base, "task-6", &file).unwrap();
        fs::write(&file, "created").unwrap();
        record_after_write_in(&base, "task-6", &file, b"created").unwrap();
        fs::write(&file, "edited later").unwrap();

        let blocked = undo_task_in(&base, "task-6", &project, false).unwrap();
        assert_eq!(blocked.conflicts.len(), 1);
        assert!(file.exists());

        let forced = undo_task_in(&base, "task-6", &project, true).unwrap();
        assert!(!file.exists());
        assert_eq!(forced.removed.len(), 1);
        assert_eq!(forced.overwritten.len(), 1);
    }

    #[test]
    fn reads_the_saved_copy_and_marks_a_new_file_empty() {
        let base = temp_base();
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        let existing = project.join("existing.txt");
        let created = project.join("created.txt");
        fs::write(&existing, "before").unwrap();

        record_before_write_in(&base, "task-10", &existing).unwrap();
        fs::write(&existing, "after").unwrap();
        record_before_write_in(&base, "task-10", &created).unwrap();
        fs::write(&created, "new").unwrap();

        assert_eq!(
            read_before_copy_in(&base, "task-10", &existing.to_string_lossy())
                .unwrap()
                .as_deref(),
            Some("before")
        );
        assert_eq!(
            read_before_copy_in(&base, "task-10", &created.to_string_lossy())
                .unwrap()
                .as_deref(),
            Some("")
        );
        assert!(read_before_copy_in(&base, "task-10", "missing.txt")
            .unwrap()
            .is_none());
        assert!(read_before_copy_in(&base, "../escape", "x").is_err());
    }

    #[test]
    fn diff_covers_a_file_written_in_two_rounds() {
        let base = temp_base();
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        let file = project.join("rounds.txt");
        fs::write(&file, "one\ntwo\n").unwrap();

        // Round 1 saves the first copy and writes a new line one.
        record_before_write_in(&base, "task-11", &file).unwrap();
        fs::write(&file, "one changed\ntwo\n").unwrap();
        record_after_write_in(&base, "task-11", &file, b"one changed\ntwo\n").unwrap();

        // Round 2 writes the same file. The saved copy must stay at round 0.
        record_before_write_in(&base, "task-11", &file).unwrap();
        fs::write(&file, "one changed\ntwo\nthree\n").unwrap();
        record_after_write_in(&base, "task-11", &file, b"one changed\ntwo\nthree\n").unwrap();

        let path = file.to_string_lossy().to_string();
        assert_eq!(
            read_before_copy_in(&base, "task-11", &path)
                .unwrap()
                .as_deref(),
            Some("one\ntwo\n")
        );

        let diff = diff_before_to_in(&base, "task-11", &path, "one changed\ntwo\nthree\n")
            .unwrap()
            .expect("a saved copy exists");
        assert!(diff.contains("-one"), "diff should remove the old line: {diff}");
        assert!(
            diff.contains("+one changed"),
            "diff should add the round 1 line: {diff}"
        );
        assert!(
            diff.contains("+three"),
            "diff should add the round 2 line: {diff}"
        );
    }

    #[test]
    fn reverts_one_file_and_leaves_the_other() {
        let base = temp_base();
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        let one = project.join("one.txt");
        let two = project.join("two.txt");
        fs::write(&one, "one before").unwrap();
        fs::write(&two, "two before").unwrap();

        for file in [&one, &two] {
            record_before_write_in(&base, "task-12", file).unwrap();
        }
        fs::write(&one, "one after").unwrap();
        record_after_write_in(&base, "task-12", &one, b"one after").unwrap();
        fs::write(&two, "two after").unwrap();
        record_after_write_in(&base, "task-12", &two, b"two after").unwrap();

        let report =
            undo_task_file_in(&base, "task-12", &project, &one.to_string_lossy(), false).unwrap();
        assert_eq!(report.restored.len(), 1);
        assert_eq!(fs::read_to_string(&one).unwrap(), "one before");
        assert_eq!(fs::read_to_string(&two).unwrap(), "two after");

        // The full undo must now touch only the second file.
        let rest = undo_task_in(&base, "task-12", &project, false).unwrap();
        assert_eq!(rest.restored.len(), 1);
        assert_eq!(fs::read_to_string(&two).unwrap(), "two before");
        assert_eq!(fs::read_to_string(&one).unwrap(), "one before");
        assert!(tasks_with_undo_in(&base).is_empty());
    }

    #[test]
    fn one_file_revert_then_task_undo_keeps_the_pre_task_content() {
        let base = temp_base();
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        let twice = project.join("twice.txt");
        let other = project.join("other.txt");
        fs::write(&twice, "twice before\n").unwrap();
        fs::write(&other, "other before\n").unwrap();

        // Round 1 writes both files.
        record_before_write_in(&base, "task-15", &twice).unwrap();
        record_before_write_in(&base, "task-15", &other).unwrap();
        fs::write(&twice, "twice after round 1\n").unwrap();
        record_after_write_in(&base, "task-15", &twice, b"twice after round 1\n").unwrap();
        fs::write(&other, "other after\n").unwrap();
        record_after_write_in(&base, "task-15", &other, b"other after\n").unwrap();

        // Round 2 writes the same file again. The saved copy must stay at the
        // state before the task.
        record_before_write_in(&base, "task-15", &twice).unwrap();
        fs::write(&twice, "twice after round 2\n").unwrap();
        record_after_write_in(&base, "task-15", &twice, b"twice after round 2\n").unwrap();

        // Revert the file that two rounds wrote.
        let reverted = undo_task_file_in(
            &base,
            "task-15",
            &project,
            &twice.to_string_lossy(),
            false,
        )
        .unwrap();
        assert_eq!(reverted.restored.len(), 1);
        assert_eq!(fs::read_to_string(&twice).unwrap(), "twice before\n");
        assert_eq!(fs::read_to_string(&other).unwrap(), "other after\n");

        // Undo this task now restores only the other file.
        let rest = undo_task_in(&base, "task-15", &project, false).unwrap();
        assert_eq!(rest.restored.len(), 1);
        assert!(rest.conflicts.is_empty());
        assert_eq!(fs::read_to_string(&other).unwrap(), "other before\n");
        assert_eq!(fs::read_to_string(&twice).unwrap(), "twice before\n");
        assert!(tasks_with_undo_in(&base).is_empty());
    }

    #[test]
    fn one_file_revert_blocks_on_a_later_change_until_forced() {
        let base = temp_base();
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        let file = project.join("later.txt");
        fs::write(&file, "before").unwrap();

        record_before_write_in(&base, "task-13", &file).unwrap();
        fs::write(&file, "written by task").unwrap();
        record_after_write_in(&base, "task-13", &file, b"written by task").unwrap();
        fs::write(&file, "newer work").unwrap();

        let blocked =
            undo_task_file_in(&base, "task-13", &project, &file.to_string_lossy(), false).unwrap();
        assert_eq!(blocked.conflicts.len(), 1);
        assert_eq!(fs::read_to_string(&file).unwrap(), "newer work");

        let forced =
            undo_task_file_in(&base, "task-13", &project, &file.to_string_lossy(), true).unwrap();
        assert_eq!(forced.restored.len(), 1);
        assert_eq!(forced.overwritten.len(), 1);
        assert_eq!(fs::read_to_string(&file).unwrap(), "before");
    }

    #[test]
    fn one_file_revert_removes_a_created_file_and_refuses_an_untouched_one() {
        let base = temp_base();
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        let created = project.join("created.txt");

        record_before_write_in(&base, "task-14", &created).unwrap();
        fs::write(&created, "new").unwrap();
        record_after_write_in(&base, "task-14", &created, b"new").unwrap();

        let report = undo_task_file_in(
            &base,
            "task-14",
            &project,
            &created.to_string_lossy(),
            false,
        )
        .unwrap();
        assert_eq!(report.removed.len(), 1);
        assert!(!created.exists());

        let missing = undo_task_file_in(
            &base,
            "task-14",
            &project,
            &project.join("other.txt").to_string_lossy(),
            false,
        );
        assert!(missing.is_err());
    }

    #[test]
    fn lists_only_tasks_with_an_open_undo_group() {
        let base = temp_base();
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        let file = project.join("listed.txt");
        fs::write(&file, "before").unwrap();

        record_before_write_in(&base, "task-8", &file).unwrap();
        fs::write(&file, "after").unwrap();
        record_after_write_in(&base, "task-8", &file, b"after").unwrap();

        // A task with no manifest must not be listed.
        fs::create_dir_all(base.join("task-9").join("logs")).unwrap();

        assert_eq!(tasks_with_undo_in(&base), vec!["task-8".to_string()]);

        undo_task_in(&base, "task-8", &project, false).unwrap();
        assert!(tasks_with_undo_in(&base).is_empty());
    }

    #[test]
    fn missing_written_hash_is_a_conflict() {
        let base = temp_base();
        let project = base.join("project");
        fs::create_dir_all(&project).unwrap();
        let file = project.join("legacy.txt");
        fs::write(&file, "before").unwrap();

        // An older manifest has no written hash, so the state is unknown.
        record_before_write_in(&base, "task-7", &file).unwrap();
        fs::write(&file, "after").unwrap();

        let blocked = undo_task_in(&base, "task-7", &project, false).unwrap();
        assert_eq!(blocked.conflicts.len(), 1);
        assert_eq!(fs::read_to_string(&file).unwrap(), "after");
    }
}
