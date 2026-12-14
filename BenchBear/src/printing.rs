//! Optional SliceBear bridge.
//!
//! SliceBear keeps its spool list in `filament.toml` and its printer profiles in
//! `*.toml` files with a `[machine]` table. BenchBear reads those files on demand
//! and can merge its spool list into them, so one filament inventory serves both apps.
//! Nothing here runs automatically: the user chooses Sync or Push.

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use crate::config::AppConfig;
use crate::db::Database;
use crate::models::{FilamentSpool, UpsertFilamentSpool, UpsertPrintMachine};

#[derive(Debug, Clone, Serialize)]
pub struct SliceBearStatus {
    pub detected: bool,
    pub base_dir: String,
    pub filament_file: String,
    pub profile_dir: String,
    pub spool_count: usize,
    pub machine_count: usize,
}

struct SliceBearSpool {
    id: u64,
    name: String,
    material: String,
    color_name: String,
    color: String,
    full_g: f64,
    remaining_g: f64,
    link: String,
    notes: String,
}

fn home_dir() -> Option<PathBuf> {
    env::var("HOME")
        .ok()
        .or_else(|| env::var("USERPROFILE").ok())
        .map(PathBuf::from)
}

fn xdg_config_dir() -> Option<PathBuf> {
    env::var("XDG_CONFIG_HOME")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .map(PathBuf::from)
}

fn xdg_data_dir() -> Option<PathBuf> {
    env::var("XDG_DATA_HOME")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| home_dir().map(|home| home.join(".local/share")))
}

/// The folder the user named, then the environment, then the SliceBear default.
fn base_dir(cfg: &AppConfig) -> PathBuf {
    if let Some(dir) = &cfg.slicebear_config_dir {
        return dir.clone();
    }
    xdg_config_dir()
        .or_else(|| home_dir().map(|home| home.join(".config")))
        .unwrap_or_else(|| PathBuf::from("."))
        .join("slicebear")
}

fn find_existing_filament(cfg: &AppConfig) -> Option<PathBuf> {
    let base = base_dir(cfg);
    let mut candidates = vec![base.join("filament.toml")];
    // A configured folder is the only place to look. Do not fall back to the
    // real user folder: tests and alternate installs must not touch it.
    if cfg.slicebear_config_dir.is_some() {
        return candidates.into_iter().find(|path| path.is_file());
    }
    if let Some(config) = xdg_config_dir() {
        candidates.push(config.join("slicebear/filament.toml"));
    }
    if let Some(home) = home_dir() {
        candidates.push(home.join(".config/slicebear/filament.toml"));
    }
    candidates.into_iter().find(|path| path.is_file())
}

/// Where a Push writes: the existing file when there is one, else the base folder.
pub fn filament_file(cfg: &AppConfig) -> PathBuf {
    find_existing_filament(cfg).unwrap_or_else(|| base_dir(cfg).join("filament.toml"))
}

fn machine_files(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if path.file_name().and_then(|n| n.to_str()) == Some("materials.toml") {
            continue;
        }
        if path.extension().and_then(|e| e.to_str()) != Some("toml") {
            continue;
        }
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(value) = text.parse::<toml::Value>() else {
            continue;
        };
        if value
            .get("machine")
            .and_then(|machine| machine.as_table())
            .is_some()
        {
            out.push(path);
        }
    }
    out.sort();
    out
}

fn profile_dir(cfg: &AppConfig) -> PathBuf {
    let base = base_dir(cfg);
    let mut candidates = vec![base.clone(), base.join("configs")];
    if cfg.slicebear_config_dir.is_some() {
        for candidate in &candidates {
            if !machine_files(candidate).is_empty() {
                return candidate.clone();
            }
        }
        return base.join("configs");
    }
    if let Some(data) = xdg_data_dir() {
        candidates.push(data.join("slicebear/configs"));
    }
    if let Some(home) = home_dir() {
        candidates.push(home.join(".local/share/slicebear/configs"));
    }
    for candidate in candidates {
        if !machine_files(&candidate).is_empty() {
            return candidate;
        }
    }
    base.join("configs")
}

fn table_str(table: &toml::Value, key: &str) -> String {
    table
        .get(key)
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim()
        .to_string()
}

fn table_f64(table: &toml::Value, key: &str) -> f64 {
    table
        .get(key)
        .and_then(|value| {
            value
                .as_float()
                .or_else(|| value.as_integer().map(|i| i as f64))
        })
        .unwrap_or(0.0)
}

fn normalize_hex(raw: &str) -> String {
    let text = raw.trim().trim_start_matches('#');
    let expanded = match text.len() {
        3 => text.chars().flat_map(|c| [c, c]).collect::<String>(),
        6 => text.to_string(),
        _ => return "#C9CDD4".to_string(),
    };
    if !expanded.chars().all(|c| c.is_ascii_hexdigit()) {
        return "#C9CDD4".to_string();
    }
    format!("#{}", expanded.to_ascii_uppercase())
}

fn spools_from_value(value: &toml::Value) -> Vec<SliceBearSpool> {
    let mut out = Vec::new();
    if let Some(items) = value.get("spools").and_then(|item| item.as_array()) {
        for item in items {
            let name = table_str(item, "name");
            if name.is_empty() {
                continue;
            }
            let full = table_f64(item, "full_g").max(1.0);
            let remaining = table_f64(item, "remaining_g").clamp(0.0, full);
            out.push(SliceBearSpool {
                id: item
                    .get("id")
                    .and_then(|id| id.as_integer())
                    .unwrap_or(0)
                    .max(0) as u64,
                name,
                material: table_str(item, "material").to_lowercase(),
                color_name: table_str(item, "color_name"),
                color: normalize_hex(&table_str(item, "color")),
                full_g: full,
                remaining_g: remaining,
                link: table_str(item, "link"),
                notes: table_str(item, "notes"),
            });
        }
    }
    out
}

fn read_spools(path: &Path) -> Result<Vec<SliceBearSpool>> {
    let text = fs::read_to_string(path)
        .with_context(|| format!("Cannot read SliceBear spools at {}", path.display()))?;
    let value: toml::Value = toml::from_str(&text)
        .with_context(|| format!("Cannot parse SliceBear spools at {}", path.display()))?;
    Ok(spools_from_value(&value))
}

fn spool_table_id(table: &toml::Table) -> u64 {
    table
        .get("id")
        .and_then(|id| id.as_integer())
        .unwrap_or(0)
        .max(0) as u64
}

/// Write the known spool fields into a table. Other keys stay unchanged.
fn write_spool_fields(row: &mut toml::Table, id: u64, spool: &FilamentSpool) {
    row.insert("id".to_string(), toml::Value::Integer(id as i64));
    row.insert("name".to_string(), toml::Value::String(spool.name.clone()));
    row.insert(
        "material".to_string(),
        toml::Value::String(spool.material.clone()),
    );
    row.insert(
        "color_name".to_string(),
        toml::Value::String(spool.color_name.clone()),
    );
    row.insert(
        "color".to_string(),
        toml::Value::String(normalize_hex(&spool.color_hex)),
    );
    row.insert("full_g".to_string(), toml::Value::Float(spool.full_g));
    row.insert(
        "remaining_g".to_string(),
        toml::Value::Float(spool.remaining_g),
    );
    row.insert("link".to_string(), toml::Value::String(spool.link.clone()));
    row.insert(
        "notes".to_string(),
        toml::Value::String(spool.notes.clone()),
    );
}

