//! Unified Queue Inbox, Diff Conflict Detection, and Post-Approval Test Hooks (§2.2 Slice 2).

use crate::enforcer::ActionClass;
use crate::history::{ActionCard, TaskRecord};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BatchCardTarget {
    pub task_id: String,
    pub card_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TestHookResult {
    pub project_dir: String,
    pub command: String,
    pub success: bool,
    pub exit_code: Option<i32>,
    pub raw_output: String,
    pub digested_summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchApprovalResult {
    pub approved_count: usize,
    pub rejected_count: usize,
    pub affected_projects: Vec<String>,
    pub test_hook_results: Vec<TestHookResult>,
}

/// One file that holds pending approval cards. The Rust rule alone decides
/// which card ids are safe, so the button count and the command agree.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileApprovalGroup {
    pub task_id: String,
    pub target_path: String,
    /// Pending write cards in the file that this feature groups.
    pub pending_count: usize,
    /// Card ids that the file button can apply.
    pub safe_card_ids: Vec<String>,
}

/// Result of approving the safe write cards of one file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileApprovalResult {
    /// Cards that were applied.
    pub approved_count: usize,
    /// Cards that failed when Kodiak tried to apply them.
    pub failed_count: usize,
    /// Pending cards in this file that were left for a look.
    pub skipped_count: usize,
}

/// Result of approving the safe write cards of a whole task.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskApprovalResult {
    /// Cards that were applied across every file.
    pub approved_count: usize,
    /// Cards that failed when Kodiak tried to apply them.
    pub failed_count: usize,
    /// Cards in the task that still await approval.
    pub skipped_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnifiedInboxItem {
    pub task_id: String,
    pub task_title: String,
    pub project_dir: String,
    pub card: ActionCard,
    pub line_ranges: Vec<(usize, usize)>,
    pub has_conflict: bool,
    pub conflicting_tasks: Vec<String>,
    pub conflict_description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnifiedInboxResponse {
    pub items: Vec<UnifiedInboxItem>,
    pub total_pending: usize,
    pub conflict_count: usize,
}

/// Parses unified diff text to extract targeted hunk line ranges `(start_line, end_line)`.
pub fn extract_diff_line_ranges(diff_text: &str) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    for line in diff_text.lines() {
        if line.starts_with("@@ ") {
            if let Some(end_idx) = line[3..].find("@@") {
                let header = line[3..3 + end_idx].trim();
                for part in header.split_whitespace() {
                    if let Some(stripped) = part.strip_prefix('+') {
                        let mut nums = stripped.split(',');
                        if let Some(start_str) = nums.next() {
                            if let Ok(start) = start_str.parse::<usize>() {
                                let len = nums
                                    .next()
                                    .and_then(|l| l.parse::<usize>().ok())
                                    .unwrap_or(1);
                                ranges.push((start, start + len.saturating_sub(1)));
                            }
                        }
                    }
                }
            }
        }
    }
    ranges
}

/// Determines whether two inclusive line ranges `[start, end]` overlap.
pub fn ranges_overlap(r1: (usize, usize), r2: (usize, usize)) -> bool {
    r1.0 <= r2.1 && r2.0 <= r1.1
}

/// Inspects proposed diffs across queued tasks and flags overlapping line ranges (§2.2).
pub fn detect_conflicts(items: &mut [UnifiedInboxItem]) {
    let len = items.len();
    for i in 0..len {
        for j in (i + 1)..len {
            // Only compare pending cards targeting the same project and same file path
            if items[i].project_dir == items[j].project_dir
                && items[i].card.target_path == items[j].card.target_path
                && !items[i].card.target_path.is_empty()
                && items[i].task_id != items[j].task_id
            {
                let ranges_i = &items[i].line_ranges;
                let ranges_j = &items[j].line_ranges;

                let mut overlaps = false;
                let mut overlap_detail = String::new();

                // If either has no explicit hunk ranges (e.g. whole-file rewrite/creation), they inherently conflict
                if ranges_i.is_empty() || ranges_j.is_empty() {
                    overlaps = true;
                    overlap_detail = format!(
                        "Whole-file modification collision on '{}'",
                        items[i].card.target_path
                    );
                } else {
                    for r_a in ranges_i {
                        for r_b in ranges_j {
                            if ranges_overlap(*r_a, *r_b) {
                                overlaps = true;
                                overlap_detail = format!(
                                    "Overlapping diff lines [{}-{}] vs [{}-{}] on '{}'",
                                    r_a.0, r_a.1, r_b.0, r_b.1, items[i].card.target_path
                                );
                                break;
                            }
                        }
                        if overlaps {
                            break;
                        }
                    }
                }

                if overlaps {
                    items[i].has_conflict = true;
                    if !items[i].conflicting_tasks.contains(&items[j].task_id) {
                        items[i].conflicting_tasks.push(items[j].task_id.clone());
                    }
                    items[i].conflict_description = Some(overlap_detail.clone());

                    items[j].has_conflict = true;
                    if !items[j].conflicting_tasks.contains(&items[i].task_id) {
                        items[j].conflicting_tasks.push(items[i].task_id.clone());
                    }
                    items[j].conflict_description = Some(overlap_detail);
                }
            }
        }
    }
}