fn parse_machine_profile(path: &Path) -> Option<UpsertPrintMachine> {
    let text = fs::read_to_string(path).ok()?;
    let value: toml::Value = text.parse().ok()?;
    let machine = value.get("machine")?;
    if machine.as_table().is_none() {
        return None;
    }
    let name = table_str(machine, "name");
    if name.is_empty() {
        return None;
    }
    let bounds = value.get("bounds");
    let mut bed_x = bounds.map(|b| table_f64(b, "bed_x_mm")).unwrap_or(0.0);
    let mut bed_y = bounds.map(|b| table_f64(b, "bed_y_mm")).unwrap_or(0.0);
    if bed_x <= 0.0 {
        let mut radius = bounds.map(|b| table_f64(b, "bed_radius_mm")).unwrap_or(0.0);
        if radius <= 0.0 {
            radius = bounds.map(|b| table_f64(b, "delta_radius")).unwrap_or(0.0);
        }
        if radius > 0.0 {
            bed_x = radius * 2.0;
            bed_y = radius * 2.0;
        }
    }
    let bed_z = bounds.map(|b| table_f64(b, "max_z_mm")).unwrap_or(0.0);
    let slicebear_id = table_str(machine, "id");
    Some(UpsertPrintMachine {
        id: None,
        name,
        kinematics: table_str(machine, "kinematics"),
        firmware: table_str(machine, "firmware"),
        nozzle_mm: {
            let value = table_f64(machine, "nozzle_diameter_mm");
            if value > 0.0 {
                value
            } else {
                0.4
            }
        },
        filament_mm: {
            let value = table_f64(machine, "filament_diameter_mm");
            if value > 0.0 {
                value
            } else {
                1.75
            }
        },
        bed_x_mm: bed_x,
        bed_y_mm: bed_y,
        bed_z_mm: bed_z,
        config_path: path.display().to_string(),
        slicebear_id,
        notes: String::new(),
    })
}

pub fn detect(cfg: &AppConfig) -> SliceBearStatus {
    let base = base_dir(cfg);
    let filament = find_existing_filament(cfg);
    let profiles = profile_dir(cfg);
    let spool_count = filament
        .as_deref()
        .and_then(|path| read_spools(path).ok())
        .map(|spools| spools.len())
        .unwrap_or(0);
    let machine_count = machine_files(&profiles).len();
    SliceBearStatus {
        detected: filament.is_some() || machine_count > 0,
        base_dir: base.display().to_string(),
        filament_file: filament
            .unwrap_or_else(|| base.join("filament.toml"))
            .display()
            .to_string(),
        profile_dir: profiles.display().to_string(),
        spool_count,
        machine_count,
    }
}

const PRINT_SYNC_BASELINE_KEY: &str = "printing_sync_baseline_v1";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct SpoolSnapshot {
    name: String,
    material: String,
    color_name: String,
    color_hex: String,
    full_g: f64,
    remaining_g: f64,
    link: String,
    notes: String,
}

impl SpoolSnapshot {
    fn from_local(spool: &FilamentSpool) -> Self {
        Self {
            name: spool.name.trim().to_string(),
            material: spool.material.trim().to_lowercase(),
            color_name: spool.color_name.trim().to_string(),
            color_hex: normalize_hex(&spool.color_hex),
            full_g: spool.full_g,
            remaining_g: spool.remaining_g,
            link: spool.link.trim().to_string(),
            notes: spool.notes.trim().to_string(),
        }
    }

    fn from_remote(spool: &SliceBearSpool) -> Self {
        Self {
            name: spool.name.trim().to_string(),
            material: spool.material.trim().to_lowercase(),
            color_name: spool.color_name.trim().to_string(),
            color_hex: spool.color.clone(),
            full_g: spool.full_g,
            remaining_g: spool.remaining_g,
            link: spool.link.trim().to_string(),
            notes: spool.notes.trim().to_string(),
        }
    }

    fn changed_fields(&self, other: &Self) -> Vec<&'static str> {
        let mut out = Vec::new();
        if self.name != other.name {
            out.push("name");
        }
        if self.material != other.material {
            out.push("material");
        }
        if self.color_name != other.color_name {
            out.push("color_name");
        }
        if self.color_hex != other.color_hex {
            out.push("color_hex");
        }
        if self.full_g != other.full_g {
            out.push("full_g");
        }
        if self.remaining_g != other.remaining_g {
            out.push("remaining_g");
        }
        if self.link != other.link {
            out.push("link");
        }
        if self.notes != other.notes {
            out.push("notes");
        }
        out
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct MachineSnapshot {
    name: String,
    kinematics: String,
    firmware: String,
    nozzle_mm: f64,
    filament_mm: f64,
    bed_x_mm: f64,
    bed_y_mm: f64,
    bed_z_mm: f64,
}

impl MachineSnapshot {
    fn from_local(machine: &crate::models::PrintMachine) -> Self {
        Self {
            name: machine.name.trim().to_string(),
            kinematics: machine.kinematics.trim().to_string(),
            firmware: machine.firmware.trim().to_string(),
            nozzle_mm: machine.nozzle_mm,
            filament_mm: machine.filament_mm,
            bed_x_mm: machine.bed_x_mm,
            bed_y_mm: machine.bed_y_mm,
            bed_z_mm: machine.bed_z_mm,
        }
    }

    fn from_remote(machine: &UpsertPrintMachine) -> Self {
        Self {
            name: machine.name.trim().to_string(),
            kinematics: machine.kinematics.trim().to_string(),
            firmware: machine.firmware.trim().to_string(),
            nozzle_mm: machine.nozzle_mm,
            filament_mm: machine.filament_mm,
            bed_x_mm: machine.bed_x_mm,
            bed_y_mm: machine.bed_y_mm,
            bed_z_mm: machine.bed_z_mm,
        }
    }