/// True when a pending card is a file write or folder create that this
/// feature groups per file.
pub fn is_pending_write_card(card: &ActionCard) -> bool {
    if card.status != "pending_approval" {
        return false;
    }
    if !matches!(
        card.action_class,
        ActionClass::Create | ActionClass::Overwrite | ActionClass::Mkdir
    ) {
        return false;
    }
    let path = card.target_path.trim();
    !path.is_empty() && path != "."
}

/// True when a pending card can be approved without a per-card look: a plain
/// file write or folder create, with no safety warning and no large deletion.
/// Execute and request cards are never safe here, because a command can do
/// more than the text shows.
pub fn is_safe_write_card(card: &ActionCard, destructive_threshold: f64) -> bool {
    if !is_pending_write_card(card) {
        return false;
    }
    if card
        .inconsistency_note
        .as_deref()
        .is_some_and(|note| !note.trim().is_empty())
    {
        return false;
    }
    if card
        .warning_chip
        .as_deref()
        .is_some_and(|chip| !chip.trim().is_empty())
    {
        return false;
    }
    match card.removal_ratio {
        Some(ratio) => ratio <= destructive_threshold,
        None => true,
    }
}

/// Groups the pending write cards of one task per file. This is the only place
/// that decides which cards are safe per file, so the button count and the
/// approval command cannot disagree.
pub fn file_approval_groups(record: &TaskRecord, destructive_threshold: f64) -> Vec<FileApprovalGroup> {
    let mut groups: Vec<FileApprovalGroup> = Vec::new();
    for card in record.action_cards.iter().filter(|c| is_pending_write_card(c)) {
        let path = card.target_path.trim().to_string();
        let index = match groups.iter().position(|g| g.target_path == path) {
            Some(index) => index,
            None => {
                groups.push(FileApprovalGroup {
                    task_id: record.task_id.clone(),
                    target_path: path,
                    pending_count: 0,
                    safe_card_ids: Vec::new(),
                });
                groups.len() - 1
            }
        };
        groups[index].pending_count += 1;
        if is_safe_write_card(card, destructive_threshold) {
            groups[index].safe_card_ids.push(card.card_id.clone());
        }
    }
    groups
}

/// The files and safe card ids that the task-level button may apply. Files
/// with no safe card are left out, so this plan holds only cards that the
/// per-file rule already accepted.
pub fn safe_file_plans(groups: &[FileApprovalGroup]) -> Vec<(String, Vec<String>)> {
    groups
        .iter()
        .filter(|group| !group.safe_card_ids.is_empty())
        .map(|group| (group.target_path.clone(), group.safe_card_ids.clone()))
        .collect()
}

/// One file of one task that the project-wide approval button may apply.
#[derive(Debug, Clone, PartialEq)]
pub struct ProjectSafeFilePlan {
    pub task_id: String,
    pub target_path: String,
    pub safe_card_ids: Vec<String>,
}

/// The pending write groups of every task in one project. An empty project
/// path keeps every task. This is the data behind the project panel, so the
/// count and the filter agree with the button.
pub fn project_file_approval_groups(
    records: &[TaskRecord],
    project_dir: &str,
    destructive_threshold: f64,
) -> Vec<FileApprovalGroup> {
    records
        .iter()
        .filter(|record| project_dir.is_empty() || record.project_dir == project_dir)
        .flat_map(|record| file_approval_groups(record, destructive_threshold))
        .collect()
}

/// The files and safe card ids that the project-wide button may apply. It
/// keeps only tasks in the given project and only files that hold a safe card,
/// so a flagged card or a command card can never join the plan.
pub fn project_safe_plans(
    records: &[TaskRecord],
    project_dir: &str,
    destructive_threshold: f64,
) -> Vec<ProjectSafeFilePlan> {
    records
        .iter()
        .filter(|record| project_dir.is_empty() || record.project_dir == project_dir)
        .flat_map(|record| {
            let task_id = record.task_id.clone();
            safe_file_plans(&file_approval_groups(record, destructive_threshold))
                .into_iter()
                .map(move |(target_path, safe_card_ids)| ProjectSafeFilePlan {
                    task_id: task_id.clone(),
                    target_path,
                    safe_card_ids,
                })
        })
        .collect()
}

/// Detects the standard verification/test command for a given project root (§2.2).
pub fn detect_project_test_command(project_path: &Path) -> Option<String> {
    if project_path.join("Cargo.toml").exists() {
        return Some("cargo check".to_string());
    }
    if project_path.join("package.json").exists() {
        return Some("npm test".to_string());
    }
    if project_path.join("pytest.ini").exists()
        || project_path.join("pyproject.toml").exists()
        || project_path.join("setup.py").exists()
    {
        return Some("pytest".to_string());
    }
    if project_path.join("Makefile").exists() {
        return Some("make test".to_string());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::enforcer::ActionClass;

    #[test]
    fn test_safe_write_card_rules() {
        let mut card = ActionCard::default();
        card.status = "pending_approval".to_string();
        card.action_class = ActionClass::Overwrite;
        card.target_path = "src/main.rs".to_string();
        assert!(is_safe_write_card(&card, 0.4));

        card.warning_chip = Some("CAUTION: LARGE-SCALE DELETION (62% of file)".to_string());
        assert!(!is_safe_write_card(&card, 0.4));
        card.warning_chip = None;

        card.removal_ratio = Some(0.5);
        assert!(!is_safe_write_card(&card, 0.4));
        card.removal_ratio = None;

        card.action_class = ActionClass::Execute;
        assert!(!is_safe_write_card(&card, 0.4));

        card.action_class = ActionClass::Create;
        card.target_path = ".".to_string();
        assert!(!is_safe_write_card(&card, 0.4));

        card.target_path = "src/main.rs".to_string();
        card.status = "approved".to_string();
        assert!(!is_safe_write_card(&card, 0.4));
    }

    #[test]
    fn test_file_approval_groups_match_safe_cards() {
        let mut record = TaskRecord::default();
        record.task_id = "t1".to_string();

        let mut safe = ActionCard::default();
        safe.card_id = "c1".to_string();
        safe.status = "pending_approval".to_string();
        safe.action_class = ActionClass::Overwrite;
        safe.target_path = "src/main.rs".to_string();

        let mut flagged = ActionCard::default();
        flagged.card_id = "c2".to_string();
        flagged.status = "pending_approval".to_string();
        flagged.action_class = ActionClass::Overwrite;
        flagged.target_path = "src/main.rs".to_string();
        flagged.warning_chip = Some("CAUTION: LARGE-SCALE DELETION (62% of file)".to_string());

        let mut shell = ActionCard::default();
        shell.card_id = "c3".to_string();
        shell.status = "pending_approval".to_string();
        shell.action_class = ActionClass::Execute;
        shell.target_path = "src/main.rs".to_string();

        record.action_cards = vec![safe, flagged, shell];
        let groups = file_approval_groups(&record, 0.4);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].target_path, "src/main.rs");
        assert_eq!(groups[0].pending_count, 2);
        assert_eq!(groups[0].safe_card_ids, vec!["c1".to_string()]);
    }

    #[test]
    fn test_task_plan_keeps_only_safe_files() {
        let mut record = TaskRecord::default();
        record.task_id = "t1".to_string();

        let mut safe_a = ActionCard::default();
        safe_a.card_id = "a1".to_string();
        safe_a.status = "pending_approval".to_string();
        safe_a.action_class = ActionClass::Create;
        safe_a.target_path = "src/a.rs".to_string();

        let mut safe_b = ActionCard::default();
        safe_b.card_id = "b1".to_string();
        safe_b.status = "pending_approval".to_string();
        safe_b.action_class = ActionClass::Overwrite;
        safe_b.target_path = "src/b.rs".to_string();

        // Only a flagged card in this file, so the task button must skip it.
        let mut flagged = ActionCard::default();
        flagged.card_id = "c1".to_string();
        flagged.status = "pending_approval".to_string();
        flagged.action_class = ActionClass::Overwrite;
        flagged.target_path = "src/c.rs".to_string();
        flagged.removal_ratio = Some(0.9);

        record.action_cards = vec![safe_a, safe_b, flagged];
        let plan = safe_file_plans(&file_approval_groups(&record, 0.4));

        assert_eq!(plan.len(), 2);
        assert_eq!(plan[0], ("src/a.rs".to_string(), vec!["a1".to_string()]));
        assert_eq!(plan[1], ("src/b.rs".to_string(), vec!["b1".to_string()]));
        assert!(plan.iter().all(|(path, _)| path != "src/c.rs"));
    }

    /// The project panel must not list a task from another project.
    #[test]
    fn test_project_file_approval_groups_excludes_another_project() {
        let mut mine = TaskRecord::default();
        mine.task_id = "t-mine".to_string();
        mine.project_dir = "/tmp/proj-a".to_string();
        let mut my_card = ActionCard::default();
        my_card.card_id = "a1".to_string();
        my_card.status = "pending_approval".to_string();
        my_card.action_class = ActionClass::Overwrite;
        my_card.target_path = "src/a.rs".to_string();
        mine.action_cards = vec![my_card];

        let mut other = TaskRecord::default();
        other.task_id = "t-other".to_string();
        other.project_dir = "/tmp/proj-b".to_string();
        let mut other_card = ActionCard::default();
        other_card.card_id = "b1".to_string();
        other_card.status = "pending_approval".to_string();
        other_card.action_class = ActionClass::Overwrite;
        other_card.target_path = "src/b.rs".to_string();
        other.action_cards = vec![other_card];

        let records = vec![mine, other];
        let groups = project_file_approval_groups(&records, "/tmp/proj-a", 0.4);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].task_id, "t-mine");
        assert_eq!(groups[0].target_path, "src/a.rs");

        // An empty path keeps both tasks, for the all-projects case.
        assert_eq!(project_file_approval_groups(&records, "", 0.4).len(), 2);
    }

    /// The plan that `approve_project_safe_cards` applies must hold only safe
    /// write cards, never a flagged card or a command card.
    #[test]
    fn test_approve_project_safe_cards_never_includes_a_flagged_or_command_card() {
        let mut record = TaskRecord::default();
        record.task_id = "t1".to_string();
        record.project_dir = "/tmp/proj-a".to_string();

        let mut safe = ActionCard::default();
        safe.card_id = "safe-1".to_string();
        safe.status = "pending_approval".to_string();
        safe.action_class = ActionClass::Overwrite;
        safe.target_path = "src/main.rs".to_string();

        let mut flagged = ActionCard::default();
        flagged.card_id = "flagged-1".to_string();
        flagged.status = "pending_approval".to_string();
        flagged.action_class = ActionClass::Overwrite;
        flagged.target_path = "src/main.rs".to_string();
        flagged.warning_chip = Some("CAUTION: LARGE-SCALE DELETION (62% of file)".to_string());

        let mut command = ActionCard::default();
        command.card_id = "command-1".to_string();
        command.status = "pending_approval".to_string();
        command.action_class = ActionClass::Execute;
        command.target_path = "src/main.rs".to_string();

        record.action_cards = vec![safe, flagged, command];

        let plans = project_safe_plans(&[record], "/tmp/proj-a", 0.4);
        assert_eq!(plans.len(), 1);
        assert_eq!(plans[0].task_id, "t1");
        assert_eq!(plans[0].target_path, "src/main.rs");
        assert_eq!(plans[0].safe_card_ids, vec!["safe-1".to_string()]);
        assert!(!plans[0].safe_card_ids.contains(&"flagged-1".to_string()));
        assert!(!plans[0].safe_card_ids.contains(&"command-1".to_string()));
    }

    /// A task from another project must stay out of the project-wide plan.
    #[test]
    fn test_approve_project_safe_cards_excludes_another_project() {
        let mut mine = TaskRecord::default();
        mine.task_id = "t-mine".to_string();
        mine.project_dir = "/tmp/proj-a".to_string();
        let mut my_card = ActionCard::default();
        my_card.card_id = "a1".to_string();
        my_card.status = "pending_approval".to_string();
        my_card.action_class = ActionClass::Create;
        my_card.target_path = "src/a.rs".to_string();
        mine.action_cards = vec![my_card];

        let mut other = TaskRecord::default();
        other.task_id = "t-other".to_string();
        other.project_dir = "/tmp/proj-b".to_string();
        let mut other_card = ActionCard::default();
        other_card.card_id = "b1".to_string();
        other_card.status = "pending_approval".to_string();
        other_card.action_class = ActionClass::Create;
        other_card.target_path = "src/b.rs".to_string();
        other.action_cards = vec![other_card];

        let plans = project_safe_plans(&[mine, other], "/tmp/proj-a", 0.4);
        assert_eq!(plans.len(), 1);
        assert_eq!(plans[0].task_id, "t-mine");
        assert_eq!(plans[0].safe_card_ids, vec!["a1".to_string()]);
    }

    #[test]
    fn test_extract_diff_line_ranges() {
        let diff = r#"--- a/src/lib.rs
+++ b/src/lib.rs
@@ -10,5 +10,8 @@
 fn first() {}
@@ -50,10 +53,12 @@
 fn second() {}
"#;
        let ranges = extract_diff_line_ranges(diff);
        assert_eq!(ranges.len(), 2);
        assert_eq!(ranges[0], (10, 17)); // 10 + 8 - 1
        assert_eq!(ranges[1], (53, 64)); // 53 + 12 - 1
    }

    #[test]
    fn test_ranges_overlap() {
        assert!(ranges_overlap((10, 20), (15, 25)));
        assert!(ranges_overlap((15, 25), (10, 20)));
        assert!(ranges_overlap((10, 20), (20, 30))); // boundaries touch
        assert!(!ranges_overlap((10, 20), (21, 30))); // disjoint
        assert!(!ranges_overlap((30, 40), (10, 20)));
    }

    #[test]
    fn test_conflict_detection_same_file_overlapping_lines() {
        let mut card1 = ActionCard::default();
        card1.card_id = "c1".to_string();
        card1.target_path = "src/main.rs".to_string();
        card1.action_class = ActionClass::Overwrite;

        let mut card2 = ActionCard::default();
        card2.card_id = "c2".to_string();
        card2.target_path = "src/main.rs".to_string();
        card2.action_class = ActionClass::Overwrite;

        let mut items = vec![
            UnifiedInboxItem {
                task_id: "t1".to_string(),
                task_title: "Task 1".to_string(),
                project_dir: "/home/user/project_a".to_string(),
                card: card1,
                line_ranges: vec![(10, 25)],
                has_conflict: false,
                conflicting_tasks: Vec::new(),
                conflict_description: None,
            },
            UnifiedInboxItem {
                task_id: "t2".to_string(),
                task_title: "Task 2".to_string(),
                project_dir: "/home/user/project_a".to_string(),
                card: card2,
                line_ranges: vec![(20, 35)], // overlaps 20-25!
                has_conflict: false,
                conflicting_tasks: Vec::new(),
                conflict_description: None,
            },
        ];

        detect_conflicts(&mut items);

        assert!(items[0].has_conflict);
        assert_eq!(items[0].conflicting_tasks, vec!["t2"]);
        assert!(items[0].conflict_description.as_ref().unwrap().contains("Overlapping diff lines"));

        assert!(items[1].has_conflict);
        assert_eq!(items[1].conflicting_tasks, vec!["t1"]);
    }

    #[test]
    fn test_no_conflict_different_files_or_disjoint_lines() {
        let mut card1 = ActionCard::default();
        card1.target_path = "src/main.rs".to_string();

        let mut card2 = ActionCard::default();
        card2.target_path = "src/main.rs".to_string();

        let mut items = vec![
            UnifiedInboxItem {
                task_id: "t1".to_string(),
                task_title: "Task 1".to_string(),
                project_dir: "/home/user/project_a".to_string(),
                card: card1,
                line_ranges: vec![(10, 20)],
                has_conflict: false,
                conflicting_tasks: Vec::new(),
                conflict_description: None,
            },
            UnifiedInboxItem {
                task_id: "t2".to_string(),
                task_title: "Task 2".to_string(),
                project_dir: "/home/user/project_a".to_string(),
                card: card2,
                line_ranges: vec![(50, 70)], // disjoint!
                has_conflict: false,
                conflicting_tasks: Vec::new(),
                conflict_description: None,
            },
        ];

        detect_conflicts(&mut items);

        assert!(!items[0].has_conflict);
        assert!(!items[1].has_conflict);
    }

    #[test]
    fn test_detect_project_test_command() {
        let temp_dir = std::env::temp_dir().join("kodiak_test_cmd_detect");
        let _ = std::fs::remove_dir_all(&temp_dir);
        std::fs::create_dir_all(&temp_dir).unwrap();

        std::fs::write(temp_dir.join("Cargo.toml"), "[package]\nname=\"foo\"").unwrap();
        assert_eq!(
            detect_project_test_command(&temp_dir),
            Some("cargo check".to_string())
        );

        let _ = std::fs::remove_file(temp_dir.join("Cargo.toml"));
        std::fs::write(temp_dir.join("package.json"), "{}").unwrap();
        assert_eq!(
            detect_project_test_command(&temp_dir),
            Some("npm test".to_string())
        );
    }
}