    fn changed_fields(&self, other: &Self) -> Vec<&'static str> {
        let mut out = Vec::new();
        if self.name != other.name {
            out.push("name");
        }
        if self.kinematics != other.kinematics {
            out.push("kinematics");
        }
        if self.firmware != other.firmware {
            out.push("firmware");
        }
        if self.nozzle_mm != other.nozzle_mm {
            out.push("nozzle_mm");
        }
        if self.filament_mm != other.filament_mm {
            out.push("filament_mm");
        }
        if self.bed_x_mm != other.bed_x_mm {
            out.push("bed_x_mm");
        }
        if self.bed_y_mm != other.bed_y_mm {
            out.push("bed_y_mm");
        }
        if self.bed_z_mm != other.bed_z_mm {
            out.push("bed_z_mm");
        }
        out
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct SyncBaseline {
    #[serde(default)]
    spools: BTreeMap<String, SpoolSnapshot>,
    #[serde(default)]
    machines: BTreeMap<String, MachineSnapshot>,
    /// Keys that the user deleted in BenchBear and chose to keep deleted.
    #[serde(default)]
    deleted_spools: BTreeSet<String>,
    #[serde(default)]
    deleted_machines: BTreeSet<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SyncConflict {
    pub kind: String,
    pub key: String,
    pub name: String,
    pub fields: Vec<String>,
    /// The BenchBear values. `null` means BenchBear deleted the record.
    pub local: serde_json::Value,
    pub remote: serde_json::Value,
}

#[derive(Debug, Default, Serialize)]
pub struct SyncReport {
    pub spools: usize,
    pub machines: usize,
    pub kept_spools: usize,
    pub kept_machines: usize,
    /// Records that stay deleted because BenchBear no longer has them.
    pub stay_deleted: usize,
    pub conflicts: Vec<SyncConflict>,
}

#[derive(Debug, Deserialize)]
pub struct SyncChoice {
    pub kind: String,
    pub key: String,
    pub choice: String,
}

fn machine_sync_key(slicebear_id: &str, config_path: &str) -> String {
    let id = slicebear_id.trim();
    if id.is_empty() {
        format!("path:{}", config_path.trim())
    } else {
        format!("id:{id}")
    }
}

fn load_baseline(db: &Database) -> Result<SyncBaseline> {
    Ok(db
        .get_meta(PRINT_SYNC_BASELINE_KEY)?
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default())
}

fn save_baseline(db: &Database, baseline: &SyncBaseline) -> Result<()> {
    db.set_meta(PRINT_SYNC_BASELINE_KEY, &serde_json::to_string(baseline)?)
}

fn choice_for<'a>(choices: &'a [SyncChoice], kind: &str, key: &str) -> Option<&'a str> {
    choices
        .iter()
        .find(|choice| choice.kind == kind && choice.key == key)
        .map(|choice| choice.choice.as_str())
}

fn apply_spool(
    db: &Database,
    remote: &SliceBearSpool,
    local: Option<&FilamentSpool>,
) -> Result<FilamentSpool> {
    db.upsert_filament_spool(&UpsertFilamentSpool {
        id: local.map(|spool| spool.id),
        name: remote.name.clone(),
        material: remote.material.clone(),
        color_name: remote.color_name.clone(),
        color_hex: remote.color.clone(),
        brand: local.map(|spool| spool.brand.clone()).unwrap_or_default(),
        diameter_mm: local.map(|spool| spool.diameter_mm).unwrap_or(1.75),
        full_g: remote.full_g,
        remaining_g: remote.remaining_g,
        price: local.map(|spool| spool.price).unwrap_or(0.0),
        location: local
            .map(|spool| spool.location.clone())
            .unwrap_or_default(),
        link: remote.link.clone(),
        notes: remote.notes.clone(),
        slicebear_id: remote.id.to_string(),
    })
}

fn apply_machine(
    db: &Database,
    remote: &UpsertPrintMachine,
    local: Option<&crate::models::PrintMachine>,
) -> Result<crate::models::PrintMachine> {
    db.upsert_print_machine(&UpsertPrintMachine {
        id: local.map(|machine| machine.id),
        name: remote.name.clone(),
        kinematics: remote.kinematics.clone(),
        firmware: remote.firmware.clone(),
        nozzle_mm: remote.nozzle_mm,
        filament_mm: remote.filament_mm,
        bed_x_mm: remote.bed_x_mm,
        bed_y_mm: remote.bed_y_mm,
        bed_z_mm: remote.bed_z_mm,
        config_path: remote.config_path.clone(),
        slicebear_id: remote.slicebear_id.clone(),
        notes: local
            .map(|machine| machine.notes.clone())
            .unwrap_or_default(),
    })
}

fn spool_conflict(key: String, local: &SpoolSnapshot, remote: &SpoolSnapshot) -> SyncConflict {
    SyncConflict {
        kind: "spool".to_string(),
        key,
        name: remote.name.clone(),
        fields: local
            .changed_fields(remote)
            .into_iter()
            .map(str::to_string)
            .collect(),
        local: serde_json::to_value(local).unwrap_or(serde_json::Value::Null),
        remote: serde_json::to_value(remote).unwrap_or(serde_json::Value::Null),
    }
}

fn deleted_conflict(
    kind: &str,
    key: String,
    name: &str,
    remote: &impl Serialize,
) -> SyncConflict {
    let remote = serde_json::to_value(remote).unwrap_or(serde_json::Value::Null);
    SyncConflict {
        kind: kind.to_string(),
        key,
        name: name.to_string(),
        fields: remote
            .as_object()
            .map(|map| map.keys().cloned().collect())
            .unwrap_or_default(),
        local: serde_json::Value::Null,
        remote,
    }
}

fn machine_conflict(
    key: String,
    local: &MachineSnapshot,
    remote: &MachineSnapshot,
) -> SyncConflict {
    SyncConflict {
        kind: "machine".to_string(),
        key,
        name: remote.name.clone(),
        fields: local
            .changed_fields(remote)
            .into_iter()
            .map(str::to_string)
            .collect(),
        local: serde_json::to_value(local).unwrap_or(serde_json::Value::Null),
        remote: serde_json::to_value(remote).unwrap_or(serde_json::Value::Null),
    }
}

fn run_sync(db: &Database, cfg: &AppConfig, choices: &[SyncChoice]) -> Result<SyncReport> {
    let mut baseline = load_baseline(db)?;
    let mut report = SyncReport::default();
    let local_spools = db.list_filament_spools()?;

    if let Some(path) = find_existing_filament(cfg) {
        let mut seen_spools = BTreeSet::new();
        for remote in read_spools(&path)? {
            let key = remote.id.to_string();
            seen_spools.insert(key.clone());
            let remote_snap = SpoolSnapshot::from_remote(&remote);
            let local = local_spools
                .iter()
                .find(|spool| spool.slicebear_id == key)
                .cloned();
            let Some(local) = local else {
                // A kept delete stays quiet until the SliceBear record changes.
                // Then Sync asks again, so the user can undo the choice.
                if baseline.deleted_spools.contains(&key) {
                    if baseline.spools.get(&key) == Some(&remote_snap) {
                        report.stay_deleted += 1;
                        continue;
                    }
                    match choice_for(choices, "spool", &key) {
                        Some("local") => {
                            baseline.spools.insert(key, remote_snap);
                            report.stay_deleted += 1;
                        }
                        Some("remote") => {
                            baseline.deleted_spools.remove(&key);
                            apply_spool(db, &remote, None)?;
                            baseline.spools.insert(key, remote_snap);
                            report.spools += 1;
                        }
                        _ => report.conflicts.push(deleted_conflict(
                            "spool",
                            key,
                            &remote.name,
                            &remote_snap,
                        )),
                    }
                    continue;
                }
                // BenchBear deleted a spool that it synced before. Keep the
                // SliceBear values with the tombstone, so the choice can expire.
                if baseline.spools.contains_key(&key) {
                    match choice_for(choices, "spool", &key) {
                        Some("local") => {
                            baseline.spools.insert(key.clone(), remote_snap);
                            baseline.deleted_spools.insert(key);
                            report.stay_deleted += 1;
                        }
                        Some("remote") => {
                            apply_spool(db, &remote, None)?;
                            baseline.spools.insert(key, remote_snap);
                            report.spools += 1;
                        }
                        _ => report.conflicts.push(deleted_conflict(
                            "spool",
                            key,
                            &remote.name,
                            &remote_snap,
                        )),
                    }
                    continue;
                }
                // New in SliceBear.
                apply_spool(db, &remote, None)?;
                baseline.spools.insert(key, remote_snap);
                report.spools += 1;
                continue;
            };
            baseline.deleted_spools.remove(&key);
            let local_snap = SpoolSnapshot::from_local(&local);
            if local_snap == remote_snap {
                baseline.spools.insert(key, remote_snap);
                continue;
            }
            let base = baseline.spools.get(&key);
            let local_changed = base.is_none_or(|base| base != &local_snap);
            let remote_changed = base.is_none_or(|base| base != &remote_snap);
            if !local_changed {
                apply_spool(db, &remote, Some(&local))?;
                baseline.spools.insert(key, remote_snap);
                report.spools += 1;
            } else if !remote_changed {
                report.kept_spools += 1;
            } else {
                match choice_for(choices, "spool", &key) {
                    Some("local") => {
                        baseline.spools.insert(key, remote_snap);
                        report.kept_spools += 1;
                    }
                    Some("remote") => {
                        apply_spool(db, &remote, Some(&local))?;
                        baseline.spools.insert(key, remote_snap);
                        report.spools += 1;
                    }
                    _ => report
                        .conflicts
                        .push(spool_conflict(key, &local_snap, &remote_snap)),
                }
            }
        }
        // A kept delete for a spool that SliceBear no longer has is dead. Drop
        // the marker and its stored values, so the baseline does not grow.
        let vanished: Vec<String> = baseline
            .deleted_spools
            .iter()
            .filter(|key| !seen_spools.contains(*key))
            .cloned()
            .collect();
        for key in vanished {
            baseline.deleted_spools.remove(&key);
            baseline.spools.remove(&key);
        }
    }

    let local_machines = db.list_print_machines()?;
    let mut seen_machines = BTreeSet::new();
    for path in machine_files(&profile_dir(cfg)) {
        let Some(remote) = parse_machine_profile(&path) else {
            continue;
        };
        let key = machine_sync_key(&remote.slicebear_id, &remote.config_path);
        seen_machines.insert(key.clone());
        let remote_snap = MachineSnapshot::from_remote(&remote);
        let local = local_machines
            .iter()
            .find(|machine| {
                (!remote.slicebear_id.trim().is_empty()
                    && machine.slicebear_id == remote.slicebear_id)
                    || (!remote.config_path.trim().is_empty()
                        && machine.config_path == remote.config_path)
            })
            .cloned();
        let Some(local) = local else {
            // A kept delete stays quiet until the SliceBear profile changes.
            // Then Sync asks again, so the user can undo the choice.
            if baseline.deleted_machines.contains(&key) {
                if baseline.machines.get(&key) == Some(&remote_snap) {
                    report.stay_deleted += 1;
                    continue;
                }
                match choice_for(choices, "machine", &key) {
                    Some("local") => {
                        baseline.machines.insert(key, remote_snap);
                        report.stay_deleted += 1;
                    }
                    Some("remote") => {
                        baseline.deleted_machines.remove(&key);
                        apply_machine(db, &remote, None)?;
                        baseline.machines.insert(key, remote_snap);
                        report.machines += 1;
                    }
                    _ => report.conflicts.push(deleted_conflict(
                        "machine",
                        key,
                        &remote.name,
                        &remote_snap,
                    )),
                }
                continue;
            }
            // BenchBear deleted a printer that it synced before. Keep the
            // SliceBear values with the tombstone, so the choice can expire.
            if baseline.machines.contains_key(&key) {
                match choice_for(choices, "machine", &key) {
                    Some("local") => {
                        baseline.machines.insert(key.clone(), remote_snap);
                        baseline.deleted_machines.insert(key);
                        report.stay_deleted += 1;
                    }
                    Some("remote") => {
                        apply_machine(db, &remote, None)?;
                        baseline.machines.insert(key, remote_snap);
                        report.machines += 1;
                    }
                    _ => report.conflicts.push(deleted_conflict(
                        "machine",
                        key,
                        &remote.name,
                        &remote_snap,
                    )),
                }
                continue;
            }
            // New in SliceBear.
            apply_machine(db, &remote, None)?;
            baseline.machines.insert(key, remote_snap);
            report.machines += 1;
            continue;
        };
        baseline.deleted_machines.remove(&key);
        let local_snap = MachineSnapshot::from_local(&local);
        if local_snap == remote_snap {
            baseline.machines.insert(key, remote_snap);
            continue;
        }
        let base = baseline.machines.get(&key);
        let local_changed = base.is_none_or(|base| base != &local_snap);
        let remote_changed = base.is_none_or(|base| base != &remote_snap);
        if !local_changed {
            apply_machine(db, &remote, Some(&local))?;
            baseline.machines.insert(key, remote_snap);
            report.machines += 1;
        } else if !remote_changed {
            report.kept_machines += 1;
        } else {
            match choice_for(choices, "machine", &key) {
                Some("local") => {
                    baseline.machines.insert(key, remote_snap);
                    report.kept_machines += 1;
                }
                Some("remote") => {
                    apply_machine(db, &remote, Some(&local))?;
                    baseline.machines.insert(key, remote_snap);
                    report.machines += 1;
                }
                _ => report
                    .conflicts
                    .push(machine_conflict(key, &local_snap, &remote_snap)),
            }
        }
    }
    // Drop a kept delete for a printer that SliceBear no longer has.
    let vanished: Vec<String> = baseline
        .deleted_machines
        .iter()
        .filter(|key| !seen_machines.contains(*key))
        .cloned()
        .collect();
    for key in vanished {
        baseline.deleted_machines.remove(&key);
        baseline.machines.remove(&key);
    }

    save_baseline(db, &baseline)?;
    Ok(report)
}

/// Read SliceBear spools and machine profiles into the BenchBear database.
/// A record that changed on both sides is returned as a conflict and is not written.
pub fn sync_from_slicebear(db: &Database, cfg: &AppConfig) -> Result<SyncReport> {
    run_sync(db, cfg, &[])
}

pub fn resolve_slicebear_conflicts(
    db: &Database,
    cfg: &AppConfig,
    choices: &[SyncChoice],
) -> Result<SyncReport> {
    run_sync(db, cfg, choices)
}

/// Merge the BenchBear spool list into SliceBear's `filament.toml`.
///
/// Spools that exist only in SliceBear are kept, so a push cannot lose a spool
/// that was added in SliceBear after the last sync. A spool that both apps know
/// is updated from BenchBear. A spool that the user deleted here and kept
/// deleted is removed from SliceBear too.
pub fn push_to_slicebear(db: &Database, cfg: &AppConfig) -> Result<String> {
    let path = filament_file(cfg);
    let existing = match fs::read_to_string(&path) {
        Ok(text) => {
            Some(toml::from_str::<toml::Value>(&text).with_context(|| {
                format!("Cannot parse {}. No file was changed.", path.display())
            })?)
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => return Err(err).with_context(|| format!("Cannot read {}.", path.display())),
    };
    let existing_root = existing.as_ref().and_then(|value| value.as_table());
    let existing_spools: Vec<toml::Value> = existing_root
        .and_then(|root| root.get("spools"))
        .and_then(|spools| spools.as_array())
        .cloned()
        .unwrap_or_default();
    let spools = db.list_filament_spools()?;
    let kept_deleted = load_baseline(db)?.deleted_spools;

    let mut ids: Vec<u64> = Vec::new();
    let mut highest = existing_spools
        .iter()
        .filter_map(|spool| spool.as_table())
        .map(spool_table_id)
        .max()
        .unwrap_or(0)
        .max(
            spools
                .iter()
                .filter_map(|spool| spool.slicebear_id.parse::<u64>().ok())
                .max()
                .unwrap_or(0),
        );
    let mut next_free = highest + 1;
    let mut rows = Vec::new();

    // Keep the SliceBear order and unknown keys. Update the spools that BenchBear knows.
    for old in &existing_spools {
        let Some(table) = old.as_table() else {
            rows.push(old.clone());
            continue;
        };
        let old_id = spool_table_id(table);
        if kept_deleted.contains(&old_id.to_string()) {
            continue;
        }
        let mut id = old_id;
        if id == 0 || ids.contains(&id) {
            while ids.contains(&next_free) {
                next_free += 1;
            }
            id = next_free;
            next_free += 1;
        }
        ids.push(id);
        highest = highest.max(id);
        let mut row = table.clone();
        if let Some(spool) = spools.iter().find(|spool| {
            !spool.slicebear_id.is_empty() && spool.slicebear_id == old_id.to_string()
        }) {
            write_spool_fields(&mut row, id, spool);
        } else if id != old_id {
            row.insert("id".to_string(), toml::Value::Integer(id as i64));
        }
        rows.push(toml::Value::Table(row));
    }

    // Add the BenchBear spools that SliceBear does not have yet.
    for spool in &spools {
        let known = !spool.slicebear_id.is_empty()
            && existing_spools
                .iter()
                .filter_map(|old| old.as_table())
                .any(|table| spool_table_id(table).to_string() == spool.slicebear_id);
        if known {
            continue;
        }
        let mut id = spool.slicebear_id.parse::<u64>().ok().unwrap_or(0);
        if id == 0 || ids.contains(&id) {
            while ids.contains(&next_free) {
                next_free += 1;
            }
            id = next_free;
            next_free += 1;
        }
        ids.push(id);
        highest = highest.max(id);
        let mut row = toml::Table::new();
        write_spool_fields(&mut row, id, spool);
        rows.push(toml::Value::Table(row));
    }

    let mut root = existing_root.cloned().unwrap_or_default();
    let selected = root.get("selected").and_then(|value| value.as_integer());
    let existing_next_id = root.get("next_id").and_then(|value| value.as_integer());
    root.remove("selected");
    root.insert("spools".to_string(), toml::Value::Array(rows));
    if let Some(selected) = selected {
        if ids.contains(&(selected.max(0) as u64)) {
            root.insert("selected".to_string(), toml::Value::Integer(selected));
        }
    }
    let next_id = existing_next_id.unwrap_or(0).max(highest as i64 + 1).max(1);
    root.insert("next_id".to_string(), toml::Value::Integer(next_id));
    let text = toml::to_string_pretty(&toml::Value::Table(root))
        .context("Cannot build SliceBear filament.toml")?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temporary = path.with_extension("tmp");
    fs::write(&temporary, text)?;
    fs::rename(&temporary, &path)?;
    Ok(path.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = env::temp_dir().join(format!(
            "benchbear-printing-{}-{}-{unique}",
            name,
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn test_config(dir: &Path) -> AppConfig {
        AppConfig {
            wiki_root: dir.to_path_buf(),
            data_dir: dir.join("data"),
            db_path: dir.join("data/inventory.db"),
            docs_dir: dir.join("docs"),
            inventory_dir: dir.join("inventory"),
            projects_dir: dir.join("projects"),
            site_domain: "benchbear.localhost".to_string(),
            port_web: 8000,
            port_api: 8765,
            port_inventory: 8090,
            default_currency: "USD".to_string(),
            default_label_preset: "2x1".to_string(),
            slicebear_config_dir: Some(dir.to_path_buf()),
        }
    }

    fn test_spool(
        name: &str,
        full_g: f64,
        remaining_g: f64,
        slicebear_id: &str,
    ) -> UpsertFilamentSpool {
        UpsertFilamentSpool {
            id: None,
            name: name.to_string(),
            material: "pla".to_string(),
            color_name: "Black".to_string(),
            color_hex: "#1A1A1A".to_string(),
            brand: String::new(),
            diameter_mm: 1.75,
            full_g,
            remaining_g,
            price: 0.0,
            location: String::new(),
            link: String::new(),
            notes: String::new(),
            slicebear_id: slicebear_id.to_string(),
        }
    }

    #[test]
    fn a_configured_slicebear_dir_does_not_fall_back_to_the_user_dir() {
        let dir = temp_dir("isolated");
        let cfg = test_config(&dir);

        assert_eq!(filament_file(&cfg), dir.join("filament.toml"));
        assert!(
            find_existing_filament(&cfg).is_none(),
            "a custom folder must not read the real ~/.config/slicebear"
        );
        assert_eq!(profile_dir(&cfg), dir.join("configs"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_machine_tables_count_and_delta_bed_radius_is_read() {
        let dir = temp_dir("profiles");
        fs::write(dir.join("ui.toml"), "machine = \"bearpole\"\n").unwrap();
        fs::write(
            dir.join("delta.toml"),
            r##"[machine]
id = "delta"
name = "Delta Printer"
kinematics = "delta"
firmware = "klipper"

[bounds]
shape = "delta_cone"
bed_radius_mm = 130.0
max_z_mm = 336.999
"##,
        )
        .unwrap();

        let files = machine_files(&dir);
        assert_eq!(files.len(), 1, "ui.toml is not a machine profile");
        let machine = parse_machine_profile(&files[0]).unwrap();
        assert_eq!(machine.bed_x_mm, 260.0);
        assert_eq!(machine.bed_y_mm, 260.0);
        assert_eq!(machine.bed_z_mm, 336.999);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn push_removes_spools_that_were_kept_deleted() {
        let dir = temp_dir("push-delete");
        fs::write(
            dir.join("filament.toml"),
            r##"selected = 10
next_id = 11

[[spools]]
id = 10
name = "Deleted in BenchBear"
material = "pla"
color_name = "Black"
color = "#1A1A1A"
full_g = 1000.0
remaining_g = 250.0
link = ""
notes = ""
"##,
        )
        .unwrap();

        let db = Database::open_in_memory().unwrap();
        let cfg = test_config(&dir);
        assert_eq!(sync_from_slicebear(&db, &cfg).unwrap().spools, 1);
        let spool = db.list_filament_spools().unwrap().remove(0);
        db.delete_filament_spool(spool.id).unwrap();
        assert_eq!(sync_from_slicebear(&db, &cfg).unwrap().conflicts.len(), 1);
        resolve_slicebear_conflicts(
            &db,
            &cfg,
            &[SyncChoice {
                kind: "spool".to_string(),
                key: "10".to_string(),
                choice: "local".to_string(),
            }],
        )
        .unwrap();

        let path = push_to_slicebear(&db, &cfg).unwrap();
        let value: toml::Value = fs::read_to_string(&path).unwrap().parse().unwrap();
        let rows = value
            .get("spools")
            .and_then(|rows| rows.as_array())
            .unwrap();
        assert!(
            rows.is_empty(),
            "Push removes a spool that was kept deleted"
        );
        assert!(
            value.get("selected").is_none(),
            "selected cannot point at a removed spool"
        );

        let after = sync_from_slicebear(&db, &cfg).unwrap();
        assert!(after.conflicts.is_empty());
        assert!(db.list_filament_spools().unwrap().is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sync_clears_a_kept_delete_when_slicebear_drops_the_record() {
        let dir = temp_dir("delete-cleared");
        let spool_file = dir.join("filament.toml");
        fs::write(
            &spool_file,
            r##"next_id = 4

[[spools]]
id = 3
name = "PLA Black"
material = "pla"
color_name = "Black"
color = "#1A1A1A"
full_g = 1000.0
remaining_g = 640.0
link = ""
notes = ""
"##,
        )
        .unwrap();
        let profile = dir.join("testprinter.toml");
        fs::write(
            &profile,
            r#"[machine]
id = "testprinter"
name = "Test Printer"
kinematics = "cartesian"
firmware = "marlin"

[bounds]
shape = "box"
bed_x_mm = 220.0
bed_y_mm = 220.0
max_z_mm = 250.0
"#,
        )
        .unwrap();

        let db = Database::open_in_memory().unwrap();
        let cfg = test_config(&dir);
        assert_eq!(sync_from_slicebear(&db, &cfg).unwrap().spools, 1);
        let spool = db.list_filament_spools().unwrap().remove(0);
        let machine = db.list_print_machines().unwrap().remove(0);
        let machine_key = machine_sync_key(&machine.slicebear_id, &machine.config_path);
        db.delete_filament_spool(spool.id).unwrap();
        db.delete_print_machine(machine.id).unwrap();
        assert_eq!(sync_from_slicebear(&db, &cfg).unwrap().conflicts.len(), 2);
        resolve_slicebear_conflicts(
            &db,
            &cfg,
            &[
                SyncChoice {
                    kind: "spool".to_string(),
                    key: "3".to_string(),
                    choice: "local".to_string(),
                },
                SyncChoice {
                    kind: "machine".to_string(),
                    key: machine_key,
                    choice: "local".to_string(),
                },
            ],
        )
        .unwrap();
        let kept = load_baseline(&db).unwrap();
        assert!(kept.deleted_spools.contains("3"));
        assert!(!kept.deleted_machines.is_empty());

        // SliceBear drops both records.
        fs::write(&spool_file, "next_id = 1\n").unwrap();
        fs::remove_file(&profile).unwrap();
        let after = sync_from_slicebear(&db, &cfg).unwrap();
        assert_eq!(after.stay_deleted, 0, "nothing is kept deleted any more");
        let baseline = load_baseline(&db).unwrap();
        assert!(
            baseline.deleted_spools.is_empty(),
            "a kept delete for a missing spool is cleared"
        );
        assert!(!baseline.spools.contains_key("3"));
        assert!(
            baseline.deleted_machines.is_empty(),
            "a kept delete for a missing printer is cleared"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn push_keeps_spools_that_exist_only_in_slicebear() {
        let dir = temp_dir("merge");
        fs::write(
            dir.join("filament.toml"),
            r##"selected = 10
next_id = 11

[[spools]]
id = 10
name = "Added in SliceBear"
material = "petg"
color_name = "Gray"
color = "#8A8F98"
full_g = 1000.0
remaining_g = 250.0
link = ""
notes = "keep me"
"##,
        )
        .unwrap();

        let db = Database::open_in_memory().unwrap();
        db.upsert_filament_spool(&test_spool("PLA Black", 1000.0, 900.0, ""))
            .unwrap();

        let path = push_to_slicebear(&db, &test_config(&dir)).unwrap();
        let value: toml::Value = fs::read_to_string(&path).unwrap().parse().unwrap();
        let rows = value
            .get("spools")
            .and_then(|rows| rows.as_array())
            .unwrap();
        assert_eq!(rows.len(), 2, "the SliceBear-only spool is kept");

        let kept = rows
            .iter()
            .find(|row| row.get("id").and_then(|id| id.as_integer()) == Some(10))
            .expect("id 10 is kept");
        assert_eq!(table_str(kept, "name"), "Added in SliceBear");
        assert_eq!(table_f64(kept, "remaining_g"), 250.0);
        assert_eq!(table_str(kept, "notes"), "keep me");

        let added = rows
            .iter()
            .find(|row| row.get("id").and_then(|id| id.as_integer()) == Some(11))
            .expect("the BenchBear spool gets the next free id");
        assert_eq!(table_str(added, "name"), "PLA Black");
        assert_eq!(
            value.get("selected").and_then(|id| id.as_integer()),
            Some(10)
        );
        assert_eq!(
            value.get("next_id").and_then(|id| id.as_integer()),
            Some(12)
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sync_asks_before_overwriting_both_sided_edits() {
        let dir = temp_dir("sync-conflict");
        fs::write(
            dir.join("filament.toml"),
            r##"selected = 3
next_id = 4

[[spools]]
id = 3
name = "PLA Black"
material = "pla"
color_name = "Black"
color = "#1A1A1A"
full_g = 1000.0
remaining_g = 640.0
link = ""
notes = ""
"##,
        )
        .unwrap();
        let profile = dir.join("testprinter.toml");
        fs::write(
            &profile,
            r#"[machine]
id = "testprinter"
name = "Test Printer"
kinematics = "cartesian"
firmware = "marlin"
nozzle_diameter_mm = 0.4

[bounds]
shape = "box"
bed_x_mm = 220.0
bed_y_mm = 220.0
max_z_mm = 250.0
"#,
        )
        .unwrap();

        let db = Database::open_in_memory().unwrap();
        let cfg = test_config(&dir);
        let first = sync_from_slicebear(&db, &cfg).unwrap();
        assert_eq!((first.spools, first.machines), (1, 1));
        assert!(first.conflicts.is_empty());

        // BenchBear edits.
        let local_spool = db.list_filament_spools().unwrap().remove(0);
        let mut spool_edit = test_spool("PLA Black", 1000.0, 800.0, "3");
        spool_edit.id = Some(local_spool.id);
        db.upsert_filament_spool(&spool_edit).unwrap();
        let local_machine = db.list_print_machines().unwrap().remove(0);
        db.upsert_print_machine(&UpsertPrintMachine {
            id: Some(local_machine.id),
            name: local_machine.name.clone(),
            kinematics: local_machine.kinematics.clone(),
            firmware: local_machine.firmware.clone(),
            nozzle_mm: 0.6,
            filament_mm: local_machine.filament_mm,
            bed_x_mm: local_machine.bed_x_mm,
            bed_y_mm: local_machine.bed_y_mm,
            bed_z_mm: local_machine.bed_z_mm,
            config_path: local_machine.config_path.clone(),
            slicebear_id: local_machine.slicebear_id.clone(),
            notes: "keep this note".to_string(),
        })
        .unwrap();

        // SliceBear edits too.
        fs::write(
            dir.join("filament.toml"),
            r##"selected = 3
next_id = 4

[[spools]]
id = 3
name = "PLA Black"
material = "pla"
color_name = "Black"
color = "#1A1A1A"
full_g = 1000.0
remaining_g = 600.0
link = ""
notes = ""
"##,
        )
        .unwrap();
        fs::write(
            &profile,
            r#"[machine]
id = "testprinter"
name = "Test Printer"
kinematics = "cartesian"
firmware = "marlin"
nozzle_diameter_mm = 0.5

[bounds]
shape = "box"
bed_x_mm = 220.0
bed_y_mm = 220.0
max_z_mm = 250.0
"#,
        )
        .unwrap();

        let pending = sync_from_slicebear(&db, &cfg).unwrap();
        assert_eq!(pending.conflicts.len(), 2, "both records need a choice");
        assert!(pending
            .conflicts
            .iter()
            .any(|conflict| conflict.kind == "spool" && conflict.key == "3"));
        let machine_key = machine_sync_key(&local_machine.slicebear_id, &local_machine.config_path);
        assert!(pending
            .conflicts
            .iter()
            .any(|conflict| conflict.kind == "machine" && conflict.key == machine_key));
        assert_eq!(
            db.list_filament_spools().unwrap()[0].remaining_g,
            800.0,
            "Sync must not overwrite the local spool edit"
        );
        assert_eq!(
            db.list_print_machines().unwrap()[0].nozzle_mm,
            0.6,
            "Sync must not overwrite the local printer edit"
        );

        let resolved = resolve_slicebear_conflicts(
            &db,
            &cfg,
            &[
                SyncChoice {
                    kind: "spool".to_string(),
                    key: "3".to_string(),
                    choice: "local".to_string(),
                },
                SyncChoice {
                    kind: "machine".to_string(),
                    key: machine_key,
                    choice: "remote".to_string(),
                },
            ],
        )
        .unwrap();
        assert!(resolved.conflicts.is_empty());
        let spools = db.list_filament_spools().unwrap();
        assert_eq!(spools[0].remaining_g, 800.0, "local spool choice is kept");
        let machines = db.list_print_machines().unwrap();
        assert_eq!(
            machines[0].nozzle_mm, 0.5,
            "SliceBear printer choice is used"
        );
        assert_eq!(
            machines[0].notes, "keep this note",
            "BenchBear-only printer notes are kept"
        );

        let again = sync_from_slicebear(&db, &cfg).unwrap();
        assert!(
            again.conflicts.is_empty(),
            "a resolved choice is not asked again"
        );
        assert_eq!(db.list_filament_spools().unwrap()[0].remaining_g, 800.0);
        assert_eq!(db.list_print_machines().unwrap()[0].nozzle_mm, 0.5);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sync_asks_before_adding_back_a_local_delete() {
        let dir = temp_dir("sync-delete");
        fs::write(
            dir.join("filament.toml"),
            r##"selected = 3
next_id = 4

[[spools]]
id = 3
name = "PLA Black"
material = "pla"
color_name = "Black"
color = "#1A1A1A"
full_g = 1000.0
remaining_g = 640.0
link = ""
notes = ""
"##,
        )
        .unwrap();
        let profile = dir.join("testprinter.toml");
        fs::write(
            &profile,
            r#"[machine]
id = "testprinter"
name = "Test Printer"
kinematics = "cartesian"
firmware = "marlin"

[bounds]
shape = "box"
bed_x_mm = 220.0
bed_y_mm = 220.0
max_z_mm = 250.0
"#,
        )
        .unwrap();

        let db = Database::open_in_memory().unwrap();
        let cfg = test_config(&dir);
        let write_spool_file = |remaining_g: f64| {
            fs::write(
                dir.join("filament.toml"),
                format!(
                    "selected = 3\nnext_id = 4\n\n[[spools]]\nid = 3\nname = \"PLA Black\"\n\
material = \"pla\"\ncolor_name = \"Black\"\ncolor = \"#1A1A1A\"\n\
full_g = 1000.0\nremaining_g = {remaining_g}\nlink = \"\"\nnotes = \"\"\n"
                ),
            )
            .unwrap();
        };
        let write_machine_file = |nozzle: f64| {
            fs::write(
                &profile,
                format!(
                    "[machine]\nid = \"testprinter\"\nname = \"Test Printer\"\n\
kinematics = \"cartesian\"\nfirmware = \"marlin\"\nnozzle_diameter_mm = {nozzle}\n\n\
[bounds]\nshape = \"box\"\nbed_x_mm = 220.0\nbed_y_mm = 220.0\nmax_z_mm = 250.0\n"
                ),
            )
            .unwrap();
        };
        let first = sync_from_slicebear(&db, &cfg).unwrap();
        assert_eq!((first.spools, first.machines), (1, 1));

        // Delete both records in BenchBear. SliceBear still has them.
        let spool_id = db.list_filament_spools().unwrap()[0].id;
        let machine = db.list_print_machines().unwrap().remove(0);
        let machine_key = machine_sync_key(&machine.slicebear_id, &machine.config_path);
        db.delete_filament_spool(spool_id).unwrap();
        db.delete_print_machine(machine.id).unwrap();

        let pending = sync_from_slicebear(&db, &cfg).unwrap();
        assert_eq!(pending.conflicts.len(), 2, "each local delete needs a choice");
        assert!(pending
            .conflicts
            .iter()
            .any(|conflict| conflict.kind == "spool"
                && conflict.key == "3"
                && conflict.local.is_null()));
        assert!(pending
            .conflicts
            .iter()
            .any(|conflict| conflict.kind == "machine"
                && conflict.key == machine_key
                && conflict.local.is_null()));
        assert!(db.list_filament_spools().unwrap().is_empty());
        assert!(db.list_print_machines().unwrap().is_empty());
        assert_eq!(
            pending.stay_deleted, 0,
            "a delete with no choice yet is not counted as kept"
        );
        assert_eq!(pending.kept_spools + pending.kept_machines, 0);

        let resolved = resolve_slicebear_conflicts(
            &db,
            &cfg,
            &[
                SyncChoice {
                    kind: "spool".to_string(),
                    key: "3".to_string(),
                    choice: "local".to_string(),
                },
                SyncChoice {
                    kind: "machine".to_string(),
                    key: machine_key.clone(),
                    choice: "remote".to_string(),
                },
            ],
        )
        .unwrap();
        assert!(resolved.conflicts.is_empty());
        assert!(
            db.list_filament_spools().unwrap().is_empty(),
            "the spool deleted in BenchBear stays deleted"
        );
        assert_eq!(
            db.list_print_machines().unwrap().len(),
            1,
            "SliceBear adds the deleted printer back"
        );
        assert_eq!(resolved.stay_deleted, 1, "the kept delete is reported");
        assert_eq!(resolved.kept_spools + resolved.kept_machines, 0);

        let again = sync_from_slicebear(&db, &cfg).unwrap();
        assert!(
            again.conflicts.is_empty(),
            "a kept delete is not asked again"
        );
        assert!(db.list_filament_spools().unwrap().is_empty());
        assert_eq!(db.list_print_machines().unwrap().len(), 1);
        assert_eq!(
            again.stay_deleted, 1,
            "the kept delete is reported as a delete, not as a pending change"
        );
        assert_eq!(
            again.kept_spools + again.kept_machines,
            0,
            "a repeat sync has no local changes to keep"
        );

        // A change in SliceBear asks again, so the kept delete can be undone.
        write_spool_file(500.0);
        let changed = sync_from_slicebear(&db, &cfg).unwrap();
        assert_eq!(changed.conflicts.len(), 1, "a changed record asks again");
        assert_eq!(changed.conflicts[0].kind, "spool");
        assert_eq!(changed.conflicts[0].key, "3");
        assert!(changed.conflicts[0].local.is_null());
        assert_eq!(changed.stay_deleted, 0);
        assert!(
            db.list_filament_spools().unwrap().is_empty(),
            "nothing is written before the choice"
        );

        let restored = resolve_slicebear_conflicts(
            &db,
            &cfg,
            &[SyncChoice {
                kind: "spool".to_string(),
                key: "3".to_string(),
                choice: "remote".to_string(),
            }],
        )
        .unwrap();
        assert!(restored.conflicts.is_empty());
        let spools = db.list_filament_spools().unwrap();
        assert_eq!(spools.len(), 1, "Use SliceBear adds the deleted spool back");
        assert_eq!(spools[0].remaining_g, 500.0);
        let quiet = sync_from_slicebear(&db, &cfg).unwrap();
        assert!(quiet.conflicts.is_empty(), "the undo is remembered");
        assert_eq!(quiet.stay_deleted, 0);

        // Keep the delete again after another SliceBear change.
        db.delete_filament_spool(spools[0].id).unwrap();
        write_spool_file(450.0);
        let changed_again = sync_from_slicebear(&db, &cfg).unwrap();
        assert_eq!(changed_again.conflicts.len(), 1);
        let kept_again = resolve_slicebear_conflicts(
            &db,
            &cfg,
            &[SyncChoice {
                kind: "spool".to_string(),
                key: "3".to_string(),
                choice: "local".to_string(),
            }],
        )
        .unwrap();
        assert_eq!(kept_again.stay_deleted, 1);
        assert!(db.list_filament_spools().unwrap().is_empty());
        let silent = sync_from_slicebear(&db, &cfg).unwrap();
        assert!(
            silent.conflicts.is_empty(),
            "the new SliceBear values are stored with the kept delete"
        );

        // A printer delete follows the same rule.
        let printer = db.list_print_machines().unwrap().remove(0);
        db.delete_print_machine(printer.id).unwrap();
        let machine_delete = sync_from_slicebear(&db, &cfg).unwrap();
        assert_eq!(machine_delete.conflicts.len(), 1);
        resolve_slicebear_conflicts(
            &db,
            &cfg,
            &[SyncChoice {
                kind: "machine".to_string(),
                key: machine_key.clone(),
                choice: "local".to_string(),
            }],
        )
        .unwrap();
        write_machine_file(0.5);
        let machine_changed = sync_from_slicebear(&db, &cfg).unwrap();
        assert_eq!(
            machine_changed.conflicts.len(),
            1,
            "a changed printer profile asks again"
        );
        assert_eq!(machine_changed.conflicts[0].kind, "machine");
        assert!(machine_changed.conflicts[0].local.is_null());
        let machine_restored = resolve_slicebear_conflicts(
            &db,
            &cfg,
            &[SyncChoice {
                kind: "machine".to_string(),
                key: machine_key,
                choice: "remote".to_string(),
            }],
        )
        .unwrap();
        assert!(machine_restored.conflicts.is_empty());
        assert_eq!(db.list_print_machines().unwrap()[0].nozzle_mm, 0.5);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn push_keeps_unknown_toml_fields() {
        let dir = temp_dir("unknown-fields");
        fs::write(
            dir.join("filament.toml"),
            r##"selected = 20
next_id = 21
future_root = "keep"

[[spools]]
id = 10
name = "Known PLA"
material = "pla"
color_name = "Black"
color = "#1A1A1A"
full_g = 1000.0
remaining_g = 100.0
link = ""
notes = ""
drying = "2026-12-01"

[[spools]]
id = 20
name = "SliceBear Only"
material = "petg"
color_name = "Gray"
color = "#8A8F98"
full_g = 1000.0
remaining_g = 250.0
link = ""
notes = ""
drying = "never"
"##,
        )
        .unwrap();

        let db = Database::open_in_memory().unwrap();
        db.upsert_filament_spool(&test_spool("Known PLA", 1000.0, 700.0, "10"))
            .unwrap();

        let path = push_to_slicebear(&db, &test_config(&dir)).unwrap();
        let value: toml::Value = fs::read_to_string(&path).unwrap().parse().unwrap();
        assert_eq!(table_str(&value, "future_root"), "keep");

        let rows = value
            .get("spools")
            .and_then(|rows| rows.as_array())
            .unwrap();
        assert_eq!(rows.len(), 2);

        let known = rows
            .iter()
            .find(|row| row.get("id").and_then(|id| id.as_integer()) == Some(10))
            .expect("known spool is kept");
        assert_eq!(table_f64(known, "remaining_g"), 700.0);
        assert_eq!(table_str(known, "drying"), "2026-12-01");

        let only = rows
            .iter()
            .find(|row| row.get("id").and_then(|id| id.as_integer()) == Some(20))
            .expect("SliceBear-only spool is kept");
        assert_eq!(table_f64(only, "remaining_g"), 250.0);
        assert_eq!(table_str(only, "drying"), "never");

        assert_eq!(
            value.get("selected").and_then(|id| id.as_integer()),
            Some(20)
        );
        assert_eq!(
            value.get("next_id").and_then(|id| id.as_integer()),
            Some(21)
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn push_does_not_replace_a_damaged_spool_file() {
        let dir = temp_dir("damaged");
        let path = filament_file(&test_config(&dir));
        let broken = "[[spools]\nname = \"Broken\"\n";
        fs::write(&path, broken).unwrap();

        let db = Database::open_in_memory().unwrap();
        db.upsert_filament_spool(&test_spool("PLA Black", 1000.0, 900.0, ""))
            .unwrap();
        assert!(push_to_slicebear(&db, &test_config(&dir)).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), broken);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn slicebear_file_round_trip_keeps_unique_ids_and_selected_spool() {
        let dir = temp_dir("roundtrip");
        fs::write(
            dir.join("filament.toml"),
            r##"selected = 3
next_id = 4

[[spools]]
id = 3
name = "PLA Black"
material = "pla"
color_name = "Black"
color = "#1A1A1A"
full_g = 1000.0
remaining_g = 640.0
link = ""
notes = ""
"##,
        )
        .unwrap();
        // A profile in the base folder keeps the test off the real SliceBear folders.
        fs::write(
            dir.join("testprinter.toml"),
            r#"[machine]
id = "testprinter"
name = "Test Printer"
kinematics = "cartesian"
firmware = "marlin"

[bounds]
shape = "box"
bed_x_mm = 220.0
bed_y_mm = 220.0
max_z_mm = 250.0
"#,
        )
        .unwrap();

        let db = Database::open_in_memory().unwrap();
        let black = db
            .upsert_filament_spool(&test_spool("PLA Black", 1000.0, 640.0, "3"))
            .unwrap();
        db.upsert_filament_spool(&test_spool("TPU Clear", 500.0, 500.0, ""))
            .unwrap();
        assert_eq!(black.slicebear_id, "3");

        let cfg = test_config(&dir);
        let path = push_to_slicebear(&db, &cfg).unwrap();
        assert!(path.ends_with("filament.toml"));

        let value: toml::Value = fs::read_to_string(&path).unwrap().parse().unwrap();
        let rows = value
            .get("spools")
            .and_then(|rows| rows.as_array())
            .unwrap();
        let ids: Vec<i64> = rows
            .iter()
            .map(|row| row.get("id").and_then(|id| id.as_integer()).unwrap())
            .collect();
        assert_eq!(ids.len(), 2);
        assert_eq!(
            ids.iter()
                .copied()
                .collect::<std::collections::HashSet<_>>()
                .len(),
            2,
            "every written spool needs a unique id"
        );
        assert!(ids.contains(&3));
        assert_eq!(
            value.get("selected").and_then(|id| id.as_integer()),
            Some(3)
        );
        assert_eq!(value.get("next_id").and_then(|id| id.as_integer()), Some(5));

        let fresh = Database::open_in_memory().unwrap();
        let report = sync_from_slicebear(&fresh, &cfg).unwrap();
        assert_eq!((report.spools, report.machines), (2, 1));
        assert!(report.conflicts.is_empty());
        let synced = fresh.list_filament_spools().unwrap();
        assert_eq!(synced.len(), 2);
        let black_back = synced
            .iter()
            .find(|spool| spool.name == "PLA Black")
            .expect("PLA Black round-trips");
        assert_eq!(black_back.remaining_g, 640.0);
        assert_eq!(black_back.slicebear_id, "3");

        let _ = fs::remove_dir_all(&dir);
    }
}
