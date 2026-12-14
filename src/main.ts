import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import iconUrl from "./assets/kodiak-icon.svg";
import bearBuiltLogoUrl from "./assets/bear-built-logo.png";
import morninglionLogoUrl from "./assets/morninglion-industries-logo.png";
import { CHARTER_TENETS, renderCharterChip } from "./charter";

type GrantLevel = "READ" | "CREATE" | "BUILD" | "AUTONOMOUS";
type ActionClass = "read" | "create" | "overwrite" | "mkdir" | "execute" | "request";
interface LumoAuthStatus {
  tamer_found: boolean;
  tamer_path: string | null;
  authenticated: boolean;
  status_text: string;
  browser_available: string | null;
  cdp_reachable: boolean;
}

type ThemePreference = "system" | "light" | "dark";
const THEME_STORAGE_KEY = "kodiak-color-scheme";

function getSystemColorScheme(): "light" | "dark" {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function getThemePreference(): ThemePreference {
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY);
    if (val === "light" || val === "dark") return val;
  } catch {
    // ignore storage access errors
  }
  return "system";
}

function applyThemePreference(pref: ThemePreference): void {
  const meta = document.querySelector('meta[name="color-scheme"]') as HTMLMetaElement | null;
  if (pref === "system") {
    try {
      localStorage.removeItem(THEME_STORAGE_KEY);
    } catch {
      // ignore
    }
    if (meta) meta.content = "light dark";
  } else {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, pref);
    } catch {
      // ignore
    }
    if (meta) meta.content = pref;
  }
}

type ActiveTab = "workbench" | "dashboard" | "wiki" | "settings" | "about";
type StageName = "interpret" | "execute" | "verify" | "done";
type StageStatus = "idle" | "active" | "completed" | "failed";

interface TickerLine {
  level: string;
  message: string;
  timestamp: string;
}

interface LiveDraft {
  step_id: number;
  title: string;
  action_class: string;
  target_path: string;
  model: string;
  text: string;
  error: string | null;
}

type PipelineEvent =
  | { kind: "stage_changed"; task_id: string; stage: string; status: string; detail: string | null; timestamp: string }
  | { kind: "ticker_log"; task_id: string; stage: string; level: string; message: string; timestamp: string }
  | { kind: "draft_stream_chunk"; task_id: string; step_id: number; title: string; action_class: string; target_path: string; model: string; chunk: string; accumulated: string }
  | { kind: "draft_stream_done"; task_id: string; step_id: number; target_path: string; success: boolean; error: string | null }
  | { kind: "round_changed"; task_id: string; round_number: number; trigger: string; detail: string | null; timestamp: string };

interface QueueItem {
  queue_id: string;
  task_id: string | null;
  prompt: string;
  project_root: string;
  wait_for_previous_approval: boolean;
  status: "queued" | "interpreting" | "waiting_for_dependency" | "local_working" | "verifying" | "waiting_approval" | "completed" | "failed" | "cancelled";
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  pending_cards_count: number;
  approved_cards_count: number;
  denied_cards_count: number;
  error: string | null;
  mission?: QueueMissionLink | null;
}

interface QueueMissionLink {
  mission_id: string;
  step: number;
  total: number;
  title: string;
  summary: string;
  goal?: string;
}

interface MissionStep {
  step: number;
  title: string;
  source: string | null;
  queue_id: string | null;
  status: string;
  note: string | null;
}

interface MissionRecord {
  mission_id: string;
  goal: string;
  summary: string;
  project_root: string;
  doc_paths: string[];
  max_steps: number;
  status: "active" | "completed" | "stopped" | "cancelled";
  steps: MissionStep[];
  note: string | null;
  created_at: string;
  updated_at: string;
  planning: boolean;
}

/// One file with pending approval cards. Rust decides the safe card ids, so
/// the button count and the approval command always agree.
interface FileApprovalGroup {
  task_id: string;
  target_path: string;
  pending_count: number;
  safe_card_ids: string[];
}

/// Result of approving the safe pending write cards of one file.
interface FileApprovalResult {
  approved_count: number;
  failed_count: number;
  skipped_count: number;
}

/// Result of approving the safe pending write cards of a whole task.
interface TaskApprovalResult {
  approved_count: number;
  failed_count: number;
  skipped_count: number;
}

/// Five-line recap from the local model.
interface CatchUpResult {
  model: string;
  lines: string[];
}

/// One open planning-document item offered as the next step.
interface NextStepSuggestion {
  title: string;
  prompt: string;
  source: string;
  line: number;
}

interface MissionStartResult {
  mission_id: string;
  summary: string;
  note: string | null;
  doc_paths: string[];
  items: QueueItem[];
}

interface QueueEvent {
  kind: "queue_updated" | "item_status_changed";
  items?: QueueItem[];
  queue_id?: string;
  task_id?: string | null;
  status?: string;
  error?: string | null;
}

interface AltProviderConfig {
  name: string;
  base_url: string;
  api_key: string;
  model: string;
  max_context_chars?: number;
  tier?: string;
  timeout_secs?: number;
}

interface ProviderPresetModel {
  id: string;
  label: string;
  tier?: "low" | "medium" | "high";
}

const PRESET_MODELS: Record<string, ProviderPresetModel[]> = {
  gemini: [
    { id: "gemini-flash-lite-latest", label: "gemini-flash-lite-latest (Ultra-Fast / Reliable)", tier: "low" },
    { id: "gemini-flash-latest", label: "gemini-flash-latest (Latest Flash)", tier: "low" },
    { id: "gemini-3.8-flash", label: "gemini-3.8-flash (Reasoning / Extended Thinking)", tier: "medium" },
    { id: "gemini-2.5-pro", label: "gemini-2.5-pro (Flagship Reasoning / 2M ctx)", tier: "high" },
    { id: "gemini-1.5-pro", label: "gemini-1.5-pro (Production Reasoning / 2M ctx)", tier: "high" },
    { id: "gemini-2.0-flash", label: "gemini-2.0-flash (Next-Gen Fast)", tier: "medium" },
    { id: "gemini-1.5-flash", label: "gemini-1.5-flash (Standard Fast)", tier: "low" },
  ],
  lumo: [
    { id: "lumo", label: "lumo (Standard / Medium)", tier: "medium" },
    { id: "lumo-lite", label: "lumo-lite (Fast / Low)", tier: "low" },
    { id: "lumo-max", label: "lumo-max (Premium / High)", tier: "high" },
  ],
  groq: [
    { id: "llama-3.3-70b-versatile", label: "llama-3.3-70b-versatile (Recommended)", tier: "high" },
    { id: "llama-3.1-8b-instant", label: "llama-3.1-8b-instant (Fast)", tier: "low" },
    { id: "mixtral-8x7b-32768", label: "mixtral-8x7b-32768", tier: "medium" },
  ],
  openrouter: [
    { id: "anthropic/claude-3.5-sonnet", label: "anthropic/claude-3.5-sonnet (Recommended)", tier: "high" },
    { id: "openai/gpt-4o", label: "openai/gpt-4o", tier: "high" },
    { id: "google/gemini-2.0-flash-001", label: "google/gemini-2.0-flash-001", tier: "low" },
    { id: "meta-llama/llama-3.3-70b-instruct", label: "meta-llama/llama-3.3-70b-instruct", tier: "medium" },
  ],
  ollama: [
    { id: "qwen2.5-coder:7b", label: "qwen2.5-coder:7b (Recommended Coder)", tier: "medium" },
    { id: "llama3.2:3b", label: "llama3.2:3b (Fast / Lightweight)", tier: "low" },
    { id: "qwen2.5-coder:14b", label: "qwen2.5-coder:14b (Heavy Offline Coder)", tier: "high" },
    { id: "deepseek-r1:7b", label: "deepseek-r1:7b (Local Reasoning)", tier: "medium" },
  ],
};

function getPresetForProvider(p: AltProviderConfig): string {
  if (/generativelanguage/i.test(p.base_url) || /gemini/i.test(p.name)) return "gemini";
  if (/:3003/i.test(p.base_url) || /lumo/i.test(p.name)) return "lumo";
  if (/groq/i.test(p.base_url) || /groq/i.test(p.name)) return "groq";
  if (/openrouter/i.test(p.base_url) || /openrouter/i.test(p.name)) return "openrouter";
  if (/:11434/i.test(p.base_url) || /ollama/i.test(p.name)) return "ollama";
  return "";
}

interface CascadeConfig {
  enabled: boolean;
  consent: boolean;
  order: string[];
}

interface WhitelistEntry {
  path: string;
  level: GrantLevel;
}

interface AppConfig {
  lumo_url: string;
  lumo_api_key: string;
  cloud_model: string;
  tier?: string;
  ollama_url: string;
  fast_model: string;
  coder_model: string;
  heavy_model: string;
  command_timeout_secs: number;
  local_idle_timeout_secs?: number;
  local_total_timeout_secs?: number;
  memory_step_budget_chars?: number;
  memory_auto_sanitize?: boolean;
  destructive_diff_threshold?: number;
  dry_run: boolean;
  wiki_dir: string;
  wiki_enabled?: boolean;
  wiki_configured?: boolean;
  projects_dir?: string;
  active_project: string | null;
  whitelist: WhitelistEntry[];
  alt_provider?: AltProviderConfig[];
  cascade?: CascadeConfig;
  run_log_level?: string;
  run_log_max_mb?: number;
  run_log_keep_runs?: number;
  exclusion_list?: string[];
  custom_css?: string;
  ui_collapsed?: Record<string, boolean>;
  auto_repair_enabled?: boolean;
  max_auto_repair_rounds?: number;
  discovery_pass_enabled?: boolean;
  pause_on_request?: boolean;
  pause_after_plan?: boolean;
  check_for_updates?: boolean;
  skipped_update_version?: string | null;
  stop_lumo_on_exit?: boolean;
}

interface ReleaseAssetInfo {
  name: string;
  download_url: string;
  size: number;
  sha256?: string | null;
  is_companion_wiki: boolean;
}

interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  tag_name: string;
  update_available: boolean;
  release_name: string;
  release_url: string;
  published_at: string;
  notes_summary: string;
  detected_platform: string;
  platform_kind: string;
  wiki_component_installed: boolean;
  recommended_assets: ReleaseAssetInfo[];
  all_assets: ReleaseAssetInfo[];
  checked_at: string;
}

interface DownloadedUpdateAsset {
  name: string;
  saved_path: string;
  bytes: number;
  computed_sha256: string;
  expected_sha256?: string | null;
  sha256_verified: boolean;
}

interface UpdateDownloadResult {
  version: string;
  download_dir: string;
  files: DownloadedUpdateAsset[];
  install_command?: string | null;
  can_launch_installer: boolean;
  primary_installer_path?: string | null;
}

interface RescanResult {
  projects_dir: string;
  total_projects: number;
  added_count: number;
  added_projects: string[];
}

type CreateTargetKind = "project" | "folder";

interface ProjectCreationContext {
  projects_dir: string;
  active_project: string | null;
  existing_folders: string[];
}

interface CreateProjectOrFolderRequest {
  kind: CreateTargetKind;
  parent_dir: string;
  name: string;
  grant_level: GrantLevel;
  set_active: boolean;
  init_git: boolean;
  create_readme: boolean;
  description: string | null;
}

interface CreateProjectOrFolderResult {
  created_path: string;
  folder_name: string;
  kind: CreateTargetKind;
  added_to_whitelist: boolean;
  set_as_active: boolean;
  git_initialized: boolean;
  readme_created: boolean;
  warnings: string[];
  config: AppConfig;
}

interface TaskRunLogResponse {
  task_id: string;
  content: string;
  exists: boolean;
  pruned: boolean;
  meta?: any;
}

interface HealthStatus {
  bridge_reachable: boolean;
  bridge_models: string[];
  bridge_error: string | null;
  ollama_reachable: boolean;
  ollama_models: string[];
  ollama_error: string | null;
  active_project: string | null;
  active_project_grant: string | null;
  granted_dirs_count: number;
  wiki_reachable: boolean;
  wiki_url: string | null;
}

interface GpuInfo {
  name: string;
  vram_total_mb: number;
  vram_free_mb: number;
  is_dedicated: boolean;
}

interface RecommendedModels {
  fast_model: string;
  coder_model: string;
  heavy_model: string;
  concurrency_mode: string;
  unload_after_run: boolean;
  rationale: string;
}

interface HardwareProfile {
  system_ram_total_mb: number;
  system_ram_available_mb: number;
  gpu: GpuInfo | null;
  hardware_tier: "Tier1Entry" | "Tier2Mid" | "Tier3Performance" | "Tier4Workstation";
  tier_label: string;
  tier_description: string;
  recommended_models: RecommendedModels;
}

interface WikiStatusDetails {
  reachable: boolean;
  url: string | null;
  api_reachable: boolean;
  inventory_reachable?: boolean;
  inventory_url?: string | null;
  inventory_parts_count?: number | null;
  inventory_locations_count?: number | null;
  inventory_suppliers_count?: number | null;
  inventory_boms_count?: number | null;
  wiki_dir: string;
  projects_dir: string;
  doc_count: number;
  catalog_count: number;
  categories: string[];
}

interface WikiProjectItem {
  name: string;
  title: string;
  file: string;
  url: string;
  category: string;
  summary: string;
  tags: string[];
}

interface WikiSetupInfo {
  wiki_enabled: boolean;
  wiki_configured: boolean;
  projects_dir: string;
  wiki_dir: string;
  detected_projects: string[];
  hosts_configured: boolean;
  port80_configured: boolean;
  service_active: boolean;
  service_enabled: boolean;
}

interface WikiSetupPayload {
  enable_wiki: boolean;
  projects_dir: string;
  add_to_whitelist: boolean;
  enable_service: boolean;
  start_now: boolean;
}

interface PlanStep {
  id: number;
  title: string;
  action_class: ActionClass;
  route_tool: string;
  target_path: string;
  instruction: string;
  search_pattern?: string | null;
  start_line?: number | null;
  end_line?: number | null;
  memories_used?: string[];
  request_kind?: string | null;
  justification?: string | null;
  consequences_of_decline?: string | null;
  intent?: string | null;
  question?: string | null;
  answer_format?: string | null;
  suggested_default?: string | null;
}

interface TaskPlan {
  goal: string;
  estimated_risk: string;
  files_involved: string[];
  memories_used?: string[];
  steps: PlanStep[];
  phase?: string | null;
  needs_planning_followup?: boolean;
}

interface MemoryEntry {
  id: string;
  title: string;
  tags: string[];
  scope: string;
  cloud_share: boolean;
  updated: string;
  body: string;
  warning?: string | null;
}

interface StepExecutionLog {
  step_id: number;
  title: string;
  tier: string;
  model: string;
  route_tool: string;
  action_class: ActionClass;
  target_path: string;
  summary: string;
  status: string;
  warning_chip?: string | null;
  memory_delivery_chip?: string | null;
}

interface ActionCard {
  card_id: string;
  step_id: number;
  title: string;
  action_class: ActionClass;
  target_path: string;
  directory: string;
  grant_level: string;
  diff_or_command: string;
  proposed_content?: string | null;
  shell_command?: string | null;
  status: string;
  decision_reason: string;
  execution_output?: string | null;
  warning_chip?: string | null;
  request_kind?: string | null;
  justification?: string | null;
  consequences_of_decline?: string | null;
  user_provided_info?: string | null;
  removal_ratio?: number | null;
  inconsistency_note?: string | null;
  memory_delivery_chip?: string | null;
  question?: string | null;
  answer_format?: string | null;
  suggested_default?: string | null;
}

interface BatchCardTarget {
  task_id: string;
  card_id: string;
}

interface UndoReport {
  restored: string[];
  removed: string[];
  skipped: string[];
  conflicts: string[];
  overwritten: string[];
}

interface PaletteItem {
  kind: "project" | "task" | "memory" | "journal" | "setting" | "action";
  label: string;
  detail: string;
  /// Extra text to search, such as a prompt, a memory body, or raw journal text.
  search?: string;
  run: () => void | Promise<void>;
}

interface TestHookResult {
  project_dir: string;
  command: string;
  success: boolean;
  exit_code: number | null;
  raw_output: string;
  digested_summary: string | null;
}

interface BatchApprovalResult {
  approved_count: number;
  rejected_count: number;
  affected_projects: string[];
  test_hook_results: TestHookResult[];
}

interface UnifiedInboxItem {
  task_id: string;
  task_title: string;
  project_dir: string;
  card: ActionCard;
  line_ranges: [number, number][];
  has_conflict: boolean;
  conflicting_tasks: string[];
  conflict_description: string | null;
}

interface UnifiedInboxResponse {
  items: UnifiedInboxItem[];
  total_pending: number;
  conflict_count: number;
}

interface ProjectDashboardCard {
  path: string;
  name: string;
  grant_level: string;
  is_active: boolean;
  is_git_repo: boolean;
  git_branch: string | null;
  git_dirty_count: number;
  total_tasks_count: number;
  pending_approval_count: number;
  last_task_id: string | null;
  last_task_prompt: string | null;
  last_task_verdict: string | null;
  last_task_timestamp: string | null;
  wiki_doc_exists: boolean;
}

interface TelemetrySummary {
  total_tasks: number;
  total_local_actions: number;
  total_cloud_calls: number;
  zero_cloud_token_ratio_pct: number;
  estimated_tokens_saved: number;
  total_verified_tasks: number;
}

interface MultiProjectDashboardResponse {
  projects: ProjectDashboardCard[];
  telemetry: TelemetrySummary;
}

interface VerificationResult {
  verdict: string;
  rationale: string;
  response?: string | null;
}

interface ChoiceCard {
  card_id: string;
  stage: string;
  status: string;
  chosen_option?: string | null;
  chosen_at?: string | null;
  chosen_provider?: string | null;
}

interface TaskRoundSnapshot {
  round_number: number;
  timestamp: string;
  trigger: string;
  user_note?: string | null;
  plan: TaskPlan | null;
  step_logs: StepExecutionLog[];
  action_cards: ActionCard[];
  verification: VerificationResult | null;
  failed_stage: string | null;
  stage_error: string | null;
}

interface TaskRecord {
  task_id: string;
  timestamp: string;
  title?: string;
  starred?: boolean;
  prompt: string;
  project_dir: string;
  cloud_model: string;
  cruise_control: boolean;
  dry_run: boolean;
  posture_summary: string;
  auto_executed_count: number;
  queued_count: number;
  denied_count: number;
  plan: TaskPlan | null;
  step_logs: StepExecutionLog[];
  action_cards: ActionCard[];
  verification: VerificationResult | null;
  failed_stage: string | null;
  stage_error: string | null;
  journal_path: string;
  task_scoped_grants?: Array<{ path: string; level: string }>;
  task_provided_info?: string[];
  stage_error_kind?: string | null;
  choice_cards?: ChoiceCard[];
  deferred?: boolean;
  deferred_stage?: string | null;
  defer_reason?: string | null;
  local_grade_plan?: boolean;
  local_grade_verify?: boolean;
  provider_interpret?: string | null;
  provider_verify?: string | null;
  current_round?: number;
  rounds?: TaskRoundSnapshot[];
  paused_at_step_id?: number | null;
  pause_reason?: string | null;
  auto_repair_attempts?: number;
  discovery_completed?: boolean;
  followup_notes?: string[];
  awaiting_plan_approval?: boolean;
}

interface JournalEntry {
  timestamp: string;
  task_id: string;
  step_id: number;
  action_class: ActionClass;
  target_path: string;
  command_or_summary: string;
  directory: string;
  grant_level: string;
  cruise_control: boolean;
  dry_run: boolean;
  decision: string;
  reason: string;
}

interface AltProviderFormDraft {
  preset: string;
  name: string;
  base_url: string;
  api_key: string;
  tier: string;
  model: string;
  max_context_chars?: number;
}

// Application UI state
interface AppState {
  tab: ActiveTab;
  config: AppConfig | null;
  health: HealthStatus | null;
  cruiseControl: boolean;
  promptText: string;
  runningPipeline: boolean;
  startingBridge: boolean;
  stoppingBridge: boolean;
  lumoAuthStatus: LumoAuthStatus | null;
  lumoAuthBusy: boolean;
  lumoAuthBannerDismissed: boolean;
  startingWiki: boolean;
  stoppingWiki: boolean;
  syncingWiki: boolean;
  rebuildingWikiAssets: boolean;
  buildingWikiAi: boolean;
  wikiDetails: WikiStatusDetails | null;
  wikiProjects: WikiProjectItem[];
  wikiAiModalOpen: boolean;
  wikiAiSelectedProject: string;
  wikiAiSelectedModel: string;
  wikiAiOverwrite: boolean;
  wikiAiStatusMessage: string | null;
  wikiAiOutput: string | null;
  wikiWizardOpen: boolean;
  wikiWizardStep: 1 | 2 | 3 | 4;
  wikiWizardInfo: WikiSetupInfo | null;
  wikiWizardProjectsDir: string;
  wikiWizardAddToWhitelist: boolean;
  wikiWizardEnableService: boolean;
  wikiWizardStartNow: boolean;
  wikiWizardScanning: boolean;
  wikiWizardSaving: boolean;
  wikiWizardDetected: string[];
  currentTask: TaskRecord | null;
  readOnlyHistorical: boolean;
  history: TaskRecord[];
  journal: JournalEntry[];
  uiBannerError: string | null;
  uiBannerInfo: string | null;
  undoConflicts: { taskId: string; files: string[]; targetPath?: string } | null;
  undoTaskIds: Set<string>;
  paletteOpen: boolean;
  paletteQuery: string;
  paletteIndex: number;
  statusDetailsOpen: boolean;
  setupChecklistHidden: boolean;
  shortcutsHelpOpen: boolean;
  diffViews: Record<string, "diff" | "before" | "after">;
  diffBefore: Record<string, string | null>;
  diffChanges: Record<string, string | null>;
  diffFiles: Record<string, { taskId: string; target: string; finalContent: string }>;
  stages: Record<StageName, StageStatus>;
  ticker: TickerLine[];
  tickerLocked: boolean;
  liveDraft: LiveDraft | null;
  sidebarCollapsed: boolean;
  sidebarProjectsCollapsed: boolean;
  sidebarMemoriesCollapsed: boolean;
  sidebarTasksCollapsed: boolean;
  settingsProjectsCollapsed: boolean;
  journalCollapsed: boolean;
  projectSearchQuery: string;
  rescanningProjects: boolean;
  editingAltProviderIdx: number | null;
  altProviderFormDraft: AltProviderFormDraft | null;
  fetchingLiveModels: boolean;
  fetchModelsStatus: string | null;
  fetchedModelsForPreset: Record<string, string[]>;
  pendingDeleteId: string | null;
  memories: MemoryEntry[];
  activeMemoryModal: MemoryEntry | null;
  isEditingMemory: boolean;
  pendingDeleteMemoryId: string | null;
  recipesOpen: boolean;
  recipeDraft: { id: string; name: string; prompt: string } | null;
  mentionQuery: string | null;
  cloudToast: { show: boolean; count: number } | null;
  sessionAltConsent: boolean;
  appSessionStartTime: number;
  activeRunLog: TaskRunLogResponse | null;
  hardwareProfile: HardwareProfile | null;
  queueItems: QueueItem[];
  queueDrawerOpen: boolean;
  queueWaitForApproval: boolean;
  missionMode: boolean;
  missionMaxSteps: number;
  missionId: string | null;
  missions: MissionRecord[];
  nextStep: NextStepSuggestion | null;
  nextStepProject: string | null;
  nextStepLoading: boolean;
  catchUp: { taskId: string | null; lines: string[]; model: string } | null;
  catchUpBusy: boolean;
  queueDrawerTab: "queue" | "inbox";
  unifiedInbox: UnifiedInboxResponse | null;
  selectedInboxCardIds: string[];
  inboxRunTestHook: boolean;
  lastBatchApprovalResult: BatchApprovalResult | null;
  batchApproving: boolean;
  inboxRejectOpen: boolean;
  inboxFilter: "all" | "conflicts" | "safe";
  dashboardData: MultiProjectDashboardResponse | null;
  followupText: string;
  expandedRounds: Record<number, boolean>;
  lastBatchApprovedTaskIds: string[];
  /// Short result of the last per-task action, shown under the task toolbar.
  taskActionNote: { taskId: string; text: string; tone: "info" | "error" } | null;
  compareOpen: boolean;
  compareWithTaskId: string | null;
  /// Journal entries per changed file, loaded on demand.
  fileHistory: Record<string, JournalEntry[] | "loading">;
  /// Per-file approval groups for the open task, from Rust.
  fileApprovalGroups: FileApprovalGroup[];
  /// Task id that the groups above were loaded for.
  fileApprovalGroupsTaskId: string | null;
  /// Project-wide approval panel.
  projectApprovalsOpen: boolean;
  projectApprovalsBusy: boolean;
  projectApprovalsNote: { text: string; tone: "info" | "error" } | null;
  /// Card that waits for a short reject reason in the project panel.
  projectApprovalsReject: { cardKey: string; taskId: string; cardId: string } | null;
  /// Per-file approval groups for every task in the active project.
  projectApprovalGroups: FileApprovalGroup[];
  tickerCollapsed: boolean;
  planReviseText: string;
  uncheckedPlanSteps: Record<number, boolean>;
  updateCheck: UpdateCheckResult | null;
  updateChecking: boolean;
  updateDownloading: boolean;
  updateDownloadResult: UpdateDownloadResult | null;
  updateError: string | null;
  updateBannerDismissed: boolean;
  updateIncludeWiki: boolean;
}

const COLLAPSED_STORAGE_KEY = "kodiak:ui_collapsed";

interface CollapsedState {
  sidebarCollapsed?: boolean;
  sidebarProjectsCollapsed?: boolean;
  sidebarMemoriesCollapsed?: boolean;
  sidebarTasksCollapsed?: boolean;
  settingsProjectsCollapsed?: boolean;
  journalCollapsed?: boolean;
}

function loadCollapsedState(): CollapsedState {
  try {
    const raw = localStorage.getItem(COLLAPSED_STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (err) {
    console.debug("Failed to load collapsed state from localStorage:", err);
  }
  return {};
}

function saveCollapsedState(updates: Partial<CollapsedState>): void {
  try {
    const current = loadCollapsedState();
    const next = { ...current, ...updates };
    localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(next));
  } catch (err) {
    console.debug("Failed to save collapsed state to localStorage:", err);
  }

  if (state?.config) {
    if (!state.config.ui_collapsed) {
      state.config.ui_collapsed = {};
    }
    Object.assign(state.config.ui_collapsed, updates);
    invoke<AppConfig>("update_config", { newConfig: state.config }).catch(() => {});
  }
}

const savedCollapsed = loadCollapsedState();

const state: AppState = {
  tab: "workbench",
  config: null,
  hardwareProfile: null,
  dashboardData: null,
  queueItems: [],
  queueDrawerOpen: false,
  queueWaitForApproval: true,
  missionMode: false,
  missionMaxSteps: 8,
  missionId: null,
  missions: [],
  nextStep: null,
  nextStepProject: null,
  nextStepLoading: false,
  catchUp: null,
  catchUpBusy: false,
  queueDrawerTab: "queue",
  unifiedInbox: null,
  selectedInboxCardIds: [],
  inboxRunTestHook: true,
  lastBatchApprovalResult: null,
  batchApproving: false,
  inboxRejectOpen: false,
  inboxFilter: "all",
  health: null,
  cruiseControl: false,
  promptText: "",
  runningPipeline: false,
  startingBridge: false,
  stoppingBridge: false,
  lumoAuthStatus: null,
  lumoAuthBusy: false,
  lumoAuthBannerDismissed: false,
  startingWiki: false,
  stoppingWiki: false,
  syncingWiki: false,
  rebuildingWikiAssets: false,
  buildingWikiAi: false,
  wikiDetails: null,
  wikiProjects: [],
  wikiAiModalOpen: false,
  wikiAiSelectedProject: "",
  wikiAiSelectedModel: "qwen2.5-coder:7b",
  wikiAiOverwrite: true,
  wikiAiStatusMessage: null,
  wikiAiOutput: null,
  wikiWizardOpen: false,
  wikiWizardStep: 1,
  wikiWizardInfo: null,
  wikiWizardProjectsDir: "~/Projects",
  wikiWizardAddToWhitelist: true,
  wikiWizardEnableService: true,
  wikiWizardStartNow: true,
  wikiWizardScanning: false,
  wikiWizardSaving: false,
  wikiWizardDetected: [],
  currentTask: null,
  readOnlyHistorical: false,
  history: [],
  journal: [],
  uiBannerError: null,
  uiBannerInfo: null,
  undoConflicts: null,
  undoTaskIds: new Set<string>(),
  paletteOpen: false,
  paletteQuery: "",
  paletteIndex: 0,
  statusDetailsOpen: false,
  setupChecklistHidden: false,
  shortcutsHelpOpen: false,
  diffViews: {},
  diffBefore: {},
  diffChanges: {},
  diffFiles: {},
  stages: { interpret: "idle", execute: "idle", verify: "idle", done: "idle" },
  ticker: [],
  tickerLocked: false,
  liveDraft: null,
  sidebarCollapsed: savedCollapsed.sidebarCollapsed ?? false,
  sidebarProjectsCollapsed: savedCollapsed.sidebarProjectsCollapsed ?? false,
  sidebarMemoriesCollapsed: savedCollapsed.sidebarMemoriesCollapsed ?? false,
  sidebarTasksCollapsed: savedCollapsed.sidebarTasksCollapsed ?? false,
  settingsProjectsCollapsed: savedCollapsed.settingsProjectsCollapsed ?? true,
  journalCollapsed: savedCollapsed.journalCollapsed ?? true,
  projectSearchQuery: "",
  rescanningProjects: false,
  editingAltProviderIdx: null,
  altProviderFormDraft: null,
  fetchingLiveModels: false,
  fetchModelsStatus: null,
  fetchedModelsForPreset: {},
  pendingDeleteId: null,
  memories: [],
  activeMemoryModal: null,
  isEditingMemory: false,
  pendingDeleteMemoryId: null,
  recipesOpen: false,
  recipeDraft: null,
  mentionQuery: null,
  cloudToast: null,
  sessionAltConsent: false,
  appSessionStartTime: Date.now(),
  activeRunLog: null,
  followupText: "",
  expandedRounds: {},
  lastBatchApprovedTaskIds: [],
  taskActionNote: null,
  compareOpen: false,
  compareWithTaskId: null,
  fileHistory: {},
  fileApprovalGroups: [],
  fileApprovalGroupsTaskId: null,
  projectApprovalsOpen: false,
  projectApprovalsBusy: false,
  projectApprovalsNote: null,
  projectApprovalsReject: null,
  projectApprovalGroups: [],
  tickerCollapsed: false,
  planReviseText: "",
  uncheckedPlanSteps: {},
  updateCheck: null,
  updateChecking: false,
  updateDownloading: false,
  updateDownloadResult: null,
  updateError: null,
  updateBannerDismissed: false,
  updateIncludeWiki: true,
};

let tickerHover = false;
let startupUpdateCheckDone = false;
let startupLumoAuthCheckDone = false;

function formatAssetSizeMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function getSelectedUpdateAssets(u: UpdateCheckResult, includeWiki: boolean): ReleaseAssetInfo[] {
  if (u.platform_kind === "arch") {
    const picked: ReleaseAssetInfo[] = [];
    const core = u.all_assets.find(
      (a) => a.name.startsWith("kodiak-") && !a.name.includes("benchbear") && a.name.endsWith(".pkg.tar.zst")
    );
    if (core) picked.push(core);
    if (includeWiki) {
      const wiki = u.all_assets.find(
        (a) => a.name.startsWith("kodiak-benchbear-") && a.name.endsWith(".pkg.tar.zst")
      );
      if (wiki) picked.push(wiki);
    }
    return picked;
  }
  if (u.platform_kind === "debian") {
    const splitCore = u.all_assets.find(
      (a) => a.name.startsWith("kodiak_") && !a.name.includes("benchbear") && a.name.endsWith(".deb")
    );
    if (splitCore) {
      const picked: ReleaseAssetInfo[] = [splitCore];
      if (includeWiki) {
        const wiki = u.all_assets.find(
          (a) => a.name.startsWith("kodiak-benchbear_") && a.name.endsWith(".deb")
        );
        if (wiki) picked.push(wiki);
      }
      return picked;
    }
  }
  return u.recommended_assets;
}

async function runUpdateCheck(silent = false): Promise<void> {
  if (state.updateChecking) return;
  state.updateChecking = true;
  if (!silent) {
    state.updateError = null;
    renderApp();
  }
  try {
    const res = await invoke<UpdateCheckResult>("check_for_updates");
    state.updateCheck = res;
    state.updateIncludeWiki = res.wiki_component_installed;
    state.updateBannerDismissed = false;
    state.updateError = null;
  } catch (err) {
    if (!silent) {
      state.updateError = String(err);
    } else {
      console.debug("Opt-in startup update check skipped/failed:", err);
    }
  } finally {
    state.updateChecking = false;
    renderApp();
  }
}

const STAGE_ORDER: StageName[] = ["interpret", "execute", "verify", "done"];
const STAGE_LABEL: Record<StageName, string> = {
  interpret: "Interpret",
  execute: "Execute",
  verify: "Verify",
  done: "Done",
};

/** Derives stage statuses from a persisted task (used for historical / post-run views). */
function stagesFromTask(task: TaskRecord | null): Record<StageName, StageStatus> {
  const s: Record<StageName, StageStatus> = { interpret: "idle", execute: "idle", verify: "idle", done: "idle" };
  if (!task) return s;
  if (task.plan) s.interpret = "completed";
  if (task.step_logs.length > 0) s.execute = "completed";
  if (task.verification) {
    s.verify = "completed";
    s.done = "completed";
  }
  if (task.failed_stage && task.failed_stage in s) {
    s[task.failed_stage as StageName] = "failed";
  }
  return s;
}

function renderStageProgress(): string {
  const stages = state.readOnlyHistorical
    ? stagesFromTask(state.currentTask)
    : state.runningPipeline || STAGE_ORDER.some((s) => state.stages[s] !== "idle")
    ? state.stages
    : stagesFromTask(state.currentTask);
  return STAGE_ORDER.map(
    (st) => `
      <div class="stage-seg is-${stages[st]}">
        <div class="stage-seg__bar"></div>
        <span>${STAGE_LABEL[st]}</span>
      </div>`
  ).join("");
}

function tickerLineHtml(l: TickerLine): string {
  return `<div class="ticker-line is-${escapeHtml(l.level)}"><span class="ticker-line__time">${escapeHtml(
    l.timestamp.slice(11, 19)
  )}</span><span>${escapeHtml(l.message)}</span></div>`;
}

function liveDraftBody(d: LiveDraft): string {
  if (d.action_class === "create") {
    const pseudo = d.text
      .split("\n")
      .map((l) => `+${l}`)
      .join("\n");
    return renderDiffLines(pseudo);
  }
  return escapeHtml(d.text);
}

function liveDraftHtml(): string {
  const d = state.liveDraft;
  if (!d) return "";
  return `
    <article class="action-card" id="live-draft-card">
      <div class="row-between">
        <div class="row-inline">
          <span class="badge badge--warn">${d.error ? "STREAM FAILED" : "STREAMING"}</span>
          <strong>${escapeHtml(d.title)}</strong>
          <span class="badge badge--neutral">${escapeHtml(d.action_class)}</span>
          <span class="mono">${escapeHtml(d.target_path)}</span>
        </div>
        <span class="badge badge--neutral">${escapeHtml(d.model)}</span>
      </div>
      ${d.error ? `<p class="muted" style="margin:0;">${escapeHtml(d.error)} — nothing was written to disk. Use the stage retry button.</p>` : ""}
      <div class="diff-view" id="live-draft-body">${liveDraftBody(d)}</div>
    </article>`;
}

/** Targeted DOM updates for live events (avoids full re-render so the prompt/scroll state survive). */
function updateLiveDom(): void {
  const bar = document.getElementById("stage-progress");
  if (bar) bar.innerHTML = renderStageProgress();
  const tk = document.getElementById("ticker-body");
  if (tk) {
    tk.innerHTML = state.ticker.map(tickerLineHtml).join("");
    if (!state.tickerLocked && !tickerHover) tk.scrollTop = tk.scrollHeight;
  }
  const draftHost = document.getElementById("live-draft-host");
  if (draftHost) {
    const body = document.getElementById("live-draft-body");
    if (body && state.liveDraft && !state.liveDraft.error) {
      body.innerHTML = liveDraftBody(state.liveDraft);
      body.scrollTop = body.scrollHeight;
    } else {
      draftHost.innerHTML = liveDraftHtml();
    }
  }
}

function handlePipelineEvent(ev: PipelineEvent): void {
  switch (ev.kind) {
    case "stage_changed": {
      const st = ev.stage as StageName;
      if (!(st in state.stages)) return;
      if (ev.status === "active") {
        // Re-enter at this stage: it and everything after resets (supports stage-only retries)
        const idx = STAGE_ORDER.indexOf(st);
        STAGE_ORDER.forEach((s, i) => {
          if (i > idx) state.stages[s] = "idle";
        });
        state.stages[st] = "active";
      } else {
        state.stages[st] = ev.status as StageStatus;
        if (ev.status === "completed" && (ev.stage === "interpret" || ev.stage === "verify")) {
          checkCloudStatusToast();
        }
        // A finished task may have closed the item the hint points at. Read the
        // planning files again so the strip does not offer work that is done.
        const finished =
          (st === "done" && (ev.status === "completed" || ev.status === "failed")) ||
          (st === "verify" && ev.status === "failed");
        if (finished) void refreshNextStepSuggestion(true);
      }
      if (ev.task_id && !state.readOnlyHistorical) {
        refreshAllState().then(() => {
          const found = state.history.find((h) => h.task_id === ev.task_id);
          if (found) {
            state.currentTask = found;
            renderApp();
          }
        });
      }
      break;
    }
    case "ticker_log":
      state.ticker.push({ level: ev.level, message: ev.message, timestamp: ev.timestamp });
      if (state.ticker.length > 500) state.ticker.shift();
      break;
    case "draft_stream_chunk":
      state.liveDraft = {
        step_id: ev.step_id,
        title: ev.title,
        action_class: ev.action_class,
        target_path: ev.target_path,
        model: ev.model,
        text: ev.accumulated,
        error: null,
      };
      if (!document.getElementById("live-draft-body")) {
        // Card not in DOM yet: render once, then patch incrementally
        updateLiveDom();
        return;
      }
      break;
    case "draft_stream_done":
      if (!ev.success && state.liveDraft) {
        state.liveDraft.error = ev.error ?? "Local model stream failed";
      } else if (!ev.success) {
        state.liveDraft = {
          step_id: ev.step_id, title: "Draft", action_class: "create",
          target_path: ev.target_path, model: "", text: "", error: ev.error ?? "Local model stream failed",
        };
      }
      break;
    case "round_changed":
      state.ticker.push({
        level: "info",
        message: `[Round ${ev.round_number}] ${ev.trigger}${ev.detail ? `: ${ev.detail}` : ""}`,
        timestamp: ev.timestamp,
      });
      if (state.ticker.length > 500) state.ticker.shift();
      if (ev.task_id && !state.readOnlyHistorical) {
        refreshAllState().then(() => {
          const found = state.history.find((h) => h.task_id === ev.task_id);
          if (found) {
            state.currentTask = found;
            renderApp();
          }
        });
      }
      break;
  }
  updateLiveDom();
}

function resetLiveRun(keepTicker: boolean): void {
  state.liveDraft = null;
  state.tickerCollapsed = false;
  if (!keepTicker) state.ticker = [];
}

function escapeHtml(raw: string | null | undefined): string {
  const div = document.createElement("div");
  div.textContent = raw ?? "";
  return div.innerHTML;
}

/// Plain text from small, trusted HTML built in this file.
function htmlToText(html: string): string {
  const div = document.createElement("div");
  div.innerHTML = html;
  return div.textContent ?? "";
}

interface DiffRowData {
  kind: "hdr" | "add" | "del" | "ctx";
  oldCell: string;
  newCell: string;
  sign: string;
  text: string;
  codeHtml: string;
}

/// Words, whitespace, and single punctuation marks. Words keep their place.
function wordTokens(line: string): string[] {
  return line.match(/[A-Za-z0-9_]+|\s+|[^A-Za-z0-9_\s]/g) ?? [];
}

/// Tokens that are not part of the longest common sub-sequence changed.
function wordMarks(
  oldTokens: string[],
  newTokens: string[]
): { oldMark: boolean[]; newMark: boolean[] } {
  const oldMark = oldTokens.map(() => false);
  const newMark = newTokens.map(() => false);
  const markAll = () => {
    oldTokens.forEach((tok, i) => (oldMark[i] = tok.trim().length > 0));
    newTokens.forEach((tok, i) => (newMark[i] = tok.trim().length > 0));
    return { oldMark, newMark };
  };
  const n = oldTokens.length;
  const m = newTokens.length;
  // Very long lines fall back to a whole-line mark to keep the view responsive.
  if (n === 0 || m === 0 || n * m > 40000) return markAll();

  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0)
  );
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        oldTokens[i] === newTokens[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldTokens[i] === newTokens[j]) {
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      oldMark[i] = oldTokens[i].trim().length > 0;
      i++;
    } else {
      newMark[j] = newTokens[j].trim().length > 0;
      j++;
    }
  }
  for (; i < n; i++) oldMark[i] = oldTokens[i].trim().length > 0;
  for (; j < m; j++) newMark[j] = newTokens[j].trim().length > 0;
  return { oldMark, newMark };
}

function renderWordTokens(tokens: string[], marks: boolean[]): string {
  return tokens
    .map((tok, i) => {
      const safe = escapeHtml(tok);
      return marks[i] ? `<mark class="diff-word">${safe}</mark>` : safe;
    })
    .join("");
}

/// Unified diff rows with old and new line numbers.
/// Paired removed and added lines also mark the words that changed.
/// Text that is not a diff (a command) gets one number per line.
function renderDiffLines(diffOrCmd: string): string {
  const lines = diffOrCmd.replace(/\r\n/g, "\n").split("\n");
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  const rows: DiffRowData[] = lines.map((line) => {
    let kind: "hdr" | "add" | "del" | "ctx" = "ctx";
    let oldCell = "";
    let newCell = "";
    let sign = " ";
    if (line.startsWith("@@")) {
      const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (match) {
        oldNo = Number(match[1]);
        newNo = Number(match[2]);
        inHunk = true;
      }
      kind = "hdr";
      sign = "";
    } else if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("\\")) {
      kind = "hdr";
      sign = "";
    } else if (line.startsWith("+")) {
      kind = "add";
      newCell = String(newNo++);
      sign = "+";
    } else if (line.startsWith("-")) {
      kind = "del";
      oldCell = String(oldNo++);
      sign = "-";
    } else if (inHunk) {
      oldCell = String(oldNo++);
      newCell = String(newNo++);
    } else {
      newCell = String(newNo++);
    }
    return { kind, oldCell, newCell, sign, text: line, codeHtml: escapeHtml(line) };
  });

  // Pair each run of removed lines with the added lines that follow it.
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].kind !== "del") continue;
    let delEnd = i;
    while (delEnd < rows.length && rows[delEnd].kind === "del") delEnd++;
    if (delEnd >= rows.length || rows[delEnd].kind !== "add") {
      i = delEnd - 1;
      continue;
    }
    let addEnd = delEnd;
    while (addEnd < rows.length && rows[addEnd].kind === "add") addEnd++;
    const pairs = Math.min(delEnd - i, addEnd - delEnd);
    for (let k = 0; k < pairs; k++) {
      const delRow = rows[i + k];
      const addRow = rows[delEnd + k];
      const oldTokens = wordTokens(delRow.text.slice(1));
      const newTokens = wordTokens(addRow.text.slice(1));
      const marks = wordMarks(oldTokens, newTokens);
      delRow.codeHtml = `${escapeHtml(delRow.text.slice(0, 1))}${renderWordTokens(
        oldTokens,
        marks.oldMark
      )}`;
      addRow.codeHtml = `${escapeHtml(addRow.text.slice(0, 1))}${renderWordTokens(
        newTokens,
        marks.newMark
      )}`;
    }
    i = addEnd - 1;
  }

  return rows
    .map(
      (row) =>
        `<div class="diff-row diff-row--${row.kind}"><span class="diff-gutter">${row.oldCell}</span><span class="diff-gutter">${row.newCell}</span><span class="diff-sign">${row.sign}</span><span class="diff-code">${row.codeHtml}</span></div>`
    )
    .join("");
}

/// Plain file content with one line number per line.
function renderNumberedText(text: string): string {
  if (text.length === 0) return `<p class="muted">This file is empty.</p>`;
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map(
      (line, index) =>
        `<div class="diff-row diff-row--ctx"><span class="diff-gutter"></span><span class="diff-gutter">${
          index + 1
        }</span><span class="diff-sign"> </span><span class="diff-code">${escapeHtml(
          line
        )}</span></div>`
    )
    .join("");
}

function verdictBadgeClass(verdict: string | undefined): string {
  const norm = (verdict ?? "").toLowerCase();
  if (norm === "pass") return "badge badge--ok";
  if (norm === "concerns") return "badge badge--warn";
  if (norm === "fail") return "badge badge--bad";
  return "badge badge--neutral";
}

function riskBadgeClass(risk: string | undefined): string {
  const norm = (risk ?? "").toLowerCase();
  if (norm === "low") return "badge badge--ok";
  if (norm === "medium") return "badge badge--warn";
  if (norm === "high") return "badge badge--bad";
  return "badge badge--neutral";
}

function cardBorderClass(status: string, actionClass?: string): string {
  if (actionClass === "request" && status === "pending_approval") {
    return "action-card action-card--request action-card--pending";
  }
  switch (status) {
    case "pending_approval":
      return "action-card action-card--pending";
    case "approved":
    case "provided":
    case "auto_executed_grant":
      return "action-card action-card--approved";
    case "reverted":
      return "action-card action-card--skipped";
    case "rejected":
    case "denied":
    case "declined":
    case "auto_declined":
      return "action-card action-card--denied";
    case "skipped":
      return "action-card action-card--skipped";
    default:
      return "action-card";
  }
}

function cardStatusBadge(card: ActionCard): string {
  switch (card.status) {
    case "pending_approval":
      if (card.action_class === "request") {
        return `<span class="badge badge--warn">Pending Request (${escapeHtml(card.request_kind?.toUpperCase() ?? "REQUEST")})</span>`;
      }
      return `<span class="badge badge--warn">Pending Approval (${escapeHtml(card.grant_level)})</span>`;
    case "auto_executed_grant":
      return `<span class="badge badge--ok">Executed Under Grant (${escapeHtml(card.grant_level)})</span>`;
    case "approved":
      return `<span class="badge badge--ok">${card.action_class === "request" ? "Granted (Task-Scoped)" : "Approved & Executed"}</span>`;
    case "provided":
      return `<span class="badge badge--ok">Information Provided</span>`;
    case "declined":
      return `<span class="badge badge--bad">Declined</span>`;
    case "auto_declined":
      return `<span class="badge badge--bad">Auto-Declined (Deny List)</span>`;
    case "skipped":
      return `<span class="badge badge--warn">Skipped</span>`;
    case "reverted":
      return `<span class="badge badge--warn">Reverted (Undo)</span>`;
    case "rejected":
      return `<span class="badge badge--bad">Rejected</span>`;
    case "denied":
      return `<span class="badge badge--bad">Blocked by Enforcer / Deny List</span>`;
    case "dry_run":
      return `<span class="badge badge--warn">Dry-Run Suppressed (Zero Writes)</span>`;
    default:
      return `<span class="badge badge--neutral">${escapeHtml(card.status)}</span>`;
  }
}

function applyCustomCss(css?: string) {
  let styleEl = document.getElementById("kodiak-custom-css") as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "kodiak-custom-css";
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = css || "";
}

async function handleExcludeProject(projPath: string) {
  if (!state.config) return;
  const currentList = state.config.exclusion_list ? [...state.config.exclusion_list] : [];
  if (!currentList.includes(projPath)) {
    currentList.push(projPath);
  }
  state.config.exclusion_list = currentList;
  try {
    state.config = await invoke<AppConfig>("set_exclusion_list", { list: currentList });
    state.uiBannerInfo = `Excluded "${projPath.split("/").filter(Boolean).pop() ?? projPath}" from sidebar. Restore anytime in Settings.`;
    await refreshAllState();
  } catch (err) {
    state.uiBannerError = `Failed to exclude project: ${String(err)}`;
    renderApp();
  }
}

function showProjectContextMenu(x: number, y: number, projPath: string) {
  const existing = document.getElementById("kodiak-context-menu");
  if (existing) existing.remove();

  const menu = document.createElement("div");
  menu.id = "kodiak-context-menu";
  menu.style.position = "fixed";
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  menu.style.zIndex = "999999";
  menu.style.background = "#181b22";
  menu.style.border = "1px solid rgba(255, 255, 255, 0.15)";
  menu.style.borderRadius = "6px";
  menu.style.boxShadow = "0 8px 24px rgba(0, 0, 0, 0.6)";
  menu.style.padding = "4px";
  menu.style.minWidth = "170px";

  menu.innerHTML = `
    <button type="button" id="ctx-new-subfolder-btn" style="width:100%; text-align:left; background:transparent; border:none; color:var(--md-default-fg-color); padding:7px 10px; border-radius:4px; font-size:0.8rem; cursor:pointer; display:flex; align-items:center; gap:8px; font-weight:500;">
      New Subfolder Here...
    </button>
    <button type="button" id="ctx-exclude-btn" style="width:100%; text-align:left; background:transparent; border:none; color:#f3f4f6; padding:7px 10px; border-radius:4px; font-size:0.8rem; cursor:pointer; display:flex; align-items:center; gap:8px; font-weight:500;">
      Exclude from Listing
    </button>
  `;

  document.body.appendChild(menu);

  const rect = menu.getBoundingClientRect();
  if (rect.right > window.innerWidth) {
    menu.style.left = `${window.innerWidth - rect.width - 8}px`;
  }
  if (rect.bottom > window.innerHeight) {
    menu.style.top = `${window.innerHeight - rect.height - 8}px`;
  }

  const newSubBtn = menu.querySelector("#ctx-new-subfolder-btn") as HTMLElement | null;
  if (newSubBtn) {
    newSubBtn.addEventListener("mouseenter", () => {
      newSubBtn.style.background = "var(--wiki-accent-soft)";
      newSubBtn.style.color = "var(--wiki-accent)";
    });
    newSubBtn.addEventListener("mouseleave", () => {
      newSubBtn.style.background = "transparent";
      newSubBtn.style.color = "var(--md-default-fg-color)";
    });
    newSubBtn.addEventListener("click", () => {
      menu.remove();
      openCreateProjectModal("folder", projPath);
    });
  }

  const btn = menu.querySelector("#ctx-exclude-btn") as HTMLElement;
  if (btn) {
    btn.addEventListener("mouseenter", () => {
      btn.style.background = "rgba(239, 68, 68, 0.15)";
      btn.style.color = "#fca5a5";
    });
    btn.addEventListener("mouseleave", () => {
      btn.style.background = "transparent";
      btn.style.color = "#f3f4f6";
    });
    btn.addEventListener("click", async () => {
      menu.remove();
      await handleExcludeProject(projPath);
    });
  }

  const dismiss = (ev?: MouseEvent) => {
    if (ev && menu.contains(ev.target as Node)) return;
    menu.remove();
    document.removeEventListener("click", dismiss);
    document.removeEventListener("contextmenu", dismiss);
  };

  setTimeout(() => {
    document.addEventListener("click", dismiss);
    document.addEventListener("contextmenu", dismiss);
  }, 10);
}

let initialAutoRescanDone = false;

async function handleRescanProjects(isManual = false): Promise<void> {
  if (state.rescanningProjects) return;
  state.rescanningProjects = true;
  if (isManual) renderApp();
  try {
    const res = await invoke<RescanResult>("rescan_projects_dir");
    if (res.added_count > 0) {
      state.uiBannerInfo = `Discovered and added ${res.added_count} new project(s) to whitelist: ${res.added_projects.join(", ")}`;
      state.uiBannerError = null;
      await refreshAllState();
    } else if (isManual) {
      state.uiBannerInfo = `Rescan complete: All ${res.total_projects} projects are up to date.`;
      state.uiBannerError = null;
      await refreshAllState();
    }
  } catch (err) {
    if (isManual) {
      state.uiBannerError = `Rescan error: ${String(err)}`;
    }
    console.debug("Rescan projects error:", err);
  } finally {
    state.rescanningProjects = false;
    renderApp();
  }
}

const formAriaFlagged = new WeakSet<HTMLElement>();
const formAriaAnnounced = new WeakSet<HTMLElement>();
let formAnnounceTimer: number | undefined;
let formAnnouncedField: HTMLElement | null = null;

function ensureFormAnnouncer(): HTMLElement {
  let announcer = document.getElementById("kodiak-form-announcer");
  if (!announcer) {
    announcer = document.createElement("div");
    announcer.id = "kodiak-form-announcer";
    announcer.setAttribute("aria-live", "polite");
    announcer.classList.add("visually-hidden");
    document.body.append(announcer);
  }
  return announcer;
}

function linkFieldError(el: HTMLElement, shown: boolean): void {
  const errorId = el.dataset.error;
  if (!errorId) return;
  const ids = (el.getAttribute("aria-describedby") || "")
    .split(/\s+/)
    .filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length > 0) el.setAttribute("aria-describedby", ids.join(" "));
  else el.removeAttribute("aria-describedby");
}

function syncFieldAria(el: Element | null, announce = false): void {
  if (!el || !el.matches?.("input, select, textarea")) return;
  const field = el as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  const supportsUserInvalid = typeof CSS !== "undefined" && CSS.supports("selector(:user-invalid)");
  const invalid =
    field.classList.contains("user-invalid-fallback") ||
    (supportsUserInvalid && field.matches(":user-invalid"));

  const announcer = ensureFormAnnouncer();
  if (invalid) {
    if (announce && !formAriaAnnounced.has(field)) {
      const errorId = field.dataset.error;
      const errorEl = errorId ? document.getElementById(errorId) : null;
      if (errorEl) {
        const labelText = field.labels?.[0]?.textContent?.replace(/\*/g, "").trim() || "";
        const prefix = labelText ? `${labelText}: ` : "";
        window.clearTimeout(formAnnounceTimer);
        announcer.textContent = "";
        formAnnouncedField = field;
        formAnnounceTimer = window.setTimeout(() => {
          announcer.textContent = `${prefix}${errorEl.textContent?.trim() || ""}`;
        }, 500);
      }
      formAriaAnnounced.add(field);
    }
    field.setAttribute("aria-invalid", "true");
    linkFieldError(field, true);
    formAriaFlagged.add(field);
  } else if (formAriaFlagged.has(field) || field.getAttribute("aria-invalid") !== "true") {
    field.setAttribute("aria-invalid", "false");
    linkFieldError(field, false);
    formAriaFlagged.delete(field);
    formAriaAnnounced.delete(field);
    if (formAnnouncedField === field) {
      window.clearTimeout(formAnnounceTimer);
      announcer.textContent = "";
    }
  }
}

function validateFolderNameInput(input: HTMLInputElement, errorEl: HTMLElement | null): void {
  const raw = input.value;
  const trimmed = raw.trim().replace(/\/+$/, "");
  let customMsg = "";
  let displayMsg = "Error: Enter a folder or project name.";

  if (raw.length > 0 && raw.trim().length === 0) {
    customMsg = "Error: Folder or project name cannot be whitespace only.";
    displayMsg = customMsg;
  } else if (trimmed.length > 0) {
    if (trimmed.startsWith("/")) {
      customMsg = "Error: Enter a folder name or relative subpath without a leading '/'.";
    } else if (trimmed.includes("\\")) {
      customMsg = "Error: Use '/' instead of '\\' for nested folder paths.";
    } else {
      const segs = trimmed.split("/");
      for (const seg of segs) {
        if (!seg) {
          customMsg = "Error: Remove empty '//' segments from the folder path.";
          break;
        }
        if (seg === "." || seg === "..") {
          customMsg = "Error: '.' and '..' path segments are not allowed.";
          break;
        }
        if (seg.startsWith(".")) {
          customMsg = "Error: Folder names starting with '.' are blocked by security policy.";
          break;
        }
        if (/[<>:"|?*\x00-\x1f]/.test(seg)) {
          customMsg = "Error: Remove invalid filename characters (< > : \" | ? *).";
          break;
        }
      }
    }
    if (customMsg) displayMsg = customMsg;
  }

  input.setCustomValidity(customMsg);
  if (errorEl) {
    errorEl.textContent = displayMsg;
  }
}

function validateCustomParentInput(
  input: HTMLInputElement,
  isCustomSelected: boolean,
  errorEl: HTMLElement | null
): void {
  if (!isCustomSelected) {
    input.required = false;
    input.setCustomValidity("");
    return;
  }
  input.required = true;
  const val = input.value.trim();
  let customMsg = "";
  let displayMsg = "Error: Enter an absolute parent directory path or ~/....";

  if (val.length > 0) {
    const isAbs = val.startsWith("/") || val === "~" || val.startsWith("~/") || /^[A-Za-z]:[/\\]/.test(val);
    if (!isAbs) {
      customMsg = "Error: Parent directory must be an absolute path or start with '~/'.";
    } else if (val.split(/[/\\]+/).includes("..")) {
      customMsg = "Error: Parent directory cannot contain '..' traversal segments.";
    }
    if (customMsg) displayMsg = customMsg;
  }

  input.setCustomValidity(customMsg);
  if (errorEl) {
    errorEl.textContent = displayMsg;
  }
}

function joinPreviewPath(parentDir: string, childSubpath: string): string {
  const cleanParent = parentDir.trim().replace(/\/+$/, "") || "/";
  const cleanChild = childSubpath.trim().replace(/^\/+|\/+$/g, "");
  if (!cleanChild) return cleanParent === "/" ? "/..." : `${cleanParent}/...`;
  return cleanParent === "/" ? `/${cleanChild}` : `${cleanParent}/${cleanChild}`;
}

function ensureCreateProjectDialog(): HTMLDialogElement {
  const existing = document.getElementById("create-project-dialog") as HTMLDialogElement | null;
  if (existing) return existing;

  ensureFormAnnouncer();

  const dialog = document.createElement("dialog");
  dialog.id = "create-project-dialog";
  dialog.className = "kodiak-dialog";
  dialog.setAttribute("closedby", "any");
  dialog.setAttribute("aria-labelledby", "create-project-dialog-title");
  dialog.innerHTML = `
    <form id="create-project-form" class="kodiak-dialog__form" aria-labelledby="create-project-dialog-title" novalidate>
      <div class="kodiak-dialog__header">
        <div>
          <h2 id="create-project-dialog-title" class="kodiak-dialog__title">New Folder / Project</h2>
          <p class="kodiak-dialog__subtitle">Create a directory on disk and optionally register it as a whitelisted Kodiak project.</p>
        </div>
        <button type="button" id="create-proj-close-btn" class="btn btn--sm" aria-label="Close dialog">Close</button>
      </div>

      <fieldset class="create-type-fieldset">
        <legend class="form-label">What to Create</legend>
        <div class="create-type-options">
          <div class="create-type-option">
            <input type="radio" id="create-kind-project" name="create_kind" value="project" checked />
            <label for="create-kind-project">New Project (create folder and add to whitelist)</label>
          </div>
          <div class="create-type-option">
            <input type="radio" id="create-kind-folder" name="create_kind" value="folder" />
            <label for="create-kind-folder">Folder Only (create directory on disk)</label>
          </div>
        </div>
      </fieldset>

      <div class="form-field">
        <label class="form-label" for="create-proj-parent-select">Parent Directory <span aria-hidden="true">*</span></label>
        <span id="create-proj-parent-hint" class="form-hint">Choose where the new folder or project will be created.</span>
        <select id="create-proj-parent-select" name="parent_preset" class="form-select" aria-describedby="create-proj-parent-hint" aria-invalid="false"></select>
      </div>

      <div id="create-proj-custom-parent-wrap" class="form-field" hidden>
        <label class="form-label" for="create-proj-custom-parent">Custom Parent Directory Path <span aria-hidden="true">*</span></label>
        <span id="create-proj-custom-parent-hint" class="form-hint">Enter an absolute path or ~/... without '..' segments.</span>
        <input
          type="text"
          id="create-proj-custom-parent"
          name="custom_parent_dir"
          class="form-input mono"
          placeholder="e.g., ~/Projects or /home/user/Workspace"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="none"
          spellcheck="false"
          enterkeyhint="next"
          aria-describedby="create-proj-custom-parent-hint"
          aria-invalid="false"
          data-error="create-proj-custom-parent-error"
        />
        <div id="create-proj-custom-parent-error" class="form-error-msg">Error: Enter an absolute parent directory path or ~/....</div>
      </div>

      <div class="form-field">
        <label class="form-label" for="create-proj-name">Folder / Project Name <span aria-hidden="true">*</span></label>
        <span id="create-proj-name-hint" class="form-hint">Enter a folder name or relative subpath (e.g., my-app or hardware/esp32-node). Intermediate folders are created automatically.</span>
        <input
          type="text"
          id="create-proj-name"
          name="folder_name"
          class="form-input mono"
          required
          autofocus
          placeholder="e.g., my-new-project"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="none"
          spellcheck="false"
          enterkeyhint="done"
          aria-describedby="create-proj-name-hint"
          aria-invalid="false"
          data-error="create-proj-name-error"
        />
        <div id="create-proj-name-error" class="form-error-msg">Error: Enter a folder or project name.</div>
      </div>

      <div class="create-path-preview">
        <span class="form-label">Target Directory Preview</span>
        <code id="create-proj-path-preview" class="mono create-path-preview__value"></code>
      </div>

      <div id="create-proj-options-section" class="create-proj-options">
        <div class="form-field">
          <label class="form-label" for="create-proj-grant">Initial Grant Level</label>
          <select id="create-proj-grant" name="grant_level" class="form-select">
            <option value="READ" selected>READ — Read & propose only; all writes queue</option>
            <option value="CREATE">CREATE — READ + create new files named in plan</option>
            <option value="BUILD">BUILD — CREATE + mkdir + build/test commands</option>
            <option value="AUTONOMOUS">AUTONOMOUS — Full R/W/X inside tree (bounded by deny list)</option>
          </select>
        </div>

        <div class="form-field">
          <label class="form-label" for="create-proj-description">Project Description (optional, written to README.md)</label>
          <input
            type="text"
            id="create-proj-description"
            name="description"
            class="form-input"
            placeholder="Short summary of what this project does"
            enterkeyhint="done"
          />
        </div>

        <div class="create-checkbox-list">
          <div class="create-checkbox-row">
            <input type="checkbox" id="create-proj-set-active" name="set_active" checked />
            <label for="create-proj-set-active">Set as active project in Workbench</label>
          </div>
          <div class="create-checkbox-row">
            <input type="checkbox" id="create-proj-init-git" name="init_git" checked />
            <label for="create-proj-init-git">Initialize Git repository (<code>git init</code>)</label>
          </div>
          <div class="create-checkbox-row">
            <input type="checkbox" id="create-proj-readme" name="create_readme" checked />
            <label for="create-proj-readme">Create starter <code>README.md</code></label>
          </div>
        </div>
      </div>

      <div id="create-proj-server-error" class="create-dialog__error" role="alert" hidden></div>

      <div class="kodiak-dialog__footer">
        <button type="button" id="create-proj-cancel-btn" class="btn">Cancel</button>
        <button type="submit" id="create-proj-submit-btn" class="btn btn--primary">Create Project</button>
      </div>
    </form>
  `;

  document.body.appendChild(dialog);

  const form = dialog.querySelector("#create-project-form") as HTMLFormElement;
  const closeBtn = dialog.querySelector("#create-proj-close-btn") as HTMLButtonElement;
  const cancelBtn = dialog.querySelector("#create-proj-cancel-btn") as HTMLButtonElement;
  const submitBtn = dialog.querySelector("#create-proj-submit-btn") as HTMLButtonElement;
  const parentSelect = dialog.querySelector("#create-proj-parent-select") as HTMLSelectElement;
  const customParentWrap = dialog.querySelector("#create-proj-custom-parent-wrap") as HTMLElement;
  const customParentInput = dialog.querySelector("#create-proj-custom-parent") as HTMLInputElement;
  const customParentError = dialog.querySelector("#create-proj-custom-parent-error") as HTMLElement;
  const nameInput = dialog.querySelector("#create-proj-name") as HTMLInputElement;
  const nameError = dialog.querySelector("#create-proj-name-error") as HTMLElement;
  const previewEl = dialog.querySelector("#create-proj-path-preview") as HTMLElement;
  const optionsSection = dialog.querySelector("#create-proj-options-section") as HTMLElement;
  const serverErrorEl = dialog.querySelector("#create-proj-server-error") as HTMLElement;
  const kindRadios = Array.from(dialog.querySelectorAll<HTMLInputElement>('input[name="create_kind"]'));

  const getSelectedKind = (): CreateTargetKind =>
    (dialog.querySelector('input[name="create_kind"]:checked') as HTMLInputElement | null)?.value === "folder"
      ? "folder"
      : "project";

  const resolveParentInputVal = (): string =>
    parentSelect.value === "__custom__" ? customParentInput.value.trim() : parentSelect.value;

  const updatePreviewAndMode = () => {
    const kind = getSelectedKind();
    optionsSection.hidden = kind === "folder";
    submitBtn.textContent = kind === "folder" ? "Create Folder" : "Create Project";
    const isCustom = parentSelect.value === "__custom__";
    customParentWrap.hidden = !isCustom;
    validateCustomParentInput(customParentInput, isCustom, customParentError);
    previewEl.textContent = joinPreviewPath(resolveParentInputVal(), nameInput.value);
  };

  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (e) => {
      pressedOutside = e.target === dialog && isOutside(e);
    });
    dialog.addEventListener("pointerup", (e) => {
      if (pressedOutside && e.target === dialog && isOutside(e)) {
        dialog.close("backdrop");
      }
      pressedOutside = false;
    });
  }

  dialog.addEventListener("close", () => {
    dialog.returnValue = "";
    submitBtn.disabled = false;
    updatePreviewAndMode();
  });

  closeBtn.addEventListener("click", () => dialog.close("cancel"));
  cancelBtn.addEventListener("click", () => dialog.close("cancel"));

  for (const radio of kindRadios) {
    radio.addEventListener("change", () => {
      serverErrorEl.hidden = true;
      updatePreviewAndMode();
    });
  }

  parentSelect.addEventListener("change", () => {
    serverErrorEl.hidden = true;
    updatePreviewAndMode();
    if (parentSelect.value === "__custom__") {
      customParentInput.focus();
    }
  });

  const fallbackDirty = new WeakMap<HTMLElement, { hasInteracted: boolean; hasBlurred: boolean }>();
  const supportsUserInvalid = typeof CSS !== "undefined" && CSS.supports("selector(:user-invalid)");

  form.addEventListener("reset", () => {
    for (const control of Array.from(form.elements)) {
      if (control instanceof HTMLElement) {
        fallbackDirty.delete(control);
        control.classList.remove("user-invalid-fallback", "user-valid-fallback");
      }
    }
  });

  const handleFieldInput = (input: HTMLInputElement, revalidate: () => void) => {
    serverErrorEl.hidden = true;
    revalidate();
    previewEl.textContent = joinPreviewPath(resolveParentInputVal(), nameInput.value);
    const ok = input.validity.valid;
    if (!supportsUserInvalid) {
      const st = fallbackDirty.get(input) || { hasInteracted: false, hasBlurred: false };
      st.hasInteracted = true;
      fallbackDirty.set(input, st);
      if (st.hasBlurred) {
        input.classList.toggle("user-invalid-fallback", !ok);
        input.classList.toggle("user-valid-fallback", ok);
      }
    } else if (ok) {
      input.classList.remove("user-invalid-fallback");
    }
    syncFieldAria(input, false);
  };

  const handleFieldBlur = (input: HTMLInputElement, revalidate: () => void) => {
    revalidate();
    if (!supportsUserInvalid) {
      const st = fallbackDirty.get(input) || { hasInteracted: false, hasBlurred: false };
      st.hasBlurred = true;
      fallbackDirty.set(input, st);
      if (st.hasInteracted) {
        const ok = input.validity.valid;
        input.classList.toggle("user-invalid-fallback", !ok);
        input.classList.toggle("user-valid-fallback", ok);
      }
    }
    syncFieldAria(input, true);
  };

  nameInput.addEventListener("input", () =>
    handleFieldInput(nameInput, () => validateFolderNameInput(nameInput, nameError))
  );
  nameInput.addEventListener("blur", () =>
    handleFieldBlur(nameInput, () => validateFolderNameInput(nameInput, nameError))
  );

  customParentInput.addEventListener("input", () =>
    handleFieldInput(customParentInput, () =>
      validateCustomParentInput(customParentInput, parentSelect.value === "__custom__", customParentError)
    )
  );
  customParentInput.addEventListener("blur", () =>
    handleFieldBlur(customParentInput, () =>
      validateCustomParentInput(customParentInput, parentSelect.value === "__custom__", customParentError)
    )
  );

  form.addEventListener(
    "invalid",
    (e) => {
      const target = e.target as HTMLInputElement | null;
      if (!target) return;
      if (!supportsUserInvalid) {
        fallbackDirty.set(target, { hasInteracted: true, hasBlurred: true });
        target.classList.remove("user-valid-fallback");
      }
      target.classList.add("user-invalid-fallback");
      formAriaAnnounced.add(target);
      syncFieldAria(target, false);
    },
    true
  );

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    serverErrorEl.hidden = true;

    const isCustom = parentSelect.value === "__custom__";
    validateCustomParentInput(customParentInput, isCustom, customParentError);
    validateFolderNameInput(nameInput, nameError);

    if (!form.checkValidity()) {
      const firstInvalid = form.querySelector<HTMLElement>('[aria-invalid="true"], :invalid');
      firstInvalid?.focus();
      return;
    }

    const kind = getSelectedKind();
    const grantLevel = ((dialog.querySelector("#create-proj-grant") as HTMLSelectElement).value as GrantLevel) || "READ";
    const setActive = (dialog.querySelector("#create-proj-set-active") as HTMLInputElement).checked;
    const initGit = (dialog.querySelector("#create-proj-init-git") as HTMLInputElement).checked;
    const createReadme = (dialog.querySelector("#create-proj-readme") as HTMLInputElement).checked;
    const descVal = (dialog.querySelector("#create-proj-description") as HTMLInputElement).value.trim();

    const request: CreateProjectOrFolderRequest = {
      kind,
      parent_dir: resolveParentInputVal(),
      name: nameInput.value.trim(),
      grant_level: grantLevel,
      set_active: setActive,
      init_git: initGit,
      create_readme: createReadme,
      description: descVal || null,
    };

    submitBtn.disabled = true;
    submitBtn.textContent = "Creating...";

    try {
      const res = await invoke<CreateProjectOrFolderResult>("create_project_or_folder", { request });
      state.config = res.config;

      if (res.kind === "project" && res.set_as_active) {
        state.currentTask = null;
        state.liveDraft = null;
        state.readOnlyHistorical = false;
        state.stages = { interpret: "idle", execute: "idle", verify: "idle", done: "idle" };
      }

      const extras: string[] = [];
      if (res.readme_created) extras.push("README.md");
      if (res.git_initialized) extras.push("git init");
      const extrasSuffix = extras.length > 0 ? ` (${extras.join(", ")})` : "";
      const warnSuffix = res.warnings.length > 0 ? ` — Warnings: ${res.warnings.join("; ")}` : "";

      state.uiBannerError = null;
      if (res.kind === "project") {
        state.uiBannerInfo = `Created project '${res.folder_name}' at ${res.created_path} [${grantLevel}]${extrasSuffix}${warnSuffix}`;
      } else {
        state.uiBannerInfo = `Created folder '${res.folder_name}' at ${res.created_path}${warnSuffix}`;
      }

      dialog.close("created");
      await refreshAllState();
    } catch (err) {
      serverErrorEl.textContent = `Error: ${String(err)}`;
      serverErrorEl.hidden = false;
      submitBtn.disabled = false;
      submitBtn.textContent = kind === "folder" ? "Create Folder" : "Create Project";
    }
  });

  return dialog;
}

async function openCreateProjectModal(
  defaultKind: CreateTargetKind = "project",
  defaultParentDir?: string
): Promise<void> {
  const dialog = ensureCreateProjectDialog();
  const form = dialog.querySelector("#create-project-form") as HTMLFormElement;
  const parentSelect = dialog.querySelector("#create-proj-parent-select") as HTMLSelectElement;
  const customParentWrap = dialog.querySelector("#create-proj-custom-parent-wrap") as HTMLElement;
  const customParentInput = dialog.querySelector("#create-proj-custom-parent") as HTMLInputElement;
  const customParentError = dialog.querySelector("#create-proj-custom-parent-error") as HTMLElement;
  const nameInput = dialog.querySelector("#create-proj-name") as HTMLInputElement;
  const nameError = dialog.querySelector("#create-proj-name-error") as HTMLElement;
  const descInput = dialog.querySelector("#create-proj-description") as HTMLInputElement;
  const grantSelect = dialog.querySelector("#create-proj-grant") as HTMLSelectElement;
  const setActiveCb = dialog.querySelector("#create-proj-set-active") as HTMLInputElement;
  const initGitCb = dialog.querySelector("#create-proj-init-git") as HTMLInputElement;
  const readmeCb = dialog.querySelector("#create-proj-readme") as HTMLInputElement;
  const optionsSection = dialog.querySelector("#create-proj-options-section") as HTMLElement;
  const submitBtn = dialog.querySelector("#create-proj-submit-btn") as HTMLButtonElement;
  const previewEl = dialog.querySelector("#create-proj-path-preview") as HTMLElement;
  const serverErrorEl = dialog.querySelector("#create-proj-server-error") as HTMLElement;

  let ctx: ProjectCreationContext = {
    projects_dir: state.wikiDetails?.projects_dir || state.config?.projects_dir || "~/Projects",
    active_project: state.config?.active_project ?? null,
    existing_folders: [],
  };
  try {
    ctx = await invoke<ProjectCreationContext>("get_project_creation_context");
  } catch (err) {
    console.debug("Failed to load project creation context:", err);
  }

  parentSelect.innerHTML = "";
  const rootOpt = new Option(`Projects Root (${ctx.projects_dir})`, ctx.projects_dir);
  parentSelect.appendChild(rootOpt);

  if (ctx.active_project && ctx.active_project !== ctx.projects_dir) {
    const activeName = ctx.active_project.split("/").filter(Boolean).pop() || ctx.active_project;
    parentSelect.appendChild(new Option(`Active Project (${activeName})`, ctx.active_project));
  }

  if (ctx.existing_folders.length > 0) {
    const group = document.createElement("optgroup");
    group.label = "Subfolders in Projects Root";
    const baseRoot = ctx.projects_dir.replace(/\/+$/, "");
    for (const folder of ctx.existing_folders) {
      const fullPath = `${baseRoot}/${folder}`;
      if (fullPath !== ctx.active_project) {
        group.appendChild(new Option(`${folder}/`, fullPath));
      }
    }
    if (group.children.length > 0) {
      parentSelect.appendChild(group);
    }
  }

  parentSelect.appendChild(new Option("Custom parent directory...", "__custom__"));

  if (defaultParentDir) {
    const matching = Array.from(parentSelect.options).find((o) => o.value === defaultParentDir);
    if (matching) {
      parentSelect.value = defaultParentDir;
      customParentWrap.hidden = true;
      customParentInput.value = ctx.projects_dir;
    } else {
      parentSelect.value = "__custom__";
      customParentWrap.hidden = false;
      customParentInput.value = defaultParentDir;
    }
  } else {
    parentSelect.value = ctx.projects_dir;
    customParentWrap.hidden = true;
    customParentInput.value = ctx.projects_dir;
  }

  const radioProj = dialog.querySelector("#create-kind-project") as HTMLInputElement;
  const radioFolder = dialog.querySelector("#create-kind-folder") as HTMLInputElement;
  radioProj.checked = defaultKind === "project";
  radioFolder.checked = defaultKind === "folder";

  nameInput.value = "";
  descInput.value = "";
  grantSelect.value = "READ";
  setActiveCb.checked = true;
  initGitCb.checked = true;
  readmeCb.checked = true;

  // Reset form validation and ARIA states
  form.reset();
  // Re-apply explicit selections after form.reset()
  radioProj.checked = defaultKind === "project";
  radioFolder.checked = defaultKind === "folder";
  if (defaultParentDir) {
    const matching = Array.from(parentSelect.options).find((o) => o.value === defaultParentDir);
    if (matching) {
      parentSelect.value = defaultParentDir;
      customParentWrap.hidden = true;
    } else {
      parentSelect.value = "__custom__";
      customParentWrap.hidden = false;
      customParentInput.value = defaultParentDir;
    }
  } else {
    parentSelect.value = ctx.projects_dir;
    customParentWrap.hidden = true;
    customParentInput.value = ctx.projects_dir;
  }

  for (const field of [nameInput, customParentInput, parentSelect]) {
    field.classList.remove("user-invalid-fallback", "user-valid-fallback");
    if ("setCustomValidity" in field) field.setCustomValidity("");
    field.setAttribute("aria-invalid", "false");
    linkFieldError(field, false);
    formAriaFlagged.delete(field);
    formAriaAnnounced.delete(field);
  }
  validateCustomParentInput(customParentInput, parentSelect.value === "__custom__", customParentError);
  validateFolderNameInput(nameInput, nameError);
  serverErrorEl.hidden = true;
  optionsSection.hidden = defaultKind === "folder";
  submitBtn.disabled = false;
  submitBtn.textContent = defaultKind === "folder" ? "Create Folder" : "Create Project";
  const effectiveParent = parentSelect.value === "__custom__" ? customParentInput.value : parentSelect.value;
  previewEl.textContent = joinPreviewPath(effectiveParent, "");

  if (!dialog.open) {
    dialog.showModal();
  }
  nameInput.focus();
}

async function refreshAllState(): Promise<void> {
  // Read the per-file approval groups again after the next render.
  state.fileApprovalGroupsTaskId = null;
  try {
    const [cfg, cruise, health, hist, journal, mems, hwProfile, qItems, missionList, uInbox, pDash, undoIds] = await Promise.all([
      invoke<AppConfig>("get_config"),
      invoke<boolean>("get_cruise_control"),
      invoke<HealthStatus>("check_health"),
      invoke<TaskRecord[]>("get_task_history"),
      invoke<JournalEntry[]>("get_journal_entries", { limit: 200 }),
      invoke<MemoryEntry[]>("get_memories"),
      invoke<HardwareProfile>("get_hardware_profile").catch(() => null),
      invoke<QueueItem[]>("get_queue_items").catch(() => []),
      invoke<MissionRecord[]>("list_missions").catch(() => []),
      invoke<UnifiedInboxResponse>("get_unified_inbox").catch(() => null),
      invoke<MultiProjectDashboardResponse>("get_project_dashboard").catch(() => null),
      invoke<string[]>("list_undo_tasks").catch(() => [] as string[]),
    ]);
    state.undoTaskIds = new Set(undoIds);
    state.config = cfg;
    applyCustomCss(cfg?.custom_css);

    if (cfg?.ui_collapsed) {
      const stored = loadCollapsedState();
      let changed = false;
      const keys: (keyof CollapsedState)[] = [
        "sidebarCollapsed",
        "sidebarProjectsCollapsed",
        "sidebarMemoriesCollapsed",
        "sidebarTasksCollapsed",
        "settingsProjectsCollapsed",
        "journalCollapsed",
      ];
      for (const k of keys) {
        if (stored[k] === undefined && cfg.ui_collapsed[k] !== undefined) {
          (state as any)[k] = cfg.ui_collapsed[k];
          stored[k] = cfg.ui_collapsed[k];
          changed = true;
        }
      }
      if (changed) {
        try {
          localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(stored));
        } catch {}
      }
    }
    state.cruiseControl = cruise;
    state.health = health;
    state.history = hist;
    state.journal = journal;
    state.memories = mems;
    if (hwProfile) state.hardwareProfile = hwProfile;
    if (qItems) {
      state.queueItems = qItems;
    }
    state.missions = missionList;
    if (!state.missionId) {
      // Show the mission strip again after a restart: adopt the mission that is
      // still running.
      const runningMission = missionList.find((m) => m.status === "active");
      if (runningMission) state.missionId = runningMission.mission_id;
    }
    if (uInbox) state.unifiedInbox = uInbox;
    if (pDash) state.dashboardData = pDash;

    if (!state.readOnlyHistorical) {
      if (state.currentTask) {
        const fresh = hist.find((h) => h.task_id === state.currentTask!.task_id);
        if (fresh && (!cfg?.active_project || fresh.project_dir === cfg.active_project)) {
          state.currentTask = fresh;
        } else {
          state.currentTask = null;
        }
      }
    }

    try {
      const [wDetails, wProjects] = await Promise.all([
        invoke<WikiStatusDetails>("get_wiki_details"),
        invoke<WikiProjectItem[]>("list_wiki_projects"),
      ]);
      state.wikiDetails = wDetails;
      state.wikiProjects = wProjects;
      if (!state.wikiAiSelectedProject && state.config?.active_project) {
        const baseName = state.config.active_project.split("/").pop() || "";
        state.wikiAiSelectedProject = baseName;
      }
    } catch {
      // Wiki backend details probe failed or server stopped
    }
  } catch (err) {
    state.uiBannerError = `State refresh error: ${String(err)}`;
  }
  void refreshNextStepSuggestion();
  renderApp();
  checkCloudStatusToast();

  if (!initialAutoRescanDone) {
    initialAutoRescanDone = true;
    handleRescanProjects(false).catch(() => {});
  }

  if (!startupUpdateCheckDone && state.config?.check_for_updates) {
    startupUpdateCheckDone = true;
    void runUpdateCheck(true);
  }

  if (!startupLumoAuthCheckDone) {
    startupLumoAuthCheckDone = true;
    void (async () => {
      try {
        const auth = await invoke<LumoAuthStatus>("check_lumo_auth");
        state.lumoAuthStatus = auth;
        if (auth.tamer_found && !auth.authenticated) {
          state.health = await invoke<HealthStatus>("check_health").catch(() => state.health);
        }
        renderApp();
      } catch {
        // ignore startup auth probe errors
      }
    })();
  }
}

function renderHeader(): string {
  const cfg = state.config;
  const pendingCount =
    state.currentTask?.action_cards.filter((c) => c.status === "pending_approval").length ?? 0;

  return `
    <header class="app-header">
      <div class="brand-group">
        <img src="${iconUrl}" alt="Kodiak" class="brand-logo" />
        <h1 class="brand-title">Kodiak</h1>
        <span class="brand-subtitle">Local-First AI Task Delegation</span>
      </div>

      <nav class="nav-tabs" aria-label="Main Navigation">
        <button type="button" class="nav-tab ${state.tab === "workbench" ? "is-active" : ""}" data-nav="workbench">
          <span>Workbench</span>
          ${pendingCount > 0 ? `<span class="nav-tab__badge">${pendingCount}</span>` : ""}
        </button>
        <button type="button" class="nav-tab ${state.tab === "dashboard" ? "is-active" : ""}" data-nav="dashboard">
          <span>Dashboard</span>
          ${cfg ? `<span class="nav-tab__badge">${cfg.whitelist.length}</span>` : ""}
        </button>
        ${
          cfg?.wiki_enabled !== false
            ? `<button type="button" class="nav-tab ${state.tab === "wiki" ? "is-active" : ""}" data-nav="wiki">
                <span>BenchBear</span>
                ${state.health?.wiki_reachable ? `<span class="nav-tab__badge" style="background:var(--wiki-accent); color:#fff;">Live</span>` : ""}
              </button>`
            : ""
        }
        <button type="button" class="nav-tab ${state.tab === "settings" ? "is-active" : ""}" data-nav="settings">
          <span>Settings</span>
          <span class="nav-tab__badge">${cfg?.whitelist.length ?? 0} dirs</span>
        </button>
        <button type="button" class="nav-tab ${state.tab === "about" ? "is-active" : ""}" data-nav="about">
          <span>About</span>
        </button>
      </nav>

      <div class="row-inline">
        <button type="button" id="command-palette-btn" class="btn btn--sm palette-trigger" title="Search or run a command (Ctrl+K)">
          <span>Commands</span>
          <span class="kbd">Ctrl+K</span>
        </button>
        ${
          activeProjectPendingCount() > 0
            ? `<button type="button" id="project-approvals-btn" class="btn btn--sm" title="Review every pending card in this project">Approvals ${activeProjectPendingCount()}</button>`
            : ""
        }
        <button
          type="button"
          id="queue-drawer-toggle-btn"
          class="btn btn--sm ${
            state.unifiedInbox && state.unifiedInbox.conflict_count > 0
              ? 'btn--warn'
              : state.queueItems.some((i) => i.status === 'interpreting' || i.status === 'local_working' || i.status === 'verifying')
              ? 'btn--primary'
              : ''
          }"
          title="Toggle the multi-task queue and the card review list"
        >
          <span>Queue</span>
          ${
            state.queueItems.length > 0
              ? `<span class="nav-tab__badge" style="background:${
                  state.queueItems.some((i) => i.status === 'waiting_approval')
                    ? '#a855f7'
                    : state.queueItems.some((i) => i.status === 'interpreting' || i.status === 'local_working' || i.status === 'verifying')
                    ? 'var(--accent)'
                    : '#4b5563'
                }; color:#fff; font-size:0.7rem; margin-inline-start:0.3rem;">${state.queueItems.length}</span>`
              : ""
          }
        </button>
        ${
          state.readOnlyHistorical
            ? `<button type="button" id="return-workbench-btn" class="btn btn--sm btn--primary" title="Exit historical mode and return to active workbench">← Return to Live Workbench</button>`
            : ""
        }
      </div>
    </header>
  `;
}

interface StatusNotice {
  tone: "error" | "warn" | "info";
  text: string;
}

/// The short list that the status line counts. Full text lives in Details.
function statusNotices(): StatusNotice[] {
  const cfg = state.config;
  if (!cfg) return [];
  const notices: StatusNotice[] = [];
  if (state.uiBannerError) {
    notices.push({ tone: "error", text: `Error: ${state.uiBannerError}` });
  }

  // The checklist owns these first-run messages while it is on screen.
  if (!setupChecklistVisible()) {
    if (cfg.whitelist.length === 0) {
      notices.push({ tone: "warn", text: "No project is whitelisted. Add one in Settings." });
    }
    if (
      state.lumoAuthStatus &&
      state.lumoAuthStatus.tamer_found &&
      !state.lumoAuthStatus.authenticated &&
      !state.lumoAuthBannerDismissed
    ) {
      notices.push({ tone: "error", text: "Lumo Bridge needs authentication." });
    }
    if (!state.health?.bridge_reachable) {
      notices.push({ tone: "warn", text: "Cloud planning is offline. Start the bridge in Details." });
    }
    if (!cfg.wiki_configured) {
      notices.push({ tone: "info", text: "BenchBear is not set up yet." });
    }
  }

  if (
    state.updateCheck?.update_available &&
    !state.updateBannerDismissed &&
    cfg.skipped_update_version !== state.updateCheck.latest_version
  ) {
    notices.push({ tone: "info", text: `Update available: v${state.updateCheck.latest_version}.` });
  }
  if (state.uiBannerInfo) {
    notices.push({ tone: "info", text: state.uiBannerInfo });
  }
  return notices;
}

/// The messages that used to be separate banners, shown inside Details.
function renderStatusNotices(): string {
  const cfg = state.config!;
  return `
    ${
      state.uiBannerError
        ? `<div class="stage-alert">
            <span><strong>Error:</strong> ${escapeHtml(state.uiBannerError)}</span>
            <button type="button" id="dismiss-error-btn" class="btn btn--sm">Dismiss</button>
          </div>`
        : ""
    }
    ${
      state.uiBannerInfo
        ? `<div class="posture-banner is-cruise">
            <span>${escapeHtml(state.uiBannerInfo)}</span>
            <button type="button" id="dismiss-info-btn" class="btn btn--sm">Dismiss</button>
          </div>`
        : ""
    }
    ${
      state.updateCheck?.update_available &&
      !state.updateBannerDismissed &&
      cfg.skipped_update_version !== state.updateCheck.latest_version
        ? `<div class="posture-banner is-cruise" style="justify-content:space-between; flex-wrap:wrap; gap:0.5rem;">
            <span><strong>Update Available:</strong> Kodiak v${escapeHtml(state.updateCheck.latest_version)} is on GitHub Releases (running v${escapeHtml(state.updateCheck.current_version)}).</span>
            <div class="row-inline" style="gap:0.4rem;">
              <button type="button" id="banner-view-update-btn" class="btn btn--sm btn--primary">View Update</button>
              <button type="button" id="banner-skip-update-btn" class="btn btn--sm">Skip v${escapeHtml(state.updateCheck.latest_version)}</button>
              <button type="button" id="banner-dismiss-update-btn" class="btn btn--sm">Dismiss</button>
            </div>
          </div>`
        : ""
    }
    ${
      state.lumoAuthStatus &&
      state.lumoAuthStatus.tamer_found &&
      !state.lumoAuthStatus.authenticated &&
      !state.lumoAuthBannerDismissed
        ? `<div class="stage-alert" style="justify-content:space-between; flex-wrap:wrap; gap:0.5rem;">
            <span><strong>Lumo Bridge Authentication Needed:</strong> ${escapeHtml(
              state.lumoAuthStatus.status_text.replace(/\s+/g, " ").trim()
            )}. lumo-tamer has been stopped to prevent background retries.</span>
            <div class="row-inline" style="gap:0.4rem;">
              <button type="button" id="banner-reauth-lumo-btn" class="btn btn--sm btn--primary">Re-auth Lumo</button>
              <button type="button" id="dismiss-lumo-auth-banner-btn" class="btn btn--sm">Dismiss</button>
            </div>
          </div>`
        : ""
    }
    ${
      !cfg.wiki_configured
        ? `<div class="stage-alert" style="background:var(--wiki-surface); border:1px solid var(--wiki-accent); border-radius:var(--wiki-radius-sm); padding:0.75rem 1rem; display:flex; justify-content:space-between; align-items:center; gap:1rem; flex-wrap:wrap;">
            <div style="display:flex; flex-direction:column; gap:0.25rem;">
              <strong style="color:var(--wiki-accent); font-size:0.95rem;">BenchBear & AI Documentation Hub Available</strong>
              <span class="muted" style="font-size:0.82rem;">Set up BenchBear for your repositories, or skip it. You can change this later in Settings.</span>
            </div>
            <div class="row-inline" style="gap:0.5rem;">
              <button type="button" id="banner-open-wizard-btn" class="btn btn--sm btn--primary">Set Up Wiki</button>
              <button type="button" id="banner-skip-wizard-btn" class="btn btn--sm">Skip for Now</button>
            </div>
          </div>`
        : ""
    }
    ${
      cfg.whitelist.length === 0
        ? `<div class="stage-alert">
            <span>No whitelisted directories configured. Add a project in Settings to start a conversation. ${renderCharterChip(2, "Human control")}</span>
            <button type="button" class="btn btn--sm" data-nav="settings">Open Settings</button>
          </div>`
        : ""
    }
  `;
}

/// Details for the status line: services, project, task and notices.
function renderStatusDetails(): string {
  if (!state.statusDetailsOpen) return "";
  const cfg = state.config!;
  const h = state.health;
  const task = state.currentTask;
  const activeEntry = cfg.whitelist.find((w) => w.path === cfg.active_project);
  const grant = activeEntry?.level ?? h?.active_project_grant ?? "NONE";
  const lumoNeedsReauth = Boolean(state.lumoAuthStatus?.tamer_found && !state.lumoAuthStatus.authenticated);
  const pending = task?.action_cards.filter((c) => c.status === "pending_approval").length ?? 0;
  const approved = task?.action_cards.filter((c) => c.status === "auto_executed_grant" || c.status === "approved").length ?? 0;
  const blocked = task?.action_cards.filter((c) => c.status === "denied").length ?? 0;
  const taskState = task
    ? taskIsRunning()
      ? "Running"
      : task.failed_stage
      ? "Failed"
      : task.deferred
      ? "Deferred"
      : "Finished"
    : "";

  return `
    <div class="status-details">
      <div class="status-details__grid">
        <section class="status-details__card">
          <h3 class="status-details__title">Cloud</h3>
          <div class="status-details__row">
            <span class="${h?.bridge_reachable ? "status-dot is-ok" : "status-dot is-bad"}"></span>
            <span>${h?.bridge_reachable ? "Online" : "Offline"}</span>
            <span class="mono muted">${escapeHtml(cfg.cloud_model)}</span>
          </div>
          <div class="status-details__row">
            ${
              !h?.bridge_reachable && lumoNeedsReauth
                ? `<span class="badge badge--bad">Needs re-auth</span>
                   <button type="button" id="health-reauth-lumo-btn" class="btn btn--sm">Re-auth Lumo</button>`
                : !h?.bridge_reachable
                ? `<button type="button" id="start-bridge-btn" class="btn btn--accent btn--sm" ${
                    state.startingBridge ? "disabled" : ""
                  }>${state.startingBridge ? "Starting lumo-tamer..." : "Start Bridge"}</button>`
                : `<button type="button" id="stop-bridge-btn" class="btn btn--sm" ${
                    state.stoppingBridge ? "disabled" : ""
                  }>${state.stoppingBridge ? "Stopping..." : "Stop Bridge"}</button>`
            }
          </div>
        </section>

        <section class="status-details__card">
          <h3 class="status-details__title">Local</h3>
          <div class="status-details__row">
            <span class="${h?.ollama_reachable ? "status-dot is-ok" : "status-dot is-bad"}"></span>
            <span>Ollama ${h?.ollama_reachable ? "online" : "offline"}</span>
          </div>
          <div class="status-details__row mono">${
            h && h.ollama_models.length > 0
              ? escapeHtml(h.ollama_models.slice(0, 4).join(", "))
              : "No models detected"
          }</div>
        </section>

        <section class="status-details__card">
          <h3 class="status-details__title">Project</h3>
          <div class="status-details__row mono status-details__path">${escapeHtml(
            cfg.active_project ?? "No project selected"
          )}</div>
          <div class="status-details__row">
            <span class="badge">${escapeHtml(grant)}</span>
            <span class="muted">${cfg.whitelist.length} project(s) in the workspace</span>
            ${
              cfg.active_project && cfg.wiki_enabled !== false
                ? `<button type="button" class="btn btn--sm quick-wiki-btn" title="View this project in BenchBear">Wiki</button>`
                : ""
            }
          </div>
        </section>

        <section class="status-details__card">
          <h3 class="status-details__title">Task</h3>
          ${
            task
              ? `<div class="status-details__row"><strong>${escapeHtml(
                  truncate(taskTitle(task), 90)
                )}</strong></div>
                 <div class="status-details__row">
                   <span class="badge ${taskState === "Running" ? "badge--accent" : taskState === "Failed" ? "badge--bad" : taskState === "Deferred" ? "badge--warn" : "badge--ok"}">${taskState}</span>
                   ${pending > 0 ? `<span class="badge badge--warn">${pending} waiting</span>` : ""}
                   ${approved > 0 ? `<span class="badge badge--ok">${approved} approved</span>` : ""}
                   ${blocked > 0 ? `<span class="badge badge--accent">${blocked} blocked</span>` : ""}
                 </div>
                 <div class="status-details__row">
                   <button type="button" id="copy-task-transcript-btn" class="btn btn--sm">Copy task</button>
                   <button type="button" id="view-current-run-log-btn" class="btn btn--sm" data-task-id="${escapeHtml(
                     task.task_id
                   )}">Run log</button>
                   ${
                     task.failed_stage || task.deferred
                       ? `<button type="button" id="wb-dismiss-error-btn" class="btn btn--sm">Dismiss</button>`
                       : ""
                   }
                 </div>`
              : `<div class="status-details__row muted">No task is open.</div>`
          }
        </section>
      </div>

      <div class="status-details__actions">
        <button type="button" id="refresh-health-btn" class="btn btn--sm">Refresh health</button>
        <span class="muted">${state.cruiseControl ? "Cruise Control is ON" : "Manual approval"}${
          cfg.dry_run ? " · Dry-run is ON" : ""
        }</span>
      </div>

      ${renderStatusNotices()}
    </div>`;
}

/// One line for project, task, services and notices. Detail is one click away.
function renderStatusLine(): string {
  const cfg = state.config;
  const h = state.health;
  if (!cfg) return "";
  const task = state.currentTask;
  const serviceDot = (reachable: boolean | undefined, badClass: "is-bad" | "is-warn" = "is-bad") =>
    reachable === undefined
      ? "status-dot is-warn"
      : reachable
      ? "status-dot is-ok"
      : `status-dot ${badClass}`;
  const notices = statusNotices();
  const worst = notices.some((n) => n.tone === "error")
    ? "error"
    : notices.some((n) => n.tone === "warn")
    ? "warn"
    : "info";
  const projectName = cfg.active_project?.split("/").filter(Boolean).pop() ?? "No project";
  const grant =
    cfg.whitelist.find((w) => w.path === cfg.active_project)?.level ?? h?.active_project_grant ?? "";
  const taskState = task
    ? taskIsRunning()
      ? "Running"
      : task.failed_stage
      ? "Failed"
      : task.deferred
      ? "Deferred"
      : "Finished"
    : "";
  const taskBadgeClass =
    taskState === "Running"
      ? "badge--accent"
      : taskState === "Failed"
      ? "badge--bad"
      : taskState === "Deferred"
      ? "badge--warn"
      : "badge--ok";

  return `
    <div class="status-line" role="status" aria-label="Kodiak status">
      <div class="status-line__group">
        <span class="status-item" title="Cloud planner: ${h ? (h.bridge_reachable ? "online" : "offline") : "status unknown"}">
          <span class="${serviceDot(h?.bridge_reachable)}"></span>
          <span>Cloud</span>
        </span>
        <span class="status-item" title="Local models: ${h ? (h.ollama_reachable ? "online" : "offline") : "status unknown"}">
          <span class="${serviceDot(h?.ollama_reachable)}"></span>
          <span>Local</span>
        </span>
        ${
          cfg.wiki_enabled !== false
            ? `<span class="status-item" title="BenchBear: ${h ? (h.wiki_reachable ? "live" : "offline") : "status unknown"}">
                 <span class="${serviceDot(h?.wiki_reachable, "is-warn")}"></span>
                 <span>Wiki</span>
               </span>`
            : ""
        }
      </div>

      <span class="status-line__divider" aria-hidden="true"></span>

      <span class="status-line__project" title="${escapeHtml(cfg.active_project ?? "No project selected")}">
        <span class="status-line__project-name">${escapeHtml(projectName)}</span>
        ${grant ? `<span class="badge">${escapeHtml(grant)}</span>` : ""}
      </span>

      <span class="status-line__task" title="${task ? escapeHtml(task.prompt) : ""}">
        ${
          task
            ? `<span class="status-line__task-title">${escapeHtml(truncate(taskTitle(task), 60))}</span>
               <span class="badge ${taskBadgeClass}">${taskState}</span>
               ${state.readOnlyHistorical ? `<span class="badge badge--warn">Saved</span>` : ""}`
            : `<span class="muted">New conversation</span>`
        }
      </span>

      <span class="status-line__spacer"></span>

      ${cfg.dry_run ? `<span class="badge badge--warn" title="Writes and commands are suppressed">Dry-run</span>` : ""}
      <button
        type="button"
        id="cruise-toggle-btn"
        class="cruise-switch"
        aria-pressed="${state.cruiseControl}"
        title="Session-only switch. OFF queues all writes and commands; ON allows unattended actions permitted by each directory grant."
      >
        <span class="cruise-dot"></span>
        <span>${state.cruiseControl ? "Cruise ON" : "Manual approval"}</span>
      </button>

      ${
        notices.length > 0
          ? `<button type="button" id="status-notice-btn" class="status-line__notice is-${worst}" title="${escapeHtml(
              notices.map((n) => n.text).join(" ")
            )}">
               <strong>${notices.length}</strong> notice${notices.length === 1 ? "" : "s"}: ${escapeHtml(
              truncate(notices[0].text, 42)
            )}
             </button>`
          : ""
      }

      <button
        type="button"
        id="status-details-btn"
        class="btn btn--sm"
        aria-expanded="${state.statusDetailsOpen}"
        title="Show services, project, task and notices"
      >
        ${state.statusDetailsOpen ? "Hide details" : "Details"}
      </button>
    </div>
    ${renderStatusDetails()}`;
}

function taskIsRunning(): boolean {
  return (
    state.runningPipeline ||
    state.queueItems.some(
      (q) => q.status === "interpreting" || q.status === "local_working" || q.status === "verifying"
    )
  );
}

function hasQueuedOrRunningTask(): boolean {
  return state.queueItems.some(
    (q) =>
      q.status === "queued" ||
      q.status === "interpreting" ||
      q.status === "local_working" ||
      q.status === "verifying"
  );
}

function activeStageText(): string {
  const labels: Record<StageName, string> = {
    interpret: "Reading the request",
    execute: "Working in the project",
    verify: "Checking the result",
    done: "Wrapping up",
  };
  for (const key of STAGE_ORDER) {
    if (state.stages[key] === "active") return labels[key];
  }
  return "Working";
}

function renderTurnActivity(open: boolean): string {
  const live = taskIsRunning();
  const hasEvents = state.ticker.length > 0;
  if (!live && !hasEvents) return "";
  const head = `
      <div class="turn-activity__head">
        ${live ? `<span class="activity-live-dot" aria-hidden="true"></span>` : ""}
        <strong>${live ? "Working" : "Activity"}</strong>
        <span class="turn-activity__stage">${live ? escapeHtml(activeStageText()) : `${state.ticker.length} events`}</span>
        <div class="turn-activity__actions">
          <button type="button" id="ticker-copy-all-btn" class="btn btn--sm">Copy log</button>
          <button type="button" id="ticker-lock-btn" class="btn btn--sm">${state.tickerLocked ? "Unlock scroll" : "Lock scroll"}</button>
        </div>
      </div>`;
  const log = hasEvents
    ? `<div class="ticker-body turn-activity__log" id="ticker-body">${state.ticker.map(tickerLineHtml).join("")}</div>`
    : `<div class="turn-activity__empty">Waiting for the first event...</div>`;
  if (open) {
    return `<section class="turn-activity is-live">${head}${log}</section>`;
  }
  return `
      <section class="turn-activity">
        ${head}
        <details class="turn-activity__details">
          <summary>Show activity log</summary>
          ${log}
        </details>
      </section>`;
}

function activeMission(): MissionRecord | null {
  if (!state.missionId) return null;
  return state.missions.find((m) => m.mission_id === state.missionId) ?? null;
}

function missionStatusLabel(status: string): string {
  switch (status) {
    case "queued":
      return "Queued";
    case "waiting_for_dependency":
      return "Waiting";
    case "interpreting":
      return "Reading";
    case "local_working":
      return "Working";
    case "verifying":
      return "Checking";
    case "waiting_approval":
      return "Needs you";
    case "completed":
      return "Done";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Stopped";
    default:
      return status;
  }
}

/// The queue item is the live source for a step that is still in the queue.
function missionStepLiveStatus(step: MissionStep): string {
  if (!step.queue_id) return step.status;
  return state.queueItems.find((q) => q.queue_id === step.queue_id)?.status ?? step.status;
}

function renderMissionStrip(): string {
  const record = activeMission();
  if (!record) return "";
  const steps = record.steps;
  const statusOf = (s: MissionStep) => missionStepLiveStatus(s);
  const doneCount = steps.filter((s) => statusOf(s) === "completed").length;
  const running = steps.some((s) => {
    const st = statusOf(s);
    return st === "interpreting" || st === "local_working" || st === "verifying";
  });
  const needsYou = steps.some((s) => statusOf(s) === "waiting_approval");
  const waiting = steps.some((s) => {
    const st = statusOf(s);
    return st === "queued" || st === "waiting_for_dependency";
  });
  const stopped = record.status === "stopped" || record.status === "cancelled";
  const finished = record.status === "completed";
  const headline = finished
    ? "Mission complete"
    : record.status === "cancelled"
    ? "Mission cancelled"
    : stopped
    ? "Mission stopped"
    : record.planning
    ? "Planning the next step"
    : needsYou
    ? "Waiting for your approval"
    : running
    ? "Working through the steps"
    : waiting
    ? "Queued"
    : "Planning the next step";

  const rows = steps
    .map((step) => {
      const status = statusOf(step);
      const stateClass =
        status === "completed"
          ? "is-done"
          : status === "failed"
          ? "is-failed"
          : status === "cancelled"
          ? "is-stopped"
          : status === "waiting_approval"
          ? "is-needs"
          : running && (status === "interpreting" || status === "local_working" || status === "verifying")
          ? "is-active"
          : "";
      const queueItem = step.queue_id
        ? state.queueItems.find((q) => q.queue_id === step.queue_id)
        : undefined;
      const open = queueItem?.task_id
        ? `<button type="button" class="mission-step__open btn btn--sm" data-task-id="${escapeHtml(queueItem.task_id)}">View</button>`
        : "";
      const note = step.note?.trim() ? ` title="${escapeHtml(step.note.trim())}"` : "";
      return `
        <li class="mission-step ${stateClass}"${note}>
          <span class="mission-step__num">${step.step}</span>
          <span class="mission-step__title">${escapeHtml(step.title)}</span>
          <span class="mission-step__status">${escapeHtml(missionStatusLabel(status))}</span>
          ${open}
        </li>`;
    })
    .join("");

  const planningRow =
    !finished && !stopped && (steps.length === 0 || record.planning)
      ? `<li class="mission-step is-active">
          <span class="mission-step__num">${steps.length + 1}</span>
          <span class="mission-step__title">Planning the next step from the project documents</span>
          <span class="mission-step__status">Planning</span>
        </li>`
      : "";

  const note = record.note?.trim()
    ? `<div class="mission-strip__note">${escapeHtml(record.note.trim())}</div>`
    : "";

  // The header names the whole mission, not the planner's summary of step one.
  const headerText = record.goal?.trim() || record.summary;

  return `
    <section class="mission-strip ${stopped ? "is-failed" : finished ? "is-done" : ""}" aria-label="Mission progress">
      <div class="mission-strip__head">
        <span class="mission-strip__label">Mission</span>
        <span class="mission-strip__summary" title="${escapeHtml(headerText)}">${escapeHtml(headerText)}</span>
        <span class="mission-strip__count">${doneCount} done${record.max_steps ? ` · limit ${record.max_steps}` : ""}</span>
        <span class="mission-strip__state">${escapeHtml(headline)}</span>
        <div class="mission-strip__actions">
          ${
            finished || stopped
              ? `<button type="button" id="mission-dismiss-btn" class="btn btn--sm">Dismiss</button>`
              : `<button type="button" id="mission-stop-btn" class="btn btn--sm btn--bad">Stop mission</button>`
          }
        </div>
      </div>
      <ol class="mission-steps">${rows}${planningRow}</ol>
      ${note}
    </section>`;
}

function renderPendingTurn(): string {
  const active =
    state.queueItems.find(
      (q) => q.status === "interpreting" || q.status === "local_working" || q.status === "verifying"
    ) ?? state.queueItems.find((q) => q.status === "queued");
  const prompt = active?.mission
    ? active.mission.goal?.trim() || active.mission.summary
    : active?.prompt ?? "";
  const missionLine = active?.mission
    ? `<div class="turn-mission">Step ${active.mission.step}${active.mission.total ? ` of ${active.mission.total}` : ""} · ${escapeHtml(active.mission.title)}</div>`
    : "";
  const statusText =
    active?.status === "queued"
      ? "Queued behind an earlier task"
      : active?.status === "verifying"
      ? "Checking the result"
      : active?.status === "local_working"
      ? "Working in the project"
      : "Reading the request";
  return `
    <div class="chat-thread">
      ${
        prompt
          ? `<div class="chat-turn chat-turn--user">
               <div class="chat-turn__head">
                 <span class="badge badge--accent">You</span>
                 ${active?.project_root ? `<span class="mono muted" style="font-size:0.78rem;">${escapeHtml(active.project_root)}</span>` : ""}
               </div>
               <div class="chat-turn__body">${escapeHtml(prompt)}</div>
             </div>`
          : ""
      }
      <div class="chat-turn chat-turn--assistant">
        <div class="chat-turn__head">
          <span class="badge badge--ok">Kodiak</span>
          <span class="muted">${statusText}</span>
        </div>
        ${missionLine}
        ${renderTurnActivity(active?.status !== "queued")}
        <div id="live-draft-host">${state.liveDraft ? liveDraftHtml() : ""}</div>
      </div>
    </div>
  `;
}

function renderComposer(task: TaskRecord | null): string {
  const cfg = state.config!;
  if (state.readOnlyHistorical) {
    return `
      <section class="composer-dock" aria-label="Saved conversation controls">
        <div class="composer-readonly">
          <span>This is a saved conversation. Return to the live workbench to send a new message.</span>
          <div class="row-inline">
            <button type="button" id="load-to-workbench-btn" class="btn btn--sm btn--accent">Load into composer</button>
            <button type="button" id="rerun-btn" class="btn btn--sm">Re-run</button>
            <button type="button" id="exit-readonly-btn" class="btn btn--sm btn--primary">Return to live</button>
          </div>
        </div>
      </section>
    `;
  }

  const isFollowUp = !!task;
  const busy = state.runningPipeline;
  const activeTask =
    busy ||
    state.queueItems.some(
      (i) =>
        i.status === "queued" ||
        i.status === "interpreting" ||
        i.status === "local_working" ||
        i.status === "verifying"
    );
  const noProject = cfg.whitelist.length === 0;
  const recipes =
    isFollowUp || busy || activeTask || !cfg.active_project ? [] : activeProjectRecipes();
  const idleProject = !isFollowUp && !busy && !activeTask && !noProject && !!cfg.active_project;
  const suggestion = idleProject ? state.nextStep : null;
  const suggestionStrip = suggestion
    ? `<div class="next-step-strip">
         <span class="next-step-strip__label">Suggested next step</span>
         <button type="button" class="next-step-chip" data-use-next-step="1" title="${escapeHtml(
           suggestion.prompt
         )}">${escapeHtml(suggestion.title)}</button>
         <span class="muted next-step-strip__source">from ${escapeHtml(suggestion.source)}</span>
         <button type="button" class="btn btn--sm next-step-strip__rescan" id="next-step-rescan-btn" title="Read the roadmap and TODO files again">Rescan</button>
       </div>`
    : "";
  const recipeStrip =
    isFollowUp || !cfg.active_project || busy || activeTask
      ? ""
      : `<div class="recipe-strip">
           <span class="recipe-strip__label">Recipes</span>
           ${recipes
             .slice(0, 6)
             .map(
               (r) =>
                 `<button type="button" class="recipe-chip" data-use-recipe="${escapeHtml(
                   r.id
                 )}" title="${escapeHtml(truncate(r.body, 200))}">${escapeHtml(r.title)}</button>`
             )
             .join("")}
           <button type="button" id="recipe-manage-btn" class="btn btn--sm recipe-strip__manage">${
             recipes.length ? "Edit recipes" : "+ Add recipe"
           }</button>
         </div>`;

  const projectPicker = isFollowUp
    ? `<span class="composer-project" title="${escapeHtml(cfg.active_project ?? "")}">${escapeHtml(cfg.active_project ?? "No project")}</span>`
    : `<label class="form-label" for="active-project-QuickSelect">Project</label>
       <select id="active-project-QuickSelect" class="form-select composer-project-select" ${busy ? "disabled" : ""}>
         ${cfg.whitelist.map((w) => `<option value="${escapeHtml(w.path)}" ${w.path === cfg.active_project ? "selected" : ""}>${escapeHtml(w.path)} [${escapeHtml(w.level)}]</option>`).join("")}
       </select>
       <button type="button" id="wb-new-project-btn" class="btn btn--sm" title="Add a project">New project</button>`;

  const input = isFollowUp
    ? `<textarea id="followup-prompt-input" class="form-textarea composer-textarea" rows="2" placeholder="Reply to Kodiak or ask for a change. Ctrl+Enter to send." ${busy || activeTask ? "disabled" : ""}>${escapeHtml(state.followupText)}</textarea>`
    : `<textarea id="task-prompt-input" class="form-textarea composer-textarea" rows="2" placeholder="Describe what you want changed. Use @ for memories. Ctrl+Enter to send." ${busy || noProject ? "disabled" : ""}>${escapeHtml(state.promptText)}</textarea>`;

  const sendButton = isFollowUp
    ? `<button type="button" id="continue-round-btn" class="btn btn--primary composer-send" data-task-id="${escapeHtml(task!.task_id)}" ${busy || activeTask ? "disabled" : ""}>${activeTask ? "Running..." : "Send"}</button>`
    : `<button type="button" id="run-pipeline-btn" class="btn btn--primary composer-send" ${busy || noProject ? "disabled" : ""}>${busy ? "Running..." : state.missionMode ? "Start mission" : cfg.dry_run ? "Run dry" : "Send"}</button>`;

  return `
    <section class="composer-dock" aria-label="Message composer">
      <div class="prompt-wrap">
        ${isFollowUp ? "" : renderMentionPicker()}
        ${suggestionStrip}
        ${recipeStrip}
        ${input}
      </div>
      <div class="composer-bar">
        <div class="composer-run-options">
          ${projectPicker}
          <label class="composer-toggle" title="Pause after planning so you can review the plan before tools run">
            <input type="checkbox" id="wb-pause-after-plan-toggle" ${cfg.pause_after_plan ?? true ? "checked" : ""} />
            Plan review
          </label>
          <label class="composer-toggle" title="Allow Kodiak to repair failed checks automatically">
            <input type="checkbox" id="wb-auto-repair-toggle" ${cfg.auto_repair_enabled ? "checked" : ""} />
            Auto-repair (${cfg.max_auto_repair_rounds ?? 2})
          </label>
          ${
            isFollowUp
              ? ""
              : `<label class="composer-toggle" title="Split this prompt into steps. Kodiak works through the roadmap or task list in the project, one step at a time, and stops when the steps are done or need you.">
                   <input type="checkbox" id="wb-mission-toggle" ${state.missionMode ? "checked" : ""} />
                   Run to the end
                 </label>
                 ${
                   state.missionMode
                     ? `<label class="composer-steps" title="Maximum number of steps for this mission">Steps
                          <input type="number" id="wb-mission-steps" class="composer-steps__input" min="1" max="20" value="${state.missionMaxSteps}" />
                        </label>`
                     : ""
                 }`
          }
          <span class="composer-model" title="Cloud planner, fast local indexer, and local coder">${escapeHtml(cfg.cloud_model)} / ${escapeHtml(cfg.fast_model)} / ${escapeHtml(cfg.coder_model)}</span>
        </div>
        <div class="composer-actions">
          ${isFollowUp ? `<button type="button" id="wb-new-task-btn" class="btn btn--sm">New task</button>` : ""}
          <button type="button" id="quick-new-memory-btn" class="btn btn--sm">Memory</button>
          ${activeTask ? `<button type="button" id="stop-active-task-btn" class="btn btn--sm btn--bad">Stop</button>` : ""}
          ${sendButton}
        </div>
      </div>
    </section>
  `;
}

/// Shown when undo stops because a file changed after the task wrote it.
function renderUndoConflictBanner(): string {
  const pending = state.undoConflicts;
  if (!pending || state.currentTask?.task_id !== pending.taskId) return "";
  const oneFile = !!pending.targetPath;
  const headline = oneFile
    ? `Revert stopped: ${pending.targetPath} changed after this task.`
    : `Undo stopped: ${pending.files.length} file${
        pending.files.length === 1 ? "" : "s"
      } changed after this task.`;
  const explain = oneFile
    ? "Kodiak found newer content in this file, or cannot prove it still matches what the task wrote. Reverting would erase that newer work."
    : "Kodiak found newer content in these files, or cannot prove they still match what the task wrote. Undo would erase that newer work.";
  const shown = pending.files
    .slice(0, 6)
    .map(
      (path) => `<li class="what-changed__file"><span class="what-changed__path">${escapeHtml(
        path
      )}</span></li>`
    )
    .join("");
  const more =
    pending.files.length > 6
      ? `<li class="what-changed__file"><span class="muted">and ${
          pending.files.length - 6
        } more file(s)</span></li>`
      : "";
  return `
    <div class="undo-conflict" role="alert">
      <div class="undo-conflict__text">
        <strong>${escapeHtml(headline)}</strong>
        <span>${escapeHtml(explain)}</span>
        <ul class="what-changed__files">${shown}${more}</ul>
      </div>
      <div class="row-inline">
        <button type="button" id="undo-cancel-btn" class="btn btn--sm">Keep newer work</button>
        <button type="button" class="btn btn--sm btn--bad undo-anyway-btn" data-task-id="${escapeHtml(
          pending.taskId
        )}" ${
          pending.targetPath ? `data-file-path="${escapeHtml(pending.targetPath)}"` : ""
        }>${oneFile ? "Revert anyway" : "Undo anyway"}</button>
      </div>
    </div>`;
}

/// Recipes are memories with the "recipe" tag. They are prompt text, not
/// reference knowledge, so the Memory views and the palette leave them out.
function isRecipeMemory(m: MemoryEntry): boolean {
  return (m.tags ?? []).some((t) => t.toLowerCase() === "recipe");
}

/// Asks the local model for a five-line recap of one task, or of the newest
/// tasks when `taskId` is null.
async function startCatchUp(taskId: string | null): Promise<void> {
  if (state.catchUpBusy) return;
  state.catchUpBusy = true;
  state.catchUp = null;
  state.uiBannerError = null;
  renderApp();
  try {
    const res = await invoke<CatchUpResult>("catch_me_up", { taskId });
    state.catchUp = { taskId, lines: res.lines.slice(0, 5), model: res.model };
  } catch (err) {
    // The bridge adds "Error: " to some messages. Keep the note short.
    const message = String(err).replace(/^Error:\s*/i, "");
    state.uiBannerError = `Could not make a recap. ${message}`;
    if (taskId) {
      state.taskActionNote = { taskId, text: `Could not make a recap. ${message}`, tone: "error" };
    }
  } finally {
    state.catchUpBusy = false;
    renderApp();
  }
}

/// Reads the roadmap and TODO files of the active project and offers one open
/// item as a button. One scan runs per project, until the user picks Rescan.
async function refreshNextStepSuggestion(force = false): Promise<void> {
  const project = state.config?.active_project ?? null;
  if (!project) {
    state.nextStep = null;
    state.nextStepProject = null;
    return;
  }
  if (!force && (state.nextStepProject === project || state.nextStepLoading)) return;
  state.nextStepProject = project;
  state.nextStepLoading = true;
  try {
    const suggestion = await invoke<NextStepSuggestion | null>("suggest_next_step", {
      projectRoot: project,
    });
    if (state.config?.active_project === project) state.nextStep = suggestion;
  } catch {
    if (state.config?.active_project === project) state.nextStep = null;
  } finally {
    state.nextStepLoading = false;
    renderApp();
  }
}

/// Recipes are memories with the "recipe" tag and the active project scope.
function activeProjectRecipes(): MemoryEntry[] {
  const project = state.config?.active_project;
  if (!project) return [];
  return state.memories
    .filter((m) => m.scope === `project:${project}` && m.tags.includes("recipe"))
    .sort((a, b) => a.title.localeCompare(b.title));
}

function openRecipesDialog(): void {
  state.paletteOpen = false;
  if (!state.config?.active_project) {
    state.uiBannerError = "Select a project before you add a recipe.";
    renderApp();
    return;
  }
  state.recipesOpen = true;
  state.recipeDraft = null;
  renderApp();
}

function renderRecipeDialog(): string {
  // The delete confirmation paints above this dialog, so hide the dialog while
  // the confirmation is open.
  if (!state.recipesOpen || state.pendingDeleteMemoryId) return "";
  const project = state.config?.active_project ?? "";
  const recipes = activeProjectRecipes();
  const draft = state.recipeDraft ?? { id: "", name: "", prompt: "" };
  return `
    <div class="modal-backdrop" id="recipe-backdrop">
      <div class="modal-box recipe-dialog" role="dialog" aria-modal="true" aria-labelledby="recipe-dialog-title">
        <div class="row-between">
          <h2 id="recipe-dialog-title" class="panel-title">Project recipes</h2>
          <button type="button" class="btn btn--sm" id="recipe-close-btn">Close</button>
        </div>
        <p class="muted" style="font-size:0.8rem;">Short prompts for ${escapeHtml(
          project.split("/").filter(Boolean).pop() ?? project
        )}. A click fills the prompt box. It does not send.</p>
        <div class="recipe-dialog__list">
          ${
            recipes.length
              ? recipes
                  .map(
                    (r) => `
            <div class="recipe-row">
              <div class="recipe-row__text">
                <strong>${escapeHtml(r.title)}</strong>
                <span class="muted">${escapeHtml(truncate(r.body, 90))}</span>
              </div>
              <div class="row-inline">
                <button type="button" class="btn btn--sm" data-edit-recipe="${escapeHtml(
                  r.id
                )}">Edit</button>
                <button type="button" class="btn btn--sm" data-remove-recipe="${escapeHtml(
                  r.id
                )}">Remove</button>
              </div>
            </div>`
                  )
                  .join("")
              : `<p class="muted" style="font-size:0.8rem;">No recipes yet. Add the first one below.</p>`
          }
        </div>
        <div class="recipe-dialog__form">
          <label class="form-label" for="recipe-name-input">Name</label>
          <input type="text" id="recipe-name-input" class="form-input" value="${escapeHtml(
            draft.name
          )}" placeholder="Run the tests" />
          <label class="form-label" for="recipe-prompt-input">Prompt</label>
          <textarea id="recipe-prompt-input" class="form-textarea" rows="3" placeholder="Run the test suite and fix failures. Do not change unrelated code.">${escapeHtml(
            draft.prompt
          )}</textarea>
          <div class="recipe-dialog__actions">
            <button type="button" class="btn btn--primary" id="recipe-save-btn">${
              draft.id ? "Save changes" : "Save recipe"
            }</button>
            <button type="button" class="btn" id="recipe-clear-btn">Clear</button>
          </div>
        </div>
      </div>
    </div>`;
}

/// Five plain lines from the local model: a recap of one task or the session.
function renderCatchUpCard(): string {
  const recap = state.catchUp;
  if (!recap) return "";
  const task = state.currentTask;
  if (recap.taskId && task?.task_id !== recap.taskId) return "";
  if (recap.taskId === null && task) return "";
  return `
    <section class="catch-up-card" aria-label="Catch me up">
      <div class="row-between">
        <div class="row-inline" style="gap:0.45rem; align-items:baseline;">
          <strong>Catch me up</strong>
          <span class="muted" style="font-size:0.75rem;">${escapeHtml(
            recap.taskId ? "This task" : "This session"
          )} · ${escapeHtml(recap.model)} (local)</span>
        </div>
        <button type="button" class="btn btn--sm" id="catch-up-close-btn">Close</button>
      </div>
      <ol class="catch-up-card__lines">
        ${recap.lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}
      </ol>
    </section>`;
}

function renderWorkbenchTab(): string {
  const cfg = state.config!;
  const task = state.currentTask;

  return `
    ${renderSetupChecklist()}
    ${renderUndoConflictBanner()}
    ${renderMissionStrip()}
    ${renderCatchUpCard()}
    ${
      task
        ? renderTaskResults(task)
        : hasQueuedOrRunningTask()
        ? renderPendingTurn()
        : `<section class="conversation-empty">
            <div class="conversation-empty__mark">Kodiak</div>
            <h2 class="conversation-empty__title">Start a conversation</h2>
            <p class="conversation-empty__text">Describe what you want changed. Kodiak plans in the cloud, runs tools locally, and asks before it writes.</p>
            ${
              cfg.whitelist.length > 0
                ? `<div class="conversation-empty__suggestions">
                     <button type="button" class="suggestion-chip" data-suggest="Review this project and suggest the highest-value improvement.">Review this project</button>
                     <button type="button" class="suggestion-chip" data-suggest="Find and fix the most important bug in this project.">Fix a bug</button>
                     <button type="button" class="suggestion-chip" data-suggest="Explain how this project is structured and where the main entry points are.">Explain the code</button>
                     ${
                       state.history.length > 0
                         ? `<button type="button" class="suggestion-chip" id="catch-up-session-btn" ${state.catchUpBusy ? "disabled" : ""}>${state.catchUpBusy ? "Reading..." : "Catch me up"}</button>`
                         : ""
                     }
                   </div>`
                : ""
            }
          </section>`
    }
    ${renderComposer(task)}
  `;
}

function journalTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(11, 16);
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

/// One journal entry as one plain sentence. This reads `journal.jsonl`; it does
/// not change it or add a second audit store.
function journalSentenceHtml(entry: JournalEntry): string {
  const time = `<time class="journal-time" datetime="${escapeHtml(
    entry.timestamp
  )}">${escapeHtml(journalTime(entry.timestamp))}</time>`;
  const pathHtml = entry.target_path
    ? `<code>${escapeHtml(truncate(entry.target_path, 90))}</code>`
    : "a file";
  const reason = escapeHtml(truncate(entry.reason?.trim() ?? "", 160));

  switch (entry.decision) {
    case "accepted":
      return `${time} You approved a change to ${pathHtml}.`;
    case "grant_auto_executed":
      return `${time} Kodiak applied a change to ${pathHtml} under the project grant.`;
    case "queued_for_approval":
      return `${time} Kodiak asked you to review a change to ${pathHtml}.`;
    case "denied": {
      const dotfile = entry.reason.match(/modifying dotfile '([^']+)' is prohibited/i);
      if (dotfile) {
        return `${time} The safety rule blocked ${pathHtml}. "${escapeHtml(
          dotfile[1]
        )}" is a protected dotfile.`;
      }
      if (/access to protected path/i.test(entry.reason)) {
        return `${time} The safety rule blocked ${pathHtml}. It is a protected system path.`;
      }
      return `${time} The safety rule blocked a change to ${pathHtml}.`;
    }
    case "rejected":
      return `${time} You rejected a change to ${pathHtml}.`;
    case "dry_run_suppressed":
      return `${time} Dry run: Kodiak did not write ${pathHtml}.`;
    case "request_granted":
      return `${time} You gave Kodiak access to ${pathHtml}.`;
    case "request_declined":
      return `${time} You declined access to ${pathHtml}.`;
    case "plan_approved":
      return `${time} You approved the plan.`;
    case "plan_discarded":
      return `${time} You discarded the plan.`;
    case "undo_applied":
      return `${time} You undid the changes from this task.`;
    case "history_deleted":
      return `${time} You deleted a task from history. Project files did not change.`;
    case "memory_deleted":
      return `${time} You deleted a memory entry.`;
    case "memory_cleaned":
      return `${time} Kodiak removed an expired memory entry.`;
    case "user_override":
      return `${time} You marked ${pathHtml} as your own file.`;
    case "cloud_probe":
      return `${time} Kodiak checked the cloud bridge.`;
    case "update_check":
      return `${time} Kodiak checked for a new version.`;
    case "update_downloaded":
      return `${time} Kodiak downloaded an update.`;
    case "verification_result": {
      const verdict = entry.reason.match(/verdict=([^,]+)/i)?.[1] ?? "done";
      return `${time} Kodiak checked the result: ${escapeHtml(verdict.trim())}.`;
    }
    case "stage_provider": {
      const provider = entry.reason.match(/provider=([^,\s]+)/)?.[1];
      const stage = entry.reason.match(/stage=([^,\s]+)/)?.[1];
      if (provider) {
        return `${time} Kodiak ${stage === "verify" ? "checked the result" : "planned this task"} with ${escapeHtml(
          provider
        )}.`;
      }
      return `${time} Kodiak chose a cloud provider.`;
    }
    case "cascade_attempt":
      return `${time} A cloud provider did not answer. Kodiak tried the next one.`;
    default: {
      const label = entry.decision.replace(/_/g, " ");
      return `${time} ${escapeHtml(label.charAt(0).toUpperCase() + label.slice(1))}${
        reason ? `: ${reason}` : ""
      }.`;
    }
  }
}

function renderJournalSentences(entries: JournalEntry[]): string {
  let lastDay = "";
  return entries
    .map((entry) => {
      const day = dayLabel(entry.timestamp);
      const dayHead = day !== lastDay ? `<li class="journal-day">${escapeHtml(day)}</li>` : "";
      lastDay = day;
      return `${dayHead}<li class="journal-sentence">${journalSentenceHtml(entry)}</li>`;
    })
    .join("");
}

function renderTaskJournalTrail(task: TaskRecord): string {
  const entries = state.journal.filter((j) => j.task_id === task.task_id);
  if (entries.length === 0) return "";
  return `
    <section class="journal-trail" aria-label="Task history">
      <div class="row-between">
        <h3 class="journal-trail__title">History</h3>
        <span class="muted" style="font-size:0.76rem;">${entries.length} recent entr${
    entries.length === 1 ? "y" : "ies"
  } from journal.jsonl</span>
      </div>
      <ol class="journal-list">${renderJournalSentences(entries)}</ol>
    </section>`;
}

// ---- Slice 2.1: Clipboard & Memory Bank Helpers ----
async function copyToClipboard(text: string, label: string = "Copied"): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    state.uiBannerInfo = `${label} to clipboard.`;
    renderApp();
  } catch (err) {
    state.uiBannerError = `Failed to copy: ${String(err)}`;
    renderApp();
  }
}

function taskAsMarkdown(task: TaskRecord): string {
  let md = `# Kodiak Task: ${taskTitle(task)}\n\n`;
  md += `- **Timestamp:** ${task.timestamp}\n`;
  md += `- **Project:** \`${task.project_dir}\`\n`;
  md += `- **Posture:** ${task.posture_summary}\n`;
  md += `- **Cloud Model:** ${task.cloud_model}\n\n`;
  md += `## 1. Task Prompt\n\n${task.prompt}\n\n`;

  if (task.plan) {
    md += `## 2. Cloud Plan\n\n**Goal:** ${task.plan.goal}\n`;
    md += `**Estimated Risk:** ${task.plan.estimated_risk}\n`;
    md += `**Files Involved:** ${task.plan.files_involved.join(", ") || "none"}\n`;
    if (task.plan.memories_used && task.plan.memories_used.length > 0) {
      md += `**Memories Used:** ${task.plan.memories_used.map((m) => "@" + m).join(", ")}\n`;
    }
    md += `\n### Plan Steps\n`;
    for (const s of task.plan.steps) {
      md += `\n#### Step #${s.id}: ${s.title}\n`;
      md += `- **Action:** ${s.action_class}\n`;
      md += `- **Route:** ${s.route_tool}\n`;
      md += `- **Target Path:** \`${s.target_path}\`\n`;
      md += `- **Instruction:** ${s.instruction}\n`;
      if (s.memories_used && s.memories_used.length > 0) {
        md += `- **Memories:** ${s.memories_used.map((m) => "@" + m).join(", ")}\n`;
      }
    }
    md += `\n`;
  }

  if (task.step_logs.length > 0) {
    md += `## 3. Local Model Routing & Execution Log\n\n`;
    for (const log of task.step_logs) {
      md += `### Step #${log.step_id}: ${log.title}\n`;
      md += `- **Tier/Model:** ${log.tier} (${log.model})\n`;
      md += `- **Route:** ${log.route_tool} (${log.action_class}) on \`${log.target_path}\`\n`;
      md += `- **Status:** ${log.status}\n`;
      if (log.warning_chip) {
        md += `- **Warning:** ${log.warning_chip}\n`;
      }
      if (log.memory_delivery_chip) {
        md += `- **Memory:** ${log.memory_delivery_chip}\n`;
      }
      md += `\n\`\`\`\n${log.summary}\n\`\`\`\n\n`;
    }
  }

  if (task.action_cards.length > 0) {
    md += `## 4. Approval Queue & Action Audit Cards\n\n`;
    for (const card of task.action_cards) {
      md += `### Step #${card.step_id}: ${card.title}\n`;
      md += `- **Action:** ${card.action_class}\n`;
      md += `- **Target Path:** \`${card.target_path}\`\n`;
      md += `- **Grant Level:** ${card.grant_level}\n`;
      md += `- **Status:** ${card.status}\n`;
      md += `- **Decision Reason:** ${card.decision_reason}\n`;
      if (card.warning_chip) {
        md += `- **Warning:** ${card.warning_chip}\n`;
      }
      if (card.memory_delivery_chip) {
        md += `- **Memory:** ${card.memory_delivery_chip}\n`;
      }
      md += `\n`;
      if (card.diff_or_command.startsWith("---") || card.diff_or_command.includes("\n+++")) {
        md += `\`\`\`diff\n${card.diff_or_command}\n\`\`\`\n\n`;
      } else {
        md += `\`\`\`bash\n${card.diff_or_command}\n\`\`\`\n\n`;
      }
      if (card.execution_output) {
        md += `**Execution Output:**\n\n\`\`\`\n${card.execution_output}\n\`\`\`\n\n`;
      }
    }
  }

  if (task.verification) {
    md += `## 5. Cloud Verification Verdict\n\n`;
    md += `**Verdict:** ${task.verification.verdict.toUpperCase()}\n\n`;
    md += `${task.verification.rationale}\n\n`;
  }

  return md;
}

function renderMentionPicker(): string {
  if (state.mentionQuery === null) return "";
  const q = state.mentionQuery.toLowerCase();
  const filtered = state.memories.filter((m) => {
    if (isRecipeMemory(m)) return false;
    // Project scope check
    if (m.scope.startsWith("project:") && state.config?.active_project) {
      const proj = m.scope.slice(8).trim().toLowerCase();
      if (!state.config.active_project.toLowerCase().includes(proj)) return false;
    }
    return m.id.toLowerCase().includes(q) || m.title.toLowerCase().includes(q) || m.tags.some((t) => t.toLowerCase().includes(q));
  });

  if (filtered.length === 0) {
    return `<div class="mention-picker"><div class="mention-item muted">No matching memories</div></div>`;
  }

  return `
    <div class="mention-picker" id="mention-picker">
      ${filtered
        .map(
          (m) => `
        <button type="button" class="mention-item" data-pick-mention="${escapeHtml(m.id)}">
          <span class="mention-item__title">@${escapeHtml(m.id)} (${escapeHtml(m.title)})</span>
          <span class="mention-item__tags">${m.cloud_share ? "cloud" : "local"} ${escapeHtml(m.tags.join(","))}</span>
        </button>`
        )
        .join("")}
    </div>`;
}

function sideMemoryItem(m: MemoryEntry): string {
  const cloudIcon = m.cloud_share ? `<span class="badge badge--neutral" style="font-size:0.65rem;">cloud</span>` : `<span class="badge badge--neutral" style="font-size:0.65rem;">local</span>`;
  const warnIcon = m.warning ? `<span title="${escapeHtml(m.warning)}" class="badge badge--warn" style="font-size:0.65rem;">WARN</span>` : "";
  const tagChips = m.tags.slice(0, 2).map((t) => `<span class="badge badge--neutral" style="font-size:0.65rem; padding:0 0.25rem;">${escapeHtml(t)}</span>`).join("");
  return `
    <div class="side-item" data-view-memory="${escapeHtml(m.id)}" title="${escapeHtml(m.title)} (@${escapeHtml(m.id)})" role="button" tabindex="0">
      <span class="side-item__label">${escapeHtml(truncate(m.title, 40))}</span>
      ${tagChips}
      ${warnIcon}
      ${cloudIcon}
      <button type="button" class="side-icon-btn" data-edit-memory="${escapeHtml(m.id)}" title="Edit memory">Edit</button>
      <button type="button" class="side-icon-btn" data-delete-memory="${escapeHtml(m.id)}" title="Delete memory">Del</button>
    </div>`;
}

// ---- Slice 2: Sidebar (Projects + Tasks) ----
function taskTitle(rec: TaskRecord): string {
  return (rec.title && rec.title.trim()) || rec.plan?.goal || rec.prompt;
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(today) - startOf(d)) / 86400000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function sideTaskItem(rec: TaskRecord): string {
  const title = taskTitle(rec);
  const active = state.readOnlyHistorical && state.currentTask?.task_id === rec.task_id;
  return `
    <div class="side-item ${active ? "is-active" : ""}" data-open-task="${escapeHtml(rec.task_id)}" title="${escapeHtml(title)}" role="button" tabindex="0">
      <span class="side-item__label">${escapeHtml(truncate(title, 55))}</span>
      <button type="button" class="side-icon-btn btn-view-run-log" data-task-id="${escapeHtml(rec.task_id)}" title="View diagnostic run log"></button>
      <button type="button" class="side-icon-btn ${rec.starred ? "is-on" : ""}" data-star-task="${escapeHtml(rec.task_id)}" title="${rec.starred ? "Unstar" : "Star"}">${rec.starred ? "Starred" : "Star"}</button>
      <button type="button" class="side-icon-btn" data-delete-task="${escapeHtml(rec.task_id)}" title="Delete history record">Del</button>
    </div>`;
}

function renderSidebar(): string {
  if (state.sidebarCollapsed) {
    return `<aside class="sidebar is-collapsed"><div class="sidebar__top"><button type="button" class="side-icon-btn" id="sidebar-toggle-btn" title="Expand sidebar">»</button></div></aside>`;
  }
  const cfg = state.config;
  const exclusion = new Set(cfg?.exclusion_list ?? []);
  const renderProjectButton = (w: WhitelistEntry) => {
    const name = w.path.split("/").filter(Boolean).pop() ?? w.path;
    const isActive = cfg?.active_project === w.path;
    return `<button type="button" class="side-item ${isActive ? "is-active" : ""}" data-select-project="${escapeHtml(w.path)}" title="${escapeHtml(w.path)} (Right-click to exclude)">
      <span class="side-item__label" style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1;">${escapeHtml(name)}</span>
      <span class="badge badge--neutral" style="font-size:0.65rem; flex-shrink:0;">${escapeHtml(w.level)}</span>
    </button>`;
  };

  const q = (state.projectSearchQuery || "").trim().toLowerCase();
  const allNonExcluded = (cfg?.whitelist ?? []).filter((w) => {
    const name = w.path.split("/").filter(Boolean).pop() ?? w.path;
    return !exclusion.has(w.path) && !exclusion.has(name);
  });
  const visibleWhitelist = allNonExcluded.filter((w) => {
    if (!q) return true;
    const name = w.path.split("/").filter(Boolean).pop() ?? w.path;
    return name.toLowerCase().includes(q) || w.path.toLowerCase().includes(q);
  });
  const projectCountBadge = q
    ? `${visibleWhitelist.length}/${allNonExcluded.length}`
    : `${allNonExcluded.length}`;
  const projectCountTooltip = q
    ? `${visibleWhitelist.length} matching out of ${allNonExcluded.length} projects`
    : `${allNonExcluded.length} whitelisted projects`;

  const allProjectsHtml = visibleWhitelist.length > 0
    ? visibleWhitelist.map(renderProjectButton).join("")
    : q
    ? `<p class="muted" style="font-size:0.75rem; padding-inline-start:0.35rem; margin:0.35rem 0;">No projects match "${escapeHtml(state.projectSearchQuery)}".</p>`
    : `<p class="muted" style="font-size:0.75rem; padding-inline-start:0.35rem; margin:0.2rem 0;">(No projects in view)</p>`;
  const activeEntry = (cfg?.whitelist ?? []).find((w) => w.path === cfg?.active_project);
  const collapsedProjectHtml = activeEntry
    ? renderProjectButton(activeEntry)
    : `<p class="muted" style="font-size:0.75rem; padding-inline-start:0.35rem; margin:0.2rem 0;">(No active project)</p>`;

  // Visible memories based on active project scope
  const activeProj = cfg?.active_project?.toLowerCase() ?? "";
  const visibleMemories = state.memories.filter((m) => {
    if (isRecipeMemory(m)) return false;
    if (m.scope === "global" || !m.scope.startsWith("project:")) return true;
    const p = m.scope.slice(8).trim().toLowerCase();
    return activeProj.includes(p) || p.includes(activeProj);
  });

  const memoriesHtml =
    visibleMemories.length === 0
      ? `<p class="muted" style="font-size:0.78rem;">No memories match scope.</p>`
      : visibleMemories.map(sideMemoryItem).join("");

  const sorted = [...state.history].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  const deferredTasks = sorted.filter((r) => r.deferred);
  const nonDeferred = sorted.filter((r) => !r.deferred);
  const favs = nonDeferred.filter((r) => r.starred);
  const groups = new Map<string, TaskRecord[]>();
  for (const r of nonDeferred.filter((x) => !x.starred)) {
    const k = dayLabel(r.timestamp);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  const tasksHtml =
    nonDeferred.length === 0
      ? `<p class="muted" style="font-size:0.78rem;">No tasks yet.</p>`
      : `${favs.length ? `<div><h4 class="sidebar__heading">Favorites</h4>${favs.map(sideTaskItem).join("")}</div>` : ""}
         ${[...groups.entries()]
           .map(([k, recs]) => `<div><h4 class="sidebar__heading">${escapeHtml(k)}</h4>${recs.map(sideTaskItem).join("")}</div>`)
           .join("")}`;

  const deferredHtml =
    deferredTasks.length === 0
      ? ""
      : `<div>
          <div class="row-between" style="margin-block-end:0.25rem;">
            <h3 class="sidebar__heading" style="margin:0;">Deferred <span class="badge badge--warn">${deferredTasks.length}</span></h3>
          </div>
          <div class="queue-grid" style="gap:0.4rem;">
            ${deferredTasks
              .map((rec) => {
                const title = rec.title?.trim() || rec.prompt.trim() || rec.task_id;
                return `
                  <div class="side-item side-item--deferred" style="display:flex; flex-direction:column; gap:0.35rem; padding:0.45rem 0.6rem; border:1px solid var(--status-warn); border-radius:var(--wiki-radius-sm); margin-bottom:0.25rem; background:var(--wiki-surface);">
                    <div class="row-between" style="width:100%;">
                      <span class="side-item__label" style="font-weight:600; cursor:pointer;" data-select-task="${escapeHtml(rec.task_id)}" title="${escapeHtml(rec.prompt)}">
                        ${escapeHtml(truncate(title, 36))}
                      </span>
                      <button type="button" class="btn btn--sm btn--primary btn-resume-deferred" data-task-id="${escapeHtml(rec.task_id)}" title="Validate cloud health and resume parked stage" ${state.runningPipeline ? "disabled" : ""}>
                        Resume
                      </button>
                    </div>
                    <div class="row-between" style="width:100%; font-size:0.72rem;">
                      <span class="badge badge--warn" style="font-size:0.68rem;">Waiting for cloud availability</span>
                      <span class="mono muted">Stage: ${escapeHtml(rec.deferred_stage || "interpret")}</span>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>`;

  return `
    <aside class="sidebar">
      <div class="sidebar__top">
        <button type="button" class="side-icon-btn" id="sidebar-toggle-btn" title="Collapse sidebar">«</button>
      </div>
      <div class="sidebar__scroll">
        <div>
          <div class="row-between" style="cursor:pointer; margin-block-end:0.25rem; user-select:none; padding-inline-end:0.2rem;" id="sidebar-projects-toggle" title="Click to collapse/expand projects">
            <div class="row-inline" style="gap:0.4rem; align-items:center;">
              <span class="mono muted" style="font-size:0.75rem; width:0.85rem; display:inline-block; text-align:center;">${state.sidebarProjectsCollapsed ? "▶" : "▼"}</span>
              <h3 class="sidebar__heading" style="margin:0;">Projects</h3>
            </div>
            <div class="row-inline" style="align-items:center; gap:0.25rem;">
              <span class="badge badge--neutral" style="font-size:0.65rem;" title="${escapeHtml(projectCountTooltip)}">${projectCountBadge}</span>
              <button type="button" class="side-icon-btn ${state.rescanningProjects ? "is-spinning" : ""}" id="rescan-projects-btn" title="Rescan projects directory" ${state.rescanningProjects ? "disabled" : ""} onclick="event.stopPropagation();">↻</button>
              <button type="button" class="side-icon-btn" id="new-project-btn" title="New Folder or Project">+</button>
            </div>
          </div>
          ${
            state.sidebarProjectsCollapsed
              ? collapsedProjectHtml
              : `
                <div class="sidebar-search-box" style="margin: 0.15rem 0 0.45rem 0;">
                  <span class="sidebar-search-icon">Search:</span>
                  <input
                    type="text"
                    id="sidebar-project-search"
                    class="sidebar-search-input"
                    placeholder="Search projects..."
                    value="${escapeHtml(state.projectSearchQuery || "")}"
                    autocomplete="off"
                    spellcheck="false"
                    title="Filter projects by name or directory path"
                  />
                  ${
                    state.projectSearchQuery
                      ? `<button type="button" class="sidebar-search-clear" id="sidebar-project-search-clear" title="Clear search">Clear</button>`
                      : ""
                  }
                </div>
                ${allProjectsHtml || `<p class="muted" style="font-size:0.78rem;">None whitelisted.</p>`}
              `
          }
        </div>

        <div>
          <div class="row-between" style="cursor:pointer; margin-block-end:0.25rem; user-select:none; padding-inline-end:0.2rem;" id="sidebar-memories-toggle" title="Click to collapse/expand memories">
            <div class="row-inline" style="gap:0.4rem; align-items:center;">
              <span class="mono muted" style="font-size:0.75rem; width:0.85rem; display:inline-block; text-align:center;">${state.sidebarMemoriesCollapsed ? "▶" : "▼"}</span>
              <h3 class="sidebar__heading" style="margin:0;">Memories</h3>
            </div>
            <div class="row-inline" style="align-items:center; gap:0.25rem;">
              <span class="badge badge--neutral" style="font-size:0.65rem;">${visibleMemories.length}</span>
              <button type="button" class="side-icon-btn" id="refresh-memories-btn" title="Rescan memories from disk" onclick="event.stopPropagation();">↻</button>
              <button type="button" class="side-icon-btn" id="add-memory-btn" title="New Memory" onclick="event.stopPropagation();">+</button>
            </div>
          </div>
          ${state.sidebarMemoriesCollapsed ? "" : memoriesHtml}
        </div>

        ${deferredHtml}

        <div>
          <div class="row-between" style="cursor:pointer; margin-block-end:0.25rem; user-select:none; padding-inline-end:0.2rem;" id="sidebar-tasks-toggle" title="Click to collapse/expand tasks">
            <div class="row-inline" style="gap:0.4rem; align-items:center;">
              <span class="mono muted" style="font-size:0.75rem; width:0.85rem; display:inline-block; text-align:center;">${state.sidebarTasksCollapsed ? "▶" : "▼"}</span>
              <h3 class="sidebar__heading" style="margin:0;">Tasks</h3>
            </div>
            <span class="badge badge--neutral" style="font-size:0.65rem;">${nonDeferred.length}</span>
          </div>
          ${state.sidebarTasksCollapsed ? "" : tasksHtml}
        </div>
      </div>
    </aside>

    ${renderDeleteTaskModal()}
    ${renderDeleteMemoryModal()}
    ${renderMemoryViewModal()}
    ${renderMemoryEditModal()}
    ${renderRecipeDialog()}
    ${renderWikiAiModal()}
  `;
}

function renderDeleteTaskModal(): string {
  if (!state.pendingDeleteId) return "";
  return `
    <div class="modal-backdrop"><div class="modal-box" role="dialog" aria-modal="true">
      <strong>Delete this task from history?</strong>
      <span class="muted">Only the history record is removed (and logged to the journal). Project files are never touched.</span>
      <div class="row-inline">
        <button type="button" class="btn btn--sm" id="delete-cancel-btn">Cancel</button>
        <button type="button" class="btn btn--sm btn--primary" id="delete-confirm-btn">Delete</button>
      </div>
    </div></div>`;
}

function renderDeleteMemoryModal(): string {
  if (!state.pendingDeleteMemoryId) return "";
  return `
    <div class="modal-backdrop"><div class="modal-box" role="dialog" aria-modal="true">
      <strong>Delete memory @${escapeHtml(state.pendingDeleteMemoryId)}?</strong>
      <span class="muted">The markdown file in ~/.local/share/kodiak/memory/ will be removed. Project files and task history are never touched.</span>
      <div class="row-inline">
        <button type="button" class="btn btn--sm" id="delete-mem-cancel-btn">Cancel</button>
        <button type="button" class="btn btn--sm btn--primary" id="delete-mem-confirm-btn">Delete</button>
      </div>
    </div></div>`;
}

function renderMemoryViewModal(): string {
  if (!state.activeMemoryModal || state.isEditingMemory) return "";
  const m = state.activeMemoryModal;
  return `
    <div class="modal-backdrop"><div class="modal-box" style="max-inline-size:38rem; inline-size:90%;" role="dialog" aria-modal="true">
      <div class="row-between">
        <div class="row-inline">
          <strong>${escapeHtml(m.title)}</strong>
          <span class="mono muted">@${escapeHtml(m.id)}</span>
        </div>
        <div class="row-inline">
          <span class="badge ${m.cloud_share ? "badge--ok" : "badge--neutral"}">${m.cloud_share ? "cloud_share: yes" : "local-only"}</span>
          <span class="badge badge--neutral">${escapeHtml(m.scope)}</span>
          <button type="button" class="copy-btn-inline" data-copy-text="${escapeHtml(m.body)}" data-copy-label="Memory body">Copy</button>
          <button type="button" class="side-icon-btn" id="view-mem-edit-btn" title="Edit">Edit</button>
          <button type="button" class="side-icon-btn" id="view-mem-close-btn" title="Close">Close</button>
        </div>
      </div>
      ${m.warning ? `<div class="badge badge--warn" style="display:block;">${escapeHtml(m.warning)}</div>` : ""}
      <div class="diff-view" style="max-block-size:24rem; overflow-y:auto; white-space:pre-wrap;">${escapeHtml(m.body)}</div>
      <div class="row-between muted" style="font-size:0.75rem;">
        <span>Tags: ${escapeHtml(m.tags.join(", ") || "none")}</span>
        <span>Updated: ${escapeHtml(m.updated)}</span>
      </div>
    </div></div>`;
}

function renderMemoryEditModal(): string {
  if (!state.activeMemoryModal || !state.isEditingMemory) return "";
  const m = state.activeMemoryModal;
  const isNew = !state.memories.some((x) => x.id === m.id);
  const cfg = state.config;

  return `
    <div class="modal-backdrop"><div class="modal-box" style="max-inline-size:42rem; inline-size:90%;" role="dialog" aria-modal="true">
      <div class="row-between">
        <strong>${isNew ? "New Memory" : `Edit Memory (@${escapeHtml(m.id)})`}</strong>
        <button type="button" class="side-icon-btn" id="edit-mem-close-btn" title="Cancel">Cancel</button>
      </div>

      <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.6rem;">
        <div class="form-field">
          <label class="form-label" for="mem-edit-title">Title</label>
          <input type="text" id="mem-edit-title" class="form-input" value="${escapeHtml(m.title)}" placeholder="e.g. Frank base specs" />
        </div>
        <div class="form-field">
          <label class="form-label" for="mem-edit-id">Identifier / Slug</label>
          <input type="text" id="mem-edit-id" class="form-input" value="${escapeHtml(m.id)}" ${!isNew ? "disabled" : ""} placeholder="frank-base-specs" />
        </div>
      </div>

      <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.6rem;">
        <div class="form-field">
          <label class="form-label" for="mem-edit-tags">Tags (comma-separated)</label>
          <input type="text" id="mem-edit-tags" class="form-input" value="${escapeHtml(m.tags.join(", "))}" placeholder="hardware, frank, specs" />
        </div>
        <div class="form-field">
          <label class="form-label" for="mem-edit-scope">Scope</label>
          <select id="mem-edit-scope" class="form-select">
            <option value="global" ${m.scope === "global" ? "selected" : ""}>global (all projects)</option>
            ${(cfg?.whitelist ?? []).map((w) => `<option value="project:${escapeHtml(w.path)}" ${m.scope === `project:${w.path}` ? "selected" : ""}>project: ${escapeHtml(w.path)}</option>`).join("")}
          </select>
        </div>
      </div>

      <div class="row-between" style="padding:0.25rem 0;">
        <label class="row-inline" style="cursor:pointer;">
          <input type="checkbox" id="mem-edit-cloudshare" ${m.cloud_share ? "checked" : ""} />
          <span><strong>cloud_share: yes</strong> (Allow full text to be shared with cloud interpret/verify stages)</span>
        </label>
      </div>

      <div class="form-field">
        <label class="form-label" for="mem-edit-body">Markdown Body</label>
        <textarea id="mem-edit-body" class="form-textarea" style="min-block-size:12rem; font-family:var(--md-code-font-family);">${escapeHtml(m.body)}</textarea>
      </div>

      <div class="row-between">
        <button type="button" class="btn btn--sm" id="edit-mem-cancel-btn">Cancel</button>
        <button type="button" class="btn btn--sm btn--primary" id="edit-mem-save-btn">Save Memory</button>
      </div>
    </div></div>`;
}
function renderChoiceCard(task: TaskRecord): string {
  const hasAlt = (state.config?.alt_provider && state.config.alt_provider.length > 0) ?? false;
  const failedStage = task.failed_stage || "interpret";
  return `
    <div class="choice-card">
      <div class="row-between">
        <div class="row-inline">
          <span class="badge badge--warn">CLOUD QUOTA EXHAUSTED</span>
          <strong>Waiting for your decision on stage '${escapeHtml(failedStage)}'</strong>
        </div>
        <span class="mono muted" style="font-size:0.75rem;">${escapeHtml(task.stage_error ?? "")}</span>
      </div>
      <div class="choice-options-grid">
        <!-- Option 1: Defer -->
        <div class="choice-option-card">
          <div class="choice-option-card__action">
            <strong>Defer task</strong>
            <button type="button" class="btn btn--sm btn-choice-defer" data-task-id="${escapeHtml(task.task_id)}" ${state.runningPipeline ? "disabled" : ""}>
              Defer task
            </button>
          </div>
          <div class="choice-option-card__consequence">
            Parks task in defer queue with status "Waiting for cloud availability" until quota resets.
          </div>
        </div>

        <!-- Option 2: Local Interpret / Verify -->
        <div class="choice-option-card">
          <div class="choice-option-card__action">
            <strong>Continue with local ${escapeHtml(failedStage)}</strong>
            <button type="button" class="btn btn--sm btn-choice-local" data-task-id="${escapeHtml(task.task_id)}" ${state.runningPipeline ? "disabled" : ""}>
              Run local ${escapeHtml(failedStage)}
            </button>
          </div>
          <div class="choice-option-card__consequence">
            Re-runs failed stage locally via ${escapeHtml(state.config?.heavy_model || "qwen2.5-coder:14b")}. Local execution keeps files home — ${renderCharterChip(1, "Files stay home")}.
          </div>
        </div>

        <!-- Option 3: Alternate Provider -->
        <div class="choice-option-card">
          <div class="choice-option-card__action">
            <strong>Use alternate provider</strong>
            ${
              hasAlt
                ? `<button type="button" class="btn btn--sm btn--primary btn-choice-alt" data-task-id="${escapeHtml(task.task_id)}" ${state.runningPipeline ? "disabled" : ""}>
                    Use provider
                  </button>`
                : ""
            }
          </div>
          ${
            hasAlt
              ? `
                <div style="margin-top:0.25rem;">
                  <select id="choice-alt-provider-select" class="form-select form-select--sm">
                    ${(state.config?.alt_provider ?? [])
                      .map((p) => `<option value="${escapeHtml(p.name)}">${escapeHtml(p.name)} (${escapeHtml(p.model)})</option>`)
                      .join("")}
                  </select>
                </div>
                <div class="choice-consent-notice">
                  <strong>Privacy Notice:</strong> This sends your task text and plan context to a non-Proton service. Alternate providers do not inherit the privacy guarantee — see ${renderCharterChip(1, "Your files stay home")}.
                  <label style="display:flex; align-items:center; gap:0.5rem; margin-top:0.35rem; cursor:pointer;">
                    <input type="checkbox" id="choice-alt-consent-check" ${state.sessionAltConsent ? "checked" : ""}>
                    <span>I consent to sending task context to this provider for this session.</span>
                  </label>
                </div>
                <div class="choice-option-card__consequence">
                  Routes stage to selected non-Proton OpenAI-compatible endpoint. Consent required; logged in journal.
                </div>
              `
              : `
                <div class="choice-option-card__consequence muted">
                  No alternate providers configured. Click Settings → Cloud & Providers to add an OpenAI-compatible endpoint or read the setup guides.
                </div>
              `
          }
        </div>
      </div>
    </div>
  `;
}

function renderDeferredCard(task: TaskRecord): string {
  return `
    <div class="choice-card">
      <div class="row-between">
        <div class="row-inline">
          <span class="badge badge--warn">TASK DEFERRED</span>
          <strong>Waiting for cloud availability (stage: ${escapeHtml(task.deferred_stage || "interpret")})</strong>
        </div>
        <button type="button" class="btn btn--sm btn--primary btn-resume-deferred" data-task-id="${escapeHtml(task.task_id)}" ${state.runningPipeline ? "disabled" : ""}>
          Resume Task
        </button>
      </div>
      <p class="muted" style="margin:0; font-size:0.8rem;">
        Parked reason: ${escapeHtml(task.defer_reason || "Cloud quota exhausted")}. Resume re-validates cloud health first, then continues without re-executing completed work.
      </p>
    </div>
  `;
}

function renderResolvedChoiceCards(task: TaskRecord): string {
  if (!task.choice_cards || task.choice_cards.length === 0) return "";
  const resolved = task.choice_cards.filter((c) => c.status === "resolved");
  if (resolved.length === 0) return "";
  return resolved
    .map(
      (c) => `
        <div class="choice-card choice-card--resolved">
          <div class="row-between">
            <div class="row-inline">
              <span class="badge badge--neutral">CHOICE CARD</span>
              <strong>Cloud Failure Decision (${escapeHtml(c.stage)})</strong>
            </div>
            <span class="badge badge--ok">Resolved: ${escapeHtml(c.chosen_option || "unknown")}</span>
          </div>
          <p class="muted" style="margin:0; font-size:0.8rem;">
            Option chosen: <strong>${escapeHtml(c.chosen_option || "")}</strong>
            ${c.chosen_provider ? `via <code>${escapeHtml(c.chosen_provider)}</code>` : ""}
            ${c.chosen_at ? `at ${escapeHtml(c.chosen_at.slice(0, 19).replace("T", " "))}` : ""}
          </p>
        </div>`
    )
    .join("");
}

/// Pending cards that a file group can hold: writes and folder creates.
function isPendingWriteCard(card: ActionCard): boolean {
  if (card.status !== "pending_approval") return false;
  return (
    card.action_class === "create" ||
    card.action_class === "overwrite" ||
    card.action_class === "mkdir"
  );
}

/// Groups pending write cards per file and puts one approval button on each
/// file. Other cards stay in the normal list.
function renderActiveRoundCards(
  task: TaskRecord,
  cards: ActionCard[],
  planStepIds: Set<number>
): string {
  const groups = new Map<string, ActionCard[]>();
  const rest: ActionCard[] = [];
  for (const card of cards) {
    const path = (card.target_path ?? "").trim();
    if (isPendingWriteCard(card) && path && path !== ".") {
      const list = groups.get(path) ?? [];
      list.push(card);
      groups.set(path, list);
    } else {
      rest.push(card);
    }
  }

  const parts: string[] = [];
  // One task-level button, but only when more than one file waits. The count
  // comes from the same Rust groups as the per-file buttons.
  if (groups.size > 1) {
    const taskSafeCount = [...groups.keys()].reduce((sum, path) => {
      const safeIds = state.fileApprovalGroups.find(
        (g) => g.task_id === task.task_id && g.target_path === path
      )?.safe_card_ids;
      return sum + (safeIds?.length ?? 0);
    }, 0);
    parts.push(`<div class="file-group-toolbar">
        <span class="muted">${groups.size} files await approval</span>
        <button type="button" class="btn btn--sm btn--ok approve-task-btn" data-task-id="${escapeHtml(
          task.task_id
        )}" ${taskSafeCount === 0 ? "disabled" : ""}>Approve all safe changes (${taskSafeCount})</button>
      </div>`);
  }
  for (const [path, groupCards] of groups) {
    // The count comes from Rust, which also picks the cards the command applies.
    const safeIds = new Set(
      state.fileApprovalGroups.find((g) => g.task_id === task.task_id && g.target_path === path)
        ?.safe_card_ids ?? []
    );
    const safeCount = groupCards.filter((card) => safeIds.has(card.card_id)).length;
    const label =
      safeCount > 0
        ? `Approve all safe changes in this file (${safeCount})`
        : "No safe changes to approve";
    parts.push(`<section class="file-group">
        <div class="file-group__head">
          <span class="mono">${escapeHtml(path)}</span>
          <span class="badge badge--neutral">${groupCards.length} awaiting approval</span>
          <button type="button" class="btn btn--sm btn--ok approve-file-btn" data-task-id="${escapeHtml(
            task.task_id
          )}" data-file-path="${escapeHtml(path)}" ${safeCount === 0 ? "disabled" : ""}>${label}</button>
        </div>
        <div class="queue-grid">
          ${groupCards.map((card) => renderActionCardMarkup(task, card, planStepIds, true)).join("")}
        </div>
      </section>`);
  }
  if (rest.length > 0) {
    parts.push(
      `<div class="queue-grid">${rest
        .map((card) => renderActionCardMarkup(task, card, planStepIds, true))
        .join("")}</div>`
    );
  }
  return parts.join("");
}

function renderActionCardMarkup(
  task: TaskRecord,
  card: ActionCard,
  planStepIds: Set<number>,
  interactive: boolean
): string {
  const hasShellErr =
    card.action_class === "execute" &&
    !!card.execution_output &&
    /error(\[|:)|FAILED|Command exited with status [^0]|panicked at|Traceback/i.test(card.execution_output);

  return `
    <article class="${cardBorderClass(card.status, card.action_class)}">
      <button type="button" class="copy-btn-corner" data-copy-text="${escapeHtml(
        card.diff_or_command.startsWith("---") || card.diff_or_command.includes("\n+++")
          ? card.diff_or_command
          : `\`\`\`\n${card.diff_or_command}\n\`\`\``
      )}" data-copy-label="Diff / Command">Copy</button>
      <div class="row-between">
        <div class="row-inline">
          <span class="badge">Step #${card.step_id}</span>
          <strong>${escapeHtml(card.title)}</strong>
          <span class="badge badge--neutral">${escapeHtml(card.action_class)}</span>
          ${card.request_kind ? `<span class="badge badge--accent">${escapeHtml(card.request_kind.toUpperCase())}</span>` : ""}
          ${
            card.target_path && card.target_path.trim().length > 0 && card.target_path !== "."
              ? `<span class="mono">${escapeHtml(card.target_path)}</span>`
              : ""
          }
        </div>
        ${cardStatusBadge(card)}
      </div>
      ${
        card.warning_chip
          ? `<div class="warning-row">
              <span class="chip-warning">${escapeHtml(card.warning_chip)}</span>
              ${
                interactive && card.warning_chip.includes("PIPELINE-GENERATED")
                  ? `<button type="button" class="btn-user-authored" data-project="${escapeHtml(
                      card.directory
                    )}" data-target="${escapeHtml(card.target_path)}">Mark as user-authored</button>`
                  : ""
              }
            </div>`
          : ""
      }
      ${
        card.memory_delivery_chip
          ? `<div class="memory-delivery-row">
              <span class="chip-memory">${escapeHtml(card.memory_delivery_chip)}</span>
            </div>`
          : ""
      }
      ${
        card.inconsistency_note
          ? `<div class="inconsistency-box">
              <strong>Safety Warning:</strong> ${escapeHtml(card.inconsistency_note)}
            </div>`
          : ""
      }
      ${
        card.question
          ? `<div class="request-field request-field--question" style="font-size:0.95rem; margin-block:0.35rem; color:var(--wiki-text);"><strong>Question:</strong> ${escapeHtml(card.question)}</div>`
          : ""
      }
      ${
        card.answer_format
          ? `<div class="request-field muted" style="font-size:0.8rem; margin-block-end:0.35rem;"><strong>Format:</strong> <code>${escapeHtml(card.answer_format)}</code></div>`
          : ""
      }
      ${
        card.justification
          ? `<div class="request-field"><strong>Justification:</strong> ${escapeHtml(card.justification)}</div>`
          : ""
      }
      ${
        card.consequences_of_decline
          ? `<div class="request-field"><strong>Consequences if declined:</strong> ${escapeHtml(card.consequences_of_decline)}</div>`
          : ""
      }
      ${
        card.user_provided_info
          ? `<div class="request-field request-field--provided"><strong>Provided Info:</strong> ${escapeHtml(card.user_provided_info)}</div>`
          : ""
      }
      ${(() => {
        const plain = plainBlockReason(card, state.config?.destructive_diff_threshold ?? 0.4);
        return plain
          ? `<div class="card-block-reason card-block-reason--${plain.kind}" title="${escapeHtml(
              card.decision_reason
            )}"><strong>${plain.kind === "blocked" ? "Blocked" : "Needs review"}:</strong> ${escapeHtml(
              plain.text
            )}</div>`
          : "";
      })()}
      <p class="muted" style="margin:0; font-size:0.8rem;">
        ${escapeHtml(card.decision_reason)}
      </p>
      ${
        card.diff_or_command && card.diff_or_command.trim().length > 0
          ? `<div class="diff-view">${renderDiffLines(card.diff_or_command)}</div>`
          : ""
      }
      ${
        card.execution_output
          ? `<div class="diff-view"><strong>Execution Output:</strong>\n${escapeHtml(
              card.execution_output
            )}</div>`
          : ""
      }
      ${
        !interactive
          ? ""
          : card.status === "pending_approval"
          ? card.action_class === "request" && card.request_kind === "information"
            ? `<div class="request-info-input-area" style="margin-block-start:0.5rem; display:flex; flex-direction:column; gap:0.4rem;">
                ${
                  card.suggested_default
                    ? `<div class="row-between" style="background:var(--wiki-bg-card); padding:0.4rem 0.6rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); font-size:0.82rem;">
                        <span><strong>Suggested:</strong> <code>${escapeHtml(card.suggested_default)}</code></span>
                        <button type="button" class="btn btn--sm use-suggestion-btn" data-card-id="${escapeHtml(card.card_id)}" data-suggestion="${escapeHtml(card.suggested_default)}">
                          Use suggestion
                        </button>
                      </div>`
                    : ""
                }
                <textarea
                  class="form-input request-info-textarea"
                  data-card-id="${escapeHtml(card.card_id)}"
                  placeholder="Enter requested information here..."
                  rows="2"
                  style="width:100%; font-family:var(--wiki-font-mono); font-size:0.82rem;"
                ></textarea>
                <div class="row-between">
                  <span class="muted" style="font-size:0.8rem;">Stays local; only concise excerpt sent to verify.</span>
                  <div class="row-inline">
                    <button type="button" class="btn btn--primary provide-resume-btn" data-task-id="${escapeHtml(task.task_id)}" data-card-id="${escapeHtml(card.card_id)}" ${state.runningPipeline ? "disabled" : ""}>
                      Provide &amp; Resume
                    </button>
                    <button type="button" class="btn btn--ok provide-info-btn" data-task-id="${escapeHtml(task.task_id)}" data-card-id="${escapeHtml(card.card_id)}">
                      Provide Only
                    </button>
                    <button type="button" class="btn btn--bad skip-info-btn" data-task-id="${escapeHtml(task.task_id)}" data-card-id="${escapeHtml(card.card_id)}">
                      Skip
                    </button>
                  </div>
                </div>
              </div>`
            : card.action_class === "request" && card.request_kind === "capability"
            ? `<div class="row-between" style="margin-block-start:0.5rem;">
                <span class="muted" style="font-size:0.8rem;">Grants task-scoped access to external path. config.toml remains untouched.</span>
                <div class="row-inline">
                  <button type="button" class="btn btn--primary grant-resume-btn" data-task-id="${escapeHtml(task.task_id)}" data-card-id="${escapeHtml(card.card_id)}" ${state.runningPipeline ? "disabled" : ""}>
                    Grant &amp; Resume
                  </button>
                  <button type="button" class="btn btn--ok approve-card-btn" data-task-id="${escapeHtml(task.task_id)}" data-card-id="${escapeHtml(card.card_id)}">
                    Grant (Task-Scoped)
                  </button>
                  <button type="button" class="btn btn--bad reject-card-btn" data-task-id="${escapeHtml(task.task_id)}" data-card-id="${escapeHtml(card.card_id)}">
                    Decline
                  </button>
                </div>
              </div>`
            : `<div class="row-between" style="margin-block-start:0.25rem; flex-wrap:wrap; gap:0.45rem;">
                <div class="row-inline" style="flex:1 1 320px;">
                  <input type="text" class="form-input reject-reason-input step-feedback-input" data-card-id="${escapeHtml(card.card_id)}" data-step-id="${card.step_id}" placeholder="Feedback for revision or reason for rejection..." style="flex:1;" />
                </div>
                <div class="row-inline">
                  ${
                    planStepIds.has(card.step_id)
                      ? `<button type="button" class="btn btn--sm revise-step-btn" data-task-id="${escapeHtml(task.task_id)}" data-step-id="${card.step_id}" data-card-id="${escapeHtml(card.card_id)}" ${state.runningPipeline ? "disabled" : ""}>Revise with Feedback</button>`
                      : ""
                  }
                  <button type="button" class="btn btn--ok approve-card-btn" data-task-id="${escapeHtml(task.task_id)}" data-card-id="${escapeHtml(card.card_id)}">
                    Approve & Execute
                  </button>
                  <button type="button" class="btn btn--bad reject-card-btn" data-task-id="${escapeHtml(task.task_id)}" data-card-id="${escapeHtml(card.card_id)}">
                    Reject
                  </button>
                </div>
              </div>`
          : planStepIds.has(card.step_id) || hasShellErr
          ? `<div class="step-retry-bar">
              ${
                planStepIds.has(card.step_id)
                  ? `<input type="text" class="form-input step-feedback-input" data-step-id="${card.step_id}" data-card-id="${escapeHtml(card.card_id)}" placeholder="Optional feedback to revise this step..." style="flex:1 1 240px;" />`
                  : `<span></span>`
              }
              <div class="row-inline" style="gap:0.4rem; flex-wrap:wrap;">
                ${
                  hasShellErr
                    ? `<button type="button" class="btn btn--sm btn--primary fix-card-errors-btn" data-task-id="${escapeHtml(task.task_id)}" data-card-id="${escapeHtml(card.card_id)}" ${state.runningPipeline ? "disabled" : ""}>Fix Errors in Next Round</button>`
                    : ""
                }
                ${
                  planStepIds.has(card.step_id)
                    ? `<button type="button" class="btn btn--sm retry-step-btn" data-task-id="${escapeHtml(task.task_id)}" data-step-id="${card.step_id}" ${state.runningPipeline ? "disabled" : ""}>Retry Step</button>
                       <button type="button" class="btn btn--sm revise-step-btn" data-task-id="${escapeHtml(task.task_id)}" data-step-id="${card.step_id}" data-card-id="${escapeHtml(card.card_id)}" ${state.runningPipeline ? "disabled" : ""}>Revise with Feedback</button>`
                    : ""
                }
              </div>
            </div>`
          : ""
      }
    </article>
  `;
}

function formatTriggerLabel(trigger: string): string {
  switch (trigger) {
    case "initial":
      return "Initial Prompt";
    case "user_followup":
      return "Follow-Up";
    case "plan_revision":
      return "Plan Revision";
    case "auto_repair":
      return "Auto-Repair";
    case "discovery_followup":
      return "Discovery -> Implementation";
    case "reinterpret":
      return "Re-plan";
    case "reexecute":
      return "Re-execute";
    case "reverify":
      return "Re-verify";
    case "request_resume":
      return "Resumed with Info";
    case "step_retry":
      return "Step Retry";
    default:
      return trigger;
  }
}

interface ConversationTurnData {
  round_number: number;
  timestamp: string;
  trigger: string;
  user_text: string | null;
  plan: TaskPlan | null;
  step_logs: StepExecutionLog[];
  action_cards: ActionCard[];
  verification: VerificationResult | null;
  failed_stage: string | null;
  stage_error: string | null;
}

function renderConversationTurn(
  task: TaskRecord,
  turn: ConversationTurnData,
  isActiveRound: boolean,
  isQuota: boolean,
  planStepIds: Set<number>
): string {
  const showPlanGate = isActiveRound && !!task.awaiting_plan_approval && !!turn.plan;
  const hasResponse = !!(turn.verification?.response && turn.verification.response.trim().length > 0);
  const openLogsByDefault =
    isActiveRound && !hasResponse && !(turn.failed_stage === "interpret" && !turn.plan);
  const openPlanByDefault = !isActiveRound ? false : turn.step_logs.length === 0;

  return `
    <div class="chat-turn chat-turn--user">
      <div class="row-between" style="gap:0.5rem;">
        <div class="row-inline" style="gap:0.45rem; flex-wrap:wrap;">
          <span class="badge badge--accent">You</span>
          <span class="badge">Round ${turn.round_number}</span>
          <span class="badge badge--neutral">${escapeHtml(formatTriggerLabel(turn.trigger))}</span>
          ${
            turn.round_number === 1
              ? `<span class="mono muted" style="font-size:0.78rem;">${escapeHtml(task.project_dir)}</span>`
              : ""
          }
          <span class="muted" style="font-size:0.76rem;">${escapeHtml(turn.timestamp.slice(0, 19).replace("T", " "))}</span>
        </div>
        ${
          turn.round_number === 1
            ? `<button type="button" class="btn btn--sm copy-prompt-to-input-btn" data-prompt="${escapeHtml(task.prompt)}" title="Start a new task with this prompt">
                New task from prompt
              </button>`
            : ""
        }
      </div>
      ${
        turn.user_text
          ? `<div style="white-space:pre-wrap; font-size:0.92rem;">${escapeHtml(turn.user_text)}</div>`
          : `<div class="muted" style="font-size:0.84rem;">Triggered ${escapeHtml(formatTriggerLabel(turn.trigger))}</div>`
      }
    </div>

    <div class="chat-turn chat-turn--assistant">
      <div class="row-between" style="gap:0.5rem;">
        <div class="row-inline" style="gap:0.45rem; flex-wrap:wrap;">
          <span class="badge badge--ok">Kodiak</span>
          <span class="badge badge--neutral">Round ${turn.round_number}</span>
          ${
            isActiveRound && task.local_grade_plan
              ? `<span class="badge badge--warn" title="Planned via local model during cloud unavailability">LOCAL-GRADE PLANNING (${renderCharterChip(5, "Local first")})</span>`
              : ""
          }
          ${
            isActiveRound && task.provider_interpret && !task.local_grade_plan && task.provider_interpret !== task.cloud_model
              ? `<span class="badge badge--neutral">Plan: ${escapeHtml(task.provider_interpret)}</span>`
              : ""
          }
          ${
            isActiveRound && task.provider_verify && !task.local_grade_verify && task.provider_verify !== task.cloud_model
              ? `<span class="badge badge--neutral">Verify: ${escapeHtml(task.provider_verify)}</span>`
              : ""
          }
        </div>
      </div>
      ${isActiveRound && !state.readOnlyHistorical ? renderTurnActivity(taskIsRunning() && !task.awaiting_plan_approval) : ""}
      ${isActiveRound && !state.readOnlyHistorical ? `<div id="live-draft-host">${state.liveDraft ? liveDraftHtml() : ""}</div>` : ""}

      ${
        isActiveRound && task.paused_at_step_id != null
          ? `<div class="paused-banner">
              <div>
                <strong>Execution paused at Step #${task.paused_at_step_id}:</strong>
                <span>${escapeHtml(task.pause_reason ?? "Answer or grant the pending REQUEST card below, then resume.")}</span>
              </div>
              <div class="row-inline" style="gap:0.45rem;">
                <button type="button" id="resume-paused-btn" class="btn btn--sm btn--primary" data-task-id="${escapeHtml(task.task_id)}" ${state.runningPipeline ? "disabled" : ""}>
                  Resume Task
                </button>
                <button type="button" id="replan-paused-btn" class="btn btn--sm" data-task-id="${escapeHtml(task.task_id)}" ${state.runningPipeline ? "disabled" : ""}>
                  Re-plan with Info
                </button>
              </div>
            </div>`
          : ""
      }

      ${isActiveRound && task.deferred ? renderDeferredCard(task) : ""}
      ${isActiveRound ? renderResolvedChoiceCards(task) : ""}
      ${
        isActiveRound && turn.failed_stage && isQuota && !task.deferred
          ? renderChoiceCard(task)
          : turn.failed_stage && (!isActiveRound || !task.deferred)
          ? `<div class="stage-alert">
              <div>
                <strong>Stage '${escapeHtml(turn.failed_stage)}' failed:</strong>
                <span>${escapeHtml(turn.stage_error ?? "Unknown error")}</span>
              </div>
              ${
                isActiveRound
                  ? `<div class="row-inline" style="gap:0.5rem;">
                      ${
                        (turn.stage_error ?? "").includes("Cloud Lumo Bridge")
                          ? `<button type="button" id="stage-reauth-lumo-btn" class="btn btn--sm">Re-auth Lumo</button>`
                          : ""
                      }
                      <button type="button" id="retry-stage-btn" data-task-id="${escapeHtml(task.task_id)}" class="btn btn--primary btn--sm" ${state.runningPipeline ? "disabled" : ""}>
                        Retry Stage '${escapeHtml(turn.failed_stage)}' Only
                      </button>
                    </div>`
                  : ""
              }
            </div>`
          : ""
      }

      ${
        showPlanGate && turn.plan
          ? `<div class="plan-gate-card">
              <div class="row-between" style="gap:0.5rem; flex-wrap:wrap;">
                <div class="row-inline" style="gap:0.45rem; flex-wrap:wrap;">
                  <strong>Plan Ready for Review</strong>
                  <span class="${riskBadgeClass(turn.plan.estimated_risk)}">Risk: ${escapeHtml(turn.plan.estimated_risk)}</span>
                  <span class="badge badge--neutral">Files: ${escapeHtml(turn.plan.files_involved.join(", ") || "none")}</span>
                </div>
                <span class="muted" style="font-size:0.8rem;">Uncheck unwanted steps, revise with feedback, or approve to run on local Ollama.</span>
              </div>
              <p style="margin:0;"><strong>Goal:</strong> ${escapeHtml(turn.plan.goal)}</p>
              <div style="display:flex; flex-direction:column; gap:0.45rem;">
                ${turn.plan.steps
                  .map((s) => {
                    const isChecked = !state.uncheckedPlanSteps[s.id];
                    return `
                      <label class="plan-step-row" style="cursor:pointer;">
                        <div class="row-inline" style="align-items:flex-start; gap:0.55rem; flex:1;">
                          <input type="checkbox" class="plan-step-checkbox" data-step-id="${s.id}" ${isChecked ? "checked" : ""} />
                          <div style="display:flex; flex-direction:column; gap:0.2rem;">
                            <div class="row-inline" style="flex-wrap:wrap; gap:0.4rem;">
                              <span class="badge">#${s.id}</span>
                              <strong>${escapeHtml(s.title)}</strong>
                              ${
                                s.target_path && s.target_path.trim().length > 0 && s.target_path !== "."
                                  ? `<span class="mono muted">${escapeHtml(s.target_path)}</span>`
                                  : ""
                              }
                            </div>
                            <span class="muted" style="font-size:0.8rem;">${escapeHtml(s.instruction)}</span>
                          </div>
                        </div>
                        <div class="row-inline" style="flex-shrink:0; gap:0.35rem;">
                          <span class="badge badge--neutral">${escapeHtml(s.action_class)}</span>
                          <span class="badge">${escapeHtml(s.route_tool)}</span>
                        </div>
                      </label>
                    `;
                  })
                  .join("")}
              </div>
              <div class="row-between" style="gap:0.5rem; flex-wrap:wrap;">
                <input
                  type="text"
                  id="plan-revise-input"
                  class="form-input"
                  value="${escapeHtml(state.planReviseText)}"
                  placeholder="Tell Kodiak how to adjust this plan (e.g., use root mkdocs.yml, skip step 2)..."
                  style="flex:1 1 300px;"
                  ${state.runningPipeline ? "disabled" : ""}
                />
                <div class="row-inline" style="gap:0.45rem; flex-wrap:wrap;">
                  <button type="button" id="approve-plan-btn" class="btn btn--primary" data-task-id="${escapeHtml(task.task_id)}" ${state.runningPipeline ? "disabled" : ""}>
                    Approve &amp; Execute Plan
                  </button>
                  <button type="button" id="revise-plan-btn" class="btn btn--sm" data-task-id="${escapeHtml(task.task_id)}" ${state.runningPipeline ? "disabled" : ""}>
                    Revise Plan
                  </button>
                  <button type="button" id="discard-plan-btn" class="btn btn--sm btn--bad" data-task-id="${escapeHtml(task.task_id)}" ${state.runningPipeline ? "disabled" : ""}>
                    Discard Plan
                  </button>
                </div>
              </div>
            </div>`
          : turn.plan
          ? `<details class="turn-details" ${openPlanByDefault ? "open" : ""}>
              <summary>Plan (${turn.plan.steps.length} step${turn.plan.steps.length === 1 ? "" : "s"}, Risk: ${escapeHtml(turn.plan.estimated_risk)}) — ${escapeHtml(turn.plan.goal)}</summary>
              <div style="position:relative; display:flex; flex-direction:column; gap:0.45rem;">
                <div class="row-between">
                  <span class="badge badge--neutral">Files: ${escapeHtml(turn.plan.files_involved.join(", ") || "none")}</span>
                  <button type="button" class="copy-btn-inline" data-copy-text="${escapeHtml(
                    `Goal: ${turn.plan.goal}\nRisk: ${turn.plan.estimated_risk}\nFiles: ${turn.plan.files_involved.join(", ")}\n` +
                    turn.plan.steps.map((s) => `Step #${s.id} [${s.action_class} / ${s.route_tool}] on ${s.target_path}: ${s.instruction}`).join("\n")
                  )}" data-copy-label="Cloud Plan">Copy Plan</button>
                </div>
                ${turn.plan.steps
                  .map(
                    (s) => `
                    <div class="row-between" style="padding:0.4rem 0.65rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm);">
                      <div class="row-inline">
                        <span class="badge">#${s.id}</span>
                        <strong>${escapeHtml(s.title)}</strong>
                        ${
                          s.target_path && s.target_path.trim().length > 0 && s.target_path !== "."
                            ? `<span class="mono muted">${escapeHtml(s.target_path)}</span>`
                            : ""
                        }
                      </div>
                      <div class="row-inline">
                        <span class="badge badge--neutral">${escapeHtml(s.action_class)}</span>
                        <span class="badge">${escapeHtml(s.route_tool)}</span>
                      </div>
                    </div>`
                  )
                  .join("")}
              </div>
            </details>`
          : ""
      }

      ${
        turn.step_logs.length > 0
          ? `<details class="turn-details" ${openLogsByDefault ? "open" : ""}>
              <summary>Local Execution &amp; Routing (${turn.step_logs.length} step${turn.step_logs.length === 1 ? "" : "s"} — zero raw dumps sent to cloud)</summary>
              <div class="queue-grid">
                ${turn.step_logs
                  .map(
                    (log) => `
                    <div class="action-card">
                      <button type="button" class="copy-btn-corner" data-copy-text="${escapeHtml(
                        `Step #${log.step_id} (${log.title})\nModel: ${log.model} (${log.tier})\n${log.summary}`
                      )}" data-copy-label="Step #${log.step_id} Log">Copy</button>
                      <div class="row-between">
                        <div class="row-inline">
                          <span class="badge">Step #${log.step_id}</span>
                          <strong>${escapeHtml(log.title)}</strong>
                          <span class="mono muted">${escapeHtml(log.target_path)}</span>
                        </div>
                        <div class="row-inline">
                          <span class="badge">${escapeHtml(log.tier)}</span>
                          <span class="badge badge--neutral">Model: ${escapeHtml(log.model)}</span>
                          <span class="badge badge--neutral">${escapeHtml(log.route_tool)} (${escapeHtml(log.action_class)})</span>
                          ${
                            isActiveRound && planStepIds.has(log.step_id)
                              ? `<button type="button" class="btn btn--sm retry-step-btn" data-task-id="${escapeHtml(task.task_id)}" data-step-id="${log.step_id}" ${state.runningPipeline ? "disabled" : ""}>Retry Step</button>`
                              : ""
                          }
                        </div>
                      </div>
                      ${
                        log.warning_chip
                          ? `<div class="warning-row">
                              <span class="chip-warning">${escapeHtml(log.warning_chip)}</span>
                              ${
                                isActiveRound
                                  ? `<button type="button" class="btn-user-authored" data-project="${escapeHtml(task.project_dir)}" data-target="${escapeHtml(log.target_path)}">Mark as user-authored</button>`
                                  : ""
                              }
                            </div>`
                          : ""
                      }
                      ${
                        log.memory_delivery_chip
                          ? `<div class="memory-delivery-row">
                              <span class="chip-memory">${escapeHtml(log.memory_delivery_chip)}</span>
                            </div>`
                          : ""
                      }
                      <div class="diff-view">${escapeHtml(log.summary)}</div>
                    </div>`
                  )
                  .join("")}
              </div>
            </details>`
          : ""
      }

      ${
        turn.action_cards.length > 0
          ? isActiveRound
            ? `<div class="queue-grid">${renderActiveRoundCards(
                task,
                turn.action_cards,
                planStepIds
              )}</div>`
            : `<details class="turn-details">
                <summary>Action Audit Cards (${turn.action_cards.length})</summary>
                <div class="queue-grid">
                  ${turn.action_cards
                    .map((card) => renderActionCardMarkup(task, card, planStepIds, false))
                    .join("")}
                </div>
              </details>`
          : ""
      }

      ${
        (() => {
          const pendingWriteCards = turn.action_cards.filter(
            (c) => c.status === "pending_approval" && c.action_class !== "request"
          );
          if (!isActiveRound || pendingWriteCards.length === 0) return "";
          const pendingPaths = pendingWriteCards
            .map((c) => c.target_path || c.title)
            .join(", ");
          return `<div style="border: 1px solid var(--status-warn); background: rgba(245, 158, 11, 0.12); border-radius: var(--wiki-radius-sm); padding: 0.55rem 0.75rem; font-size: 0.84rem;">
              <strong>Not yet written to disk:</strong> <code>${escapeHtml(pendingPaths)}</code> — click <strong>Approve &amp; Execute</strong> on the action card above to apply (or toggle Cruise Control ON for unattended writes on granted projects).
            </div>`;
        })()
      }

      ${
        turn.verification
          ? `<div style="display:flex; flex-direction:column; gap:0.55rem;">
              ${
                hasResponse
                  ? `<div class="assistant-response-body" style="position:relative;">
                      <button type="button" class="copy-btn-corner" data-copy-text="${escapeHtml(turn.verification.response ?? "")}" data-copy-label="Kodiak Response">Copy</button>
                      <div style="font-weight:700; font-size:0.8rem; text-transform:uppercase; letter-spacing:0.05em; margin-bottom:0.35rem; color:var(--status-ok);">Kodiak Response</div>
                      <div>${escapeHtml(turn.verification.response ?? "")}</div>
                    </div>`
                  : ""
              }
              <div style="padding:0.55rem 0.75rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); background:var(--wiki-surface); display:flex; flex-direction:column; gap:0.45rem;">
                <div class="row-between" style="flex-wrap:wrap; gap:0.45rem;">
                  <div class="row-inline" style="gap:0.45rem;">
                    <span class="${verdictBadgeClass(turn.verification.verdict)}">
                      Verdict: ${escapeHtml(turn.verification.verdict.toUpperCase())}
                    </span>
                    ${
                      isActiveRound && task.local_grade_verify
                        ? `<span class="badge badge--warn">LOCAL-GRADE VERIFICATION</span>`
                        : ""
                    }
                  </div>
                  ${
                    isActiveRound
                      ? `<button type="button" class="btn btn--sm rerun-stage-btn" data-task-id="${escapeHtml(task.task_id)}" data-stage="verify" ${state.runningPipeline ? "disabled" : ""}>Re-verify</button>`
                      : ""
                  }
                </div>
                <p style="margin:0; font-size:0.86rem;">${escapeHtml(turn.verification.rationale)}</p>
                ${
                  isActiveRound &&
                  (turn.verification.verdict.toLowerCase() === "fail" ||
                    turn.verification.verdict.toLowerCase() === "concerns")
                    ? `<div class="step-retry-bar">
                        <input type="text" id="verify-fix-guidance" class="form-input" placeholder="Optional guidance for the fix round..." style="flex:1 1 260px;" />
                        <button type="button" id="verify-fix-btn" class="btn btn--sm btn--primary" data-task-id="${escapeHtml(task.task_id)}" ${state.runningPipeline ? "disabled" : ""}>
                          Fix &amp; Re-verify
                        </button>
                      </div>`
                    : ""
                }
              </div>
            </div>`
          : ""
      }
    </div>
  `;
}

function diffLineCounts(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { added, removed };
}

/// One block that answers "what did this task do to my files?".
function renderWhatChanged(task: TaskRecord): string {
  const seen = new Set<string>();
  const cards: ActionCard[] = [];
  const add = (card: ActionCard) => {
    if (!seen.has(card.card_id)) {
      seen.add(card.card_id);
      cards.push(card);
    }
  };
  (task.rounds ?? []).forEach((round) => round.action_cards.forEach(add));
  task.action_cards.forEach(add);

  const writes = cards.filter(
    (c) =>
      (c.action_class === "create" || c.action_class === "overwrite") &&
      (c.status === "approved" || c.status === "auto_executed_grant" || c.status === "reverted")
  );
  if (writes.length === 0) return "";

  const commands = cards.filter(
    (c) =>
      c.action_class === "execute" &&
      (c.status === "approved" || c.status === "auto_executed_grant")
  );
  const reverted = writes.filter((c) => c.status === "reverted").length;
  const allReverted = reverted === writes.length;

  let added = 0;
  let removed = 0;
  for (const card of writes) {
    const delta = diffLineCounts(card.diff_or_command);
    added += delta.added;
    removed += delta.removed;
  }

  // A task can write one file in two rounds, so the revert button goes on the
  // first row for each path.
  const canRevertFile = state.undoTaskIds.has(task.task_id);
  const revertedPaths = new Set<string>();
  const rows = writes
    .slice(0, 8)
    .map((card) => {
      const delta = diffLineCounts(card.diff_or_command);
      const label = card.action_class === "create" ? "New" : "Changed";
      const isReverted = card.status === "reverted";
      const showRevert = canRevertFile && !isReverted && !revertedPaths.has(card.target_path);
      revertedPaths.add(card.target_path);
      return `<li class="what-changed__file">
        <span class="badge ${isReverted ? "badge--warn" : "badge--ok"}">${isReverted ? "Reverted" : label}</span>
        <span class="what-changed__path">${escapeHtml(card.target_path)}</span>
        <span class="what-changed__delta"><span class="is-added">+${delta.added}</span> <span class="is-removed">-${delta.removed}</span></span>
        ${
          showRevert
            ? `<button type="button" class="btn btn--sm revert-file-btn" data-task-id="${escapeHtml(
                task.task_id
              )}" data-file-path="${escapeHtml(
                card.target_path
              )}" title="Put back the saved copy of this file only">Revert this file</button>`
            : ""
        }
      </li>`;
    })
    .join("");

  const more =
    writes.length > 8
      ? `<li class="what-changed__file"><span class="muted">and ${writes.length - 8} more file(s)</span></li>`
      : "";

  const verdict = task.verification?.verdict;
  const verdictHtml = verdict
    ? `<span class="badge ${
        verdict === "pass" ? "badge--ok" : verdict === "fail" ? "badge--bad" : "badge--warn"
      }">Check: ${escapeHtml(verdict.toUpperCase())}</span>`
    : "";

  // Older tasks have no saved copies, so they must not show a button that fails.
  const canUndo = !allReverted && state.undoTaskIds.has(task.task_id);
  const undoBtn = canUndo
    ? `<button type="button" class="btn btn--sm undo-task-btn" data-task-id="${escapeHtml(
        task.task_id
      )}" title="Put back the saved copies and remove files this task created">Undo this task</button>`
    : "";

  const commandNote =
    commands.length > 0
      ? `<span class="what-changed__note">${commands.length} command${
          commands.length === 1 ? "" : "s"
        } ran. Commands are not undone.</span>`
      : "";

  return `
    <section class="panel-card what-changed" aria-label="What changed">
      <div class="panel-header">
        <div class="row-inline">
          <h2 class="panel-title">What changed</h2>
          ${verdictHtml}
          ${reverted > 0 ? `<span class="badge badge--warn">${reverted} reverted</span>` : ""}
        </div>
        <div class="row-inline">${undoBtn}</div>
      </div>
      <div class="what-changed__summary">
        <span><strong>${writes.length}</strong> file${writes.length === 1 ? "" : "s"} written</span>
        <span class="what-changed__delta"><span class="is-added">+${added}</span> <span class="is-removed">-${removed}</span></span>
        ${commandNote}
      </div>
      <ul class="what-changed__files">${rows}${more}</ul>
    </section>`;
}

/// One de-duplicated card list for the story and the details count.
function storyCards(task: TaskRecord): ActionCard[] {
  const seen = new Set<string>();
  const cards: ActionCard[] = [];
  const add = (card: ActionCard) => {
    if (!seen.has(card.card_id)) {
      seen.add(card.card_id);
      cards.push(card);
    }
  };
  (task.rounds ?? []).forEach((round) => round.action_cards.forEach(add));
  task.action_cards.forEach(add);
  return cards;
}

function firstSentence(text: string | null | undefined, max = 180): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const hit = clean.match(/^.*?[.!?](\s|$)/);
  return truncate(hit ? hit[0].trim() : clean, max);
}

function storyDetailsOpen(task: TaskRecord): boolean {
  const cards = storyCards(task);
  const verdict = (task.verification?.verdict ?? "").toLowerCase();
  return (
    (state.currentTask?.task_id === task.task_id && taskIsRunning()) ||
    !!task.awaiting_plan_approval ||
    cards.some((c) => c.status === "pending_approval") ||
    // Keep Details open after the user asks for a file history.
    Object.keys(state.fileHistory).some((key) => key.startsWith(`${task.task_id}::`)) ||
    task.paused_at_step_id != null ||
    !!task.deferred ||
    !!task.failed_stage ||
    verdict === "fail" ||
    verdict === "concerns"
  );
}

function storyCounts(task: TaskRecord): string {
  const rounds = task.rounds ?? [];
  const roundCount = new Set([...rounds.map((r) => r.round_number), task.current_round ?? 1]).size;
  const cards = storyCards(task);
  const seenLogs = new Set<string>();
  for (const log of [...rounds.flatMap((r) => r.step_logs), ...task.step_logs]) {
    seenLogs.add(`${log.step_id}:${log.target_path}:${log.title}:${log.summary}`);
  }
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return `${plural(roundCount, "round", "rounds")} · ${plural(
    cards.length,
    "action card",
    "action cards"
  )} · ${plural(seenLogs.size, "log", "logs")}`;
}

function absoluteProjectPath(projectDir: string, targetPath: string): string {
  if (/^(?:\/|[A-Za-z]:[\\/])/.test(targetPath)) return targetPath;
  return `${projectDir.replace(/[\\/]+$/, "")}/${targetPath}`;
}

/// Per-file diff list: one collapsible block per written file.
function renderTaskDiffViewer(task: TaskRecord): string {
  // The last write for a path wins, so each file ends at the task's final content.
  const byPath = new Map<string, { card: ActionCard; finalContent: string | null }>();
  for (const card of storyCards(task)) {
    const isWrite = card.action_class === "create" || card.action_class === "overwrite";
    if (!isWrite) continue;
    if (card.status === "rejected" || card.status === "denied") continue;
    const existing = byPath.get(card.target_path);
    const finalContent = card.proposed_content ?? existing?.finalContent ?? null;
    byPath.set(card.target_path, { card, finalContent });
  }
  const files = [...byPath.values()];
  if (files.length === 0) return "";

  const rows = files
    .map((entry, index) => {
      const card = entry.card;
      const key = `${task.task_id}::${card.target_path}`;
      const view = state.diffViews[key] ?? "diff";
      const before = state.diffBefore[key];
      const cachedDiff = state.diffChanges[key];
      const delta = diffLineCounts(card.diff_or_command);
      const target = absoluteProjectPath(task.project_dir, card.target_path);
      state.diffFiles[key] = {
        taskId: task.task_id,
        target,
        finalContent: entry.finalContent ?? "",
      };
      const diffBody =
        !(key in state.diffChanges) || cachedDiff === null
          ? renderDiffLines(card.diff_or_command)
          : cachedDiff === ""
          ? `<p class="muted">The file did not change between the saved copy and the task result.</p>`
          : renderDiffLines(cachedDiff);
      const beforeHtml =
        before === undefined
          ? `<p class="muted">Open this tab to load the saved copy.</p>`
          : before === null
          ? `<p class="muted">No saved copy for this file.</p>`
          : before === ""
          ? `<p class="muted">This file did not exist before the task.</p>`
          : renderNumberedText(before);
      const afterHtml =
        entry.finalContent != null
          ? renderNumberedText(entry.finalContent)
          : `<p class="muted">The new content was not stored for this task.</p>`;
      const noteHidden = !(key in state.diffChanges) || cachedDiff !== null;
      const historyState = state.fileHistory[key];
      const historyLoading = historyState === "loading";
      const historyEntries = Array.isArray(historyState) ? historyState : null;
      const historyHtml = historyEntries
        ? `<div class="file-history">
            <h4 class="file-history__title">Recent changes${
              historyEntries.length ? ` (${historyEntries.length})` : ""
            }</h4>
            ${
              historyEntries.length
                ? `<ul class="file-history__list">${historyEntries
                    .map((entry) => {
                      // A deleted task stays readable as plain text only.
                      const known = state.history.some((h) => h.task_id === entry.task_id);
                      const body = journalSentenceHtml(entry);
                      return known
                        ? `<li><button type="button" class="file-history__link" data-task-id="${escapeHtml(
                            entry.task_id
                          )}" title="Open this task">${body}</button></li>`
                        : `<li>${body}</li>`;
                    })
                    .join("")}</ul>`
                : `<p class="muted" style="font-size:0.82rem; margin:0;">No journal entries for this file yet.</p>`
            }
          </div>`
        : "";

      return `
        <details class="file-diff" data-diff-key="${escapeHtml(key)}" ${index === 0 ? "open" : ""}>
          <summary>
            <span class="mono file-diff__path">${escapeHtml(card.target_path)}</span>
            ${cardStatusBadge(card)}
            <span class="what-changed__delta" data-diff-delta><span class="is-added">+${delta.added}</span> <span class="is-removed">-${delta.removed}</span></span>
          </summary>
          <div class="file-diff__tools">
            <div class="file-diff__tabs" role="tablist" aria-label="Diff view">
              ${(["diff", "before", "after"] as const)
                .map((name) => {
                  const label = name === "diff" ? "Changes" : name === "before" ? "Before" : "After";
                  return `<button type="button" class="file-diff__tab ${
                    view === name ? "is-on" : ""
                  }" data-diff-key="${escapeHtml(key)}" data-diff-view="${name}" data-target-path="${escapeHtml(
                    target
                  )}">${label}</button>`;
                })
                .join("")}
            </div>
            <button type="button" class="btn btn--sm file-diff__open" data-project="${escapeHtml(
              task.project_dir
            )}" data-target="${escapeHtml(target)}">Open in editor</button>
            <button type="button" class="btn btn--sm file-history-btn" data-history-key="${escapeHtml(
              key
            )}" data-project="${escapeHtml(task.project_dir)}" data-target-path="${escapeHtml(
              card.target_path
            )}" ${historyLoading ? "disabled" : ""}>${historyLoading ? "Loading..." : "History"}</button>
          </div>
          <div class="file-diff__pane ${view === "diff" ? "" : "is-hidden"}" data-diff-pane="diff">${diffBody}
            <p class="muted file-diff__note" data-diff-note ${noteHidden ? "hidden" : ""}>Saved copy not available. Showing the last write.</p>
          </div>
          <div class="file-diff__pane ${view === "before" ? "" : "is-hidden"}" data-diff-pane="before">${beforeHtml}</div>
          <div class="file-diff__pane ${view === "after" ? "" : "is-hidden"}" data-diff-pane="after">${afterHtml}</div>
          ${historyHtml}
        </details>`;
    })
    .join("");

  return `
    <section class="file-diff-list" aria-label="Files changed">
      <div class="row-between">
        <h3 class="file-diff-list__title">Files changed</h3>
        <span class="muted" style="font-size:0.78rem;">${files.length} file${files.length === 1 ? "" : "s"}</span>
      </div>
      ${rows}
    </section>`;
}

async function loadTaskDiff(key: string): Promise<void> {
  if (key in state.diffChanges) return;
  const info = state.diffFiles[key];
  if (!info) return;
  try {
    const diff = await invoke<string | null>("task_file_diff", {
      taskId: info.taskId,
      targetPath: info.target,
      finalContent: info.finalContent,
    });
    state.diffChanges[key] = diff;
    paintTaskDiff(key, diff);
  } catch (err) {
    state.diffChanges[key] = null;
    paintTaskDiff(key, null);
    state.uiBannerError = `Could not build the task diff: ${String(err)}`;
    renderApp();
  }
}

function paintTaskDiff(key: string, diff: string | null): void {
  const root = [...document.querySelectorAll<HTMLElement>(".file-diff")].find(
    (el) => el.dataset.diffKey === key
  );
  if (!root) return;
  const note = root.querySelector<HTMLElement>("[data-diff-note]");
  const pane = root.querySelector<HTMLElement>('[data-diff-pane="diff"]');
  if (!pane) return;
  if (diff === null) {
    if (note) note.hidden = false;
    return;
  }
  if (note) note.hidden = true;
  pane.innerHTML =
    diff.trim().length === 0
      ? `<p class="muted">The file did not change between the saved copy and the task result.</p>`
      : renderDiffLines(diff);
  const delta = diffLineCounts(diff);
  const deltaEl = root.querySelector<HTMLElement>("[data-diff-delta]");
  if (deltaEl) {
    deltaEl.innerHTML = `<span class="is-added">+${delta.added}</span> <span class="is-removed">-${delta.removed}</span>`;
  }
}

async function loadDiffBefore(key: string, targetPath: string): Promise<void> {
  if (key in state.diffBefore) {
    paintBeforePane(key, state.diffBefore[key]);
    return;
  }
  const task = state.currentTask;
  if (!task) return;
  try {
    const text = await invoke<string | null>("read_undo_copy", {
      taskId: task.task_id,
      targetPath,
    });
    state.diffBefore[key] = text;
    paintBeforePane(key, text);
  } catch (err) {
    state.diffBefore[key] = null;
    paintBeforePane(key, null);
    state.uiBannerError = `Could not read the saved copy: ${String(err)}`;
    renderApp();
  }
}

function paintBeforePane(key: string, text: string | null): void {
  const root = [...document.querySelectorAll<HTMLElement>(".file-diff")].find(
    (el) => el.dataset.diffKey === key
  );
  const pane = root?.querySelector<HTMLElement>('[data-diff-pane="before"]');
  if (!pane) return;
  pane.innerHTML =
    text === null
      ? `<p class="muted">No saved copy for this file.</p>`
      : text === ""
      ? `<p class="muted">This file did not exist before the task.</p>`
      : renderNumberedText(text);
}

interface PlainBlockReason {
  kind: "blocked" | "review";
  text: string;
  path?: string;
}

/// Translate an enforcer reason into one plain sentence. The raw reason stays
/// on the card as a tooltip and as a muted line.
function plainBlockReason(card: ActionCard, threshold: number): PlainBlockReason | null {
  const reason = card.decision_reason ?? "";
  const chip = card.warning_chip ?? "";
  const quote = (value: string) => `"${value}"`;

  const dotfile = reason.match(/modifying dotfile '([^']+)' is prohibited/i);
  if (dotfile) {
    return {
      kind: "blocked",
      text: `${quote(dotfile[1])} is a protected dotfile. The protected-file rule always blocks dotfiles.`,
    };
  }
  const shell = reason.match(/modifying shell configuration '([^']+)' is prohibited/i);
  if (shell) {
    return {
      kind: "blocked",
      text: `${quote(shell[1])} is a shell configuration file. The protected-file rule always blocks it.`,
    };
  }
  const protectedPath = reason.match(/access to protected path '([^']+)' is prohibited/i);
  if (protectedPath) {
    return {
      kind: "blocked",
      text: `${quote(protectedPath[1])} is a protected system path. The protected-path rule always blocks it.`,
    };
  }
  const commandPath = reason.match(/command references protected path matching '([^']+)'/i);
  if (commandPath) {
    return {
      kind: "blocked",
      text: `The command touches ${quote(commandPath[1])}. The protected-path rule always blocks it.`,
    };
  }
  if (/boundary violation/i.test(reason)) {
    return {
      kind: "blocked",
      text: "The path is outside the project. The project-boundary rule blocks it.",
    };
  }
  if (/action.class mismatch|declared .*actual/i.test(reason)) {
    return {
      kind: "blocked",
      text: "The plan action does not match what Kodiak would do. The action-match rule blocks it.",
    };
  }
  if (/deny list violation/i.test(reason)) {
    return {
      kind: "blocked",
      text: "The safety deny list protects this item. The rule always blocks it.",
    };
  }

  const pctFromChip = chip.match(/(\d+)%/);
  const pct =
    card.removal_ratio != null
      ? Math.round(card.removal_ratio * 100)
      : pctFromChip
      ? Number(pctFromChip[1])
      : null;
  if (
    card.status === "pending_approval" &&
    pct != null &&
    /large-scale deletion/i.test(chip)
  ) {
    return {
      kind: "review",
      text: `This changes ${pct}% of the file. The review limit is ${Math.round(
        threshold * 100
      )}%.`,
    };
  }
  return null;
}

/// The strongest reason to show on the task card: blocked first, then review.
function taskBlockNotice(task: TaskRecord): PlainBlockReason | null {
  const threshold = state.config?.destructive_diff_threshold ?? 0.4;
  const cards = storyCards(task);
  for (const card of cards) {
    if (card.status !== "denied" && card.status !== "auto_declined") continue;
    const plain = plainBlockReason(card, threshold);
    if (plain) return { ...plain, path: card.target_path };
  }
  for (const card of cards) {
    const plain = plainBlockReason(card, threshold);
    if (plain?.kind === "review") return { ...plain, path: card.target_path };
  }
  return null;
}

/// Plan, Changes, Checks, Result: one sentence and one status per step.
function renderTaskStory(task: TaskRecord): string {
  const cards = storyCards(task);
  const writes = cards.filter(
    (c) =>
      (c.action_class === "create" || c.action_class === "overwrite") &&
      (c.status === "approved" || c.status === "auto_executed_grant" || c.status === "reverted")
  );
  const pending = cards.filter((c) => c.status === "pending_approval");
  const commands = cards.filter(
    (c) => c.action_class === "execute" && (c.status === "approved" || c.status === "auto_executed_grant")
  );
  const reverted = writes.filter((c) => c.status === "reverted").length;
  let added = 0;
  let removed = 0;
  for (const card of writes) {
    const delta = diffLineCounts(card.diff_or_command);
    added += delta.added;
    removed += delta.removed;
  }

  const plan = task.plan;
  const planningFailed = task.failed_stage === "interpret" && !plan;
  const planStatus = task.awaiting_plan_approval
    ? { label: "Needs you", cls: "badge--warn", tone: "is-needs" }
    : plan
    ? { label: "Planned", cls: "badge--ok", tone: "is-done" }
    : planningFailed
    ? { label: "Failed", cls: "badge--bad", tone: "is-failed" }
    : { label: "Pending", cls: "badge--neutral", tone: "" };
  const planText = plan
    ? `${plan.steps.length} step${plan.steps.length === 1 ? "" : "s"}, risk ${escapeHtml(
        plan.estimated_risk
      )}: ${escapeHtml(truncate(plan.goal, 150))}`
    : planningFailed
    ? `No plan was made: ${escapeHtml(
        firstSentence(task.stage_error, 150) || "the planning stage failed"
      )}`
    : "Kodiak has not written a plan yet.";

  const changeStatus = pending.length
    ? { label: "Needs you", cls: "badge--warn", tone: "is-needs" }
    : writes.length === 0
    ? { label: "No changes", cls: "badge--neutral", tone: "" }
    : reverted === writes.length
    ? { label: "Reverted", cls: "badge--warn", tone: "is-needs" }
    : { label: "Applied", cls: "badge--ok", tone: "is-done" };
  const parts: string[] = [];
  if (writes.length > 0) {
    parts.push(`${writes.length} file${writes.length === 1 ? "" : "s"} written (+${added} -${removed})`);
  }
  if (commands.length > 0) {
    parts.push(`${commands.length} command${commands.length === 1 ? "" : "s"} ran`);
  }
  if (reverted > 0) {
    parts.push(`${reverted} reverted`);
  }
  if (pending.length > 0) {
    parts.push(
      `${pending.length} change${pending.length === 1 ? " waits" : "s wait"} for your approval`
    );
  }
  const changeText = parts.length > 0 ? `${parts.join("; ")}.` : "No file changes yet.";

  const verdict = (task.verification?.verdict ?? "").toLowerCase();
  const checkStatus = task.verification
    ? verdict === "pass"
      ? { label: "Pass", cls: "badge--ok", tone: "is-done" }
      : verdict === "fail"
      ? { label: "Fail", cls: "badge--bad", tone: "is-failed" }
      : { label: task.verification.verdict, cls: "badge--warn", tone: "is-needs" }
    : { label: "Not run", cls: "badge--neutral", tone: "" };
  const checkText = task.verification
    ? `${escapeHtml(task.verification.verdict.toUpperCase())}: ${escapeHtml(
        firstSentence(task.verification.rationale, 170) || "no reason given"
      )}`
    : "No check has run for this task yet.";

  const blockNotice = taskBlockNotice(task);
  const live =
    !state.readOnlyHistorical && state.currentTask?.task_id === task.task_id && taskIsRunning();
  let resultStatus = { label: "In progress", cls: "badge--neutral", tone: "" };
  let resultText = "This task has no result yet.";
  if (live) {
    resultStatus = { label: "Working", cls: "badge--accent", tone: "is-active" };
    resultText = `${escapeHtml(activeStageText())}.`;
  } else if (task.awaiting_plan_approval) {
    resultStatus = { label: "Needs you", cls: "badge--warn", tone: "is-needs" };
    resultText = "Kodiak waits for you to approve the plan.";
  } else if (pending.length > 0) {
    resultStatus = { label: "Needs you", cls: "badge--warn", tone: "is-needs" };
    resultText = `${pending.length} change${pending.length === 1 ? " waits" : "s wait"} for your approval.`;
  } else if (task.paused_at_step_id != null) {
    resultStatus = { label: "Paused", cls: "badge--warn", tone: "is-needs" };
    resultText = `${escapeHtml(firstSentence(task.pause_reason, 160) || "Kodiak paused this task")}.`;
  } else if (task.deferred) {
    resultStatus = { label: "Needs you", cls: "badge--warn", tone: "is-needs" };
    resultText = `${escapeHtml(firstSentence(task.defer_reason, 160) || "Kodiak stopped and needs a choice")}.`;
  } else if (task.failed_stage || task.stage_error) {
    resultStatus = { label: "Failed", cls: "badge--bad", tone: "is-failed" };
    resultText = `${escapeHtml(
      firstSentence(task.stage_error, 160) || `the ${task.failed_stage ?? "run"} stage failed`
    )}.`;
  } else if (verdict === "pass") {
    resultStatus = { label: "Done", cls: "badge--ok", tone: "is-done" };
    resultText = `${escapeHtml(
      firstSentence(task.verification?.response, 160) || "the check passed"
    )}.`;
  } else if (verdict === "fail") {
    resultStatus = { label: "Failed", cls: "badge--bad", tone: "is-failed" };
    resultText = `${escapeHtml(
      firstSentence(task.verification?.response, 160) ||
        firstSentence(task.verification?.rationale, 160) ||
        "the check failed"
    )}.`;
  } else if (verdict === "concerns") {
    resultStatus = { label: "Needs a look", cls: "badge--warn", tone: "is-needs" };
    resultText = `${escapeHtml(
      firstSentence(task.verification?.response, 160) ||
        firstSentence(task.verification?.rationale, 160) ||
        "the check has concerns"
    )}.`;
  }

  const step = (
    num: number,
    label: string,
    text: string,
    status: { label: string; cls: string; tone: string }
  ) => `
    <li class="story-step ${status.tone}">
      <span class="story-step__num">${num}</span>
      <div class="story-step__body">
        <div class="story-step__head">
          <strong>${label}</strong>
          <span class="badge ${status.cls}">${escapeHtml(status.label)}</span>
        </div>
        <p class="story-step__text">${text}</p>
      </div>
    </li>`;

  return `
    <section class="task-story" aria-label="Task story">
      <div class="task-story__head">
        <div>
          <h2 class="task-story__title">Task story</h2>
          <p class="task-story__meta">${storyCounts(task)}</p>
        </div>
        <span class="badge ${resultStatus.cls}">${escapeHtml(resultStatus.label)}</span>
      </div>
      ${
        blockNotice
          ? `<div class="story-block-reason story-block-reason--${blockNotice.kind}">
              <strong>${blockNotice.kind === "blocked" ? "Blocked" : "Needs review"}:</strong>
              <span>${escapeHtml(blockNotice.text)}</span>
              ${blockNotice.path ? `<span class="mono story-block-reason__path">${escapeHtml(blockNotice.path)}</span>` : ""}
            </div>`
          : ""
      }
      <ol class="task-story__steps">
        ${step(1, "Plan", planText, planStatus)}
        ${step(2, "Changes", changeText, changeStatus)}
        ${step(3, "Checks", checkText, checkStatus)}
        ${step(4, "Result", resultText, resultStatus)}
      </ol>
    </section>`;
}

function renderTaskResults(task: TaskRecord): string {
  const isQuota =
    task.stage_error_kind === "quota_exhausted" ||
    (task.stage_error ? /quota|rate[- ]?limit|usage limit|429/i.test(task.stage_error) : false);
  const currentRound = task.current_round ?? 1;
  const maxAutoRepair = state.config?.max_auto_repair_rounds ?? 2;
  const repairAttempts = task.auto_repair_attempts ?? 0;
  const planStepIds = new Set((task.plan?.steps ?? []).map((s) => s.id));
  const rounds = task.rounds ?? [];

  const archivedTurns: ConversationTurnData[] = rounds.map((r) => ({
    round_number: r.round_number,
    timestamp: r.timestamp,
    trigger: r.trigger,
    user_text: r.round_number === 1 ? task.prompt : r.user_note ?? null,
    plan: r.plan,
    step_logs: r.step_logs,
    action_cards: r.action_cards,
    verification: r.verification,
    failed_stage: r.failed_stage,
    stage_error: r.stage_error,
  }));

  const activeUserNote =
    currentRound === 1
      ? task.prompt
      : task.followup_notes && task.followup_notes.length > 0
      ? task.followup_notes[task.followup_notes.length - 1]
      : null;

  const activeTurn: ConversationTurnData = {
    round_number: currentRound,
    timestamp: task.timestamp,
    trigger:
      currentRound === 1
        ? "initial"
        : task.discovery_completed && !task.plan
        ? "discovery_followup"
        : task.followup_notes && task.followup_notes.length > 0
        ? "user_followup"
        : "replan",
    user_text: activeUserNote,
    plan: task.plan,
    step_logs: task.step_logs,
    action_cards: task.action_cards,
    verification: task.verification,
    failed_stage: task.failed_stage,
    stage_error: task.stage_error,
  };

  return `
    <div class="round-toolbar">
      <div class="round-toolbar__meta">
        <span class="mono muted">Task ${escapeHtml(task.task_id.slice(0, 8))}</span>
        <span class="mono muted" title="${escapeHtml(task.journal_path)}">Journal: ${escapeHtml(truncate(task.journal_path, 48))}</span>
        ${
          task.awaiting_plan_approval
            ? `<span class="badge badge--warn">Awaiting Plan Review</span>`
            : ""
        }
        ${
          repairAttempts > 0
            ? `<span class="badge badge--warn">Auto-repair ${repairAttempts}/${maxAutoRepair}</span>`
            : ""
        }
        ${
          task.paused_at_step_id != null
            ? `<span class="badge badge--warn">Paused at Step #${task.paused_at_step_id}</span>`
            : ""
        }
      </div>
      <div class="round-toolbar__actions">
        <button type="button" class="btn btn--sm rerun-stage-btn" data-task-id="${escapeHtml(task.task_id)}" data-stage="interpret" ${taskIsRunning() ? "disabled" : ""} title="Re-run Stage 1 (Interpret) with prior round context">
          Re-plan
        </button>
        ${
          task.plan
            ? `<button type="button" class="btn btn--sm rerun-stage-btn" data-task-id="${escapeHtml(task.task_id)}" data-stage="execute" ${taskIsRunning() ? "disabled" : ""} title="Re-run Stage 2 (Execute) using the current plan">
                Re-execute
              </button>
              <button type="button" class="btn btn--sm rerun-stage-btn" data-task-id="${escapeHtml(task.task_id)}" data-stage="verify" ${taskIsRunning() ? "disabled" : ""} title="Re-run Stage 3 (Verify) over current summaries, diffs, and execution outputs">
                Re-verify
              </button>`
            : ""
        }
        <button type="button" class="btn btn--sm" data-catch-up-task="${escapeHtml(
          task.task_id
        )}" ${taskIsRunning() || state.catchUpBusy ? "disabled" : ""} title="Summarize this task in five lines with the local model">
          ${state.catchUpBusy ? "Reading..." : "Catch me up"}
        </button>
        <button type="button" class="btn btn--sm compare-open-btn" title="Compare this task with another task in the same project">
          Compare
        </button>
        <button type="button" class="btn btn--sm export-report-btn" data-task-id="${escapeHtml(task.task_id)}" title="Save this task as a Markdown report and open it">
          Export report
        </button>
        <button type="button" class="btn btn--sm btn-view-run-log" data-task-id="${escapeHtml(task.task_id)}" title="View diagnostic run log">
          View Run Log
        </button>
      </div>
    </div>

    ${
      state.taskActionNote?.taskId === task.task_id
        ? `<div class="task-action-note${state.taskActionNote.tone === "error" ? " is-error" : ""}" id="task-action-note" role="status">${escapeHtml(
            state.taskActionNote.text
          )}</div>`
        : ""
    }
    ${renderTaskStory(task)}

    <details class="story-details" id="task-story-details" ${storyDetailsOpen(task) ? "open" : ""}>
      <summary><strong>Details</strong> · ${storyCounts(task)} · rounds, action cards, logs, files, and undo</summary>
      <div class="story-details__body">
        ${renderTaskJournalTrail(task)}
        ${renderTaskDiffViewer(task)}
        ${renderWhatChanged(task)}
        <div class="chat-thread">
          ${archivedTurns
            .map((t) => renderConversationTurn(task, t, false, false, planStepIds))
            .join("")}
          ${renderConversationTurn(task, activeTurn, true, isQuota, planStepIds)}
        </div>
      </div>
    </details>

  `;
}

function renderJournalPanel(): string {
  const latest = state.journal[state.journal.length - 1];
  return `
    <section class="panel-card" id="audit-trail-panel">
      <div class="panel-header" id="journal-toggle-btn" style="cursor:pointer; user-select:none;" title="Click to collapse/expand the audit trail">
        <div class="row-inline">
          <h2 class="panel-title">Audit Trail (<code>~/.local/share/kodiak/journal.jsonl</code>)</h2>
          <span class="badge badge--neutral">${state.journal.length}</span>
        </div>
        <div class="row-inline">
          <span class="muted">Plain sentences from the append-only journal.</span>
          <span class="mono muted" style="font-size:0.8rem; font-weight:600; padding:0.15rem 0.45rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm);">
            ${state.journalCollapsed ? "▶ Expand" : "▼ Collapse"}
          </span>
        </div>
      </div>
      ${
        state.journalCollapsed
          ? latest
            ? `<div class="journal-latest">${journalSentenceHtml(latest)}</div>`
            : `<p class="muted">No journal entries logged yet.</p>`
          : state.journal.length === 0
          ? `<p class="muted">No journal entries logged yet.</p>`
          : `<ol class="journal-list">${renderJournalSentences(state.journal)}</ol>
             <details class="journal-raw">
               <summary>Raw journal.jsonl (${state.journal.length} entries)</summary>
               <div class="journal-raw__list">
                 ${state.journal
                   .map(
                     (j) => `
                   <div class="row-between" style="padding:0.45rem 0.75rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); font-size:0.78rem;">
                     <div class="row-inline">
                       <span class="badge ${
                         j.decision === "denied" || j.decision === "rejected"
                           ? "badge--bad"
                           : j.decision === "accepted" || j.decision === "grant_auto_executed"
                           ? "badge--ok"
                           : "badge--warn"
                       }">${escapeHtml(j.decision)}</span>
                       <span class="badge badge--neutral">${escapeHtml(j.action_class)}</span>
                       <span class="mono">${escapeHtml(j.target_path)}</span>
                       <span class="muted">— ${escapeHtml(j.reason)}</span>
                     </div>
                     <div class="row-inline muted mono">
                       <span>[${escapeHtml(j.grant_level)} | Cruise=${j.cruise_control ? "ON" : "OFF"}]</span>
                       <span>${escapeHtml(j.timestamp.slice(0, 19))}</span>
                     </div>
                   </div>`
                   )
                   .join("")}
               </div>
             </details>`
      }
    </section>
  `;
}

function renderWikiSetupWizard(): string {
  if (!state.wikiWizardOpen) return "";

  const info = state.wikiWizardInfo;
  const currentStep = state.wikiWizardStep;

  let stepBodyHtml = "";

  switch (currentStep) {
    case 1: {
      stepBodyHtml = `
        <div style="display:flex; flex-direction:column; gap:1rem;">
          <p class="muted" style="font-size:0.88rem; line-height:1.45; margin:0;">
            Kodiak now features a unified <strong>BenchBear & Knowledge Hub</strong>.
            It provides fast local browsing with MkDocs Material, hardware asset indexing (PDF datasheets, schematics, manuals),
            and offline AI documentation generation powered by local Ollama (e.g. <code>qwen2.5-coder:7b</code>) with zero cloud tokens.
          </p>

          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.85rem; margin-top:0.25rem;">
            <div style="background:var(--wiki-surface); border:2px solid var(--wiki-accent); border-radius:var(--wiki-radius); padding:1rem; display:flex; flex-direction:column; gap:0.5rem;">
              <div class="row-inline" style="gap:0.4rem; align-items:center;">
                
                <strong style="color:var(--wiki-accent);">Set Up BenchBear</strong>
              </div>
              <p class="muted" style="font-size:0.8rem; margin:0; flex:1;">
                Point Kodiak to your projects folder, automatically discover your repositories, sync the whitelist, and enable the full local wiki hub.
              </p>
              <button type="button" id="wizard-next-step1-btn" class="btn btn--primary" style="margin-top:0.5rem;">
                Set Up BenchBear →
              </button>
            </div>

            <div style="background:var(--wiki-surface); border:1px solid var(--wiki-border); border-radius:var(--wiki-radius); padding:1rem; display:flex; flex-direction:column; gap:0.5rem;">
              <div class="row-inline" style="gap:0.4rem; align-items:center;">
                
                <strong>Skip for Now</strong>
              </div>
              <p class="muted" style="font-size:0.8rem; margin:0; flex:1;">
                Skip wiki setup and hide the "BenchBear" navigation tab. You can rerun this wizard or re-enable the wiki anytime in Settings.
              </p>
              <button type="button" id="wizard-skip-step1-btn" class="btn btn--danger" style="margin-top:0.5rem;">
                Skip & Hide Wiki Button
              </button>
            </div>
          </div>
        </div>
      `;
      break;
    }
    case 2: {
      const detectedCount = state.wikiWizardDetected.length;
      const detectedChips =
        detectedCount > 0
          ? state.wikiWizardDetected
              .slice(0, 16)
              .map(
                (p) =>
                  `<span class="badge badge--neutral" style="font-size:0.75rem;">${escapeHtml(p)}</span>`
              )
              .join(" ") +
            (detectedCount > 16
              ? ` <span class="muted" style="font-size:0.75rem;">+${detectedCount - 16} more...</span>`
              : "")
          : `<span class="muted" style="font-size:0.8rem;">No repositories detected yet. Click "Scan Directory" below.</span>`;

      stepBodyHtml = `
        <div style="display:flex; flex-direction:column; gap:1rem;">
          <p class="muted" style="font-size:0.85rem; margin:0;">
            Specify the folder containing your local coding repositories and projects.
            Both Kodiak's task supervisor and the BenchBear catalog will use this directory.
          </p>

          <div class="form-field">
            <label class="form-label" for="wizard-projects-dir-input">
              Projects Root Directory (e.g. <code>~/Projects</code> or <code>/path/to/projects</code>)
            </label>
            <div class="row-inline" style="gap:0.5rem; align-items:center;">
              <input
                type="text"
                id="wizard-projects-dir-input"
                class="form-input"
                style="flex:1;"
                value="${escapeHtml(state.wikiWizardProjectsDir)}"
                placeholder="~/Projects"
              />
              <button
                type="button"
                id="wizard-scan-dir-btn"
                class="btn btn--accent"
                ${state.wikiWizardScanning ? "disabled" : ""}
              >
                ${state.wikiWizardScanning ? "Scanning..." : "Scan Directory"}
              </button>
            </div>
          </div>

          <div style="background:var(--wiki-surface); border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); padding:0.75rem; display:flex; flex-direction:column; gap:0.5rem;">
            <div class="row-between" style="align-items:center;">
              <strong style="font-size:0.82rem;">Detected Project Repositories:</strong>
              <span class="badge ${detectedCount > 0 ? "badge--good" : "badge--neutral"}">
                ${detectedCount} found
              </span>
            </div>
            <div style="display:flex; flex-wrap:wrap; gap:0.35rem; max-height:120px; overflow-y:auto; padding:0.25rem 0;">
              ${detectedChips}
            </div>
          </div>

          <div style="display:flex; align-items:flex-start; gap:0.6rem; padding:0.5rem 0.25rem;">
            <input
              type="checkbox"
              id="wizard-add-to-whitelist-cb"
              style="margin-top:0.25rem;"
              ${state.wikiWizardAddToWhitelist ? "checked" : ""}
            />
            <div>
              <label for="wizard-add-to-whitelist-cb" style="font-weight:600; font-size:0.85rem; cursor:pointer;">
                Sync with Kodiak Whitelist (Recommended)
              </label>
              <div class="muted" style="font-size:0.78rem;">
                Automatically register detected projects in Kodiak's security whitelist with <code>READ</code> grant
                so they are immediately available in Kodiak's project picker.
              </div>
            </div>
          </div>

          <div class="row-between" style="margin-top:0.5rem;">
            <button type="button" id="wizard-back-step2-btn" class="btn">← Back</button>
            <button type="button" id="wizard-next-step2-btn" class="btn btn--primary">Next: Domain & Service →</button>
          </div>
        </div>
      `;
      break;
    }
    case 3: {
      const isHostsConfigured = info?.hosts_configured ?? false;
      const port80Configured = info?.port80_configured ?? false;
      const isWindows = typeof navigator !== "undefined" && (navigator.userAgent.includes("Windows") || navigator.platform?.includes("Win"));

      stepBodyHtml = `
        <div style="display:flex; flex-direction:column; gap:1rem;">
          <p class="muted" style="font-size:0.85rem; margin:0;">
            Configure your local network domain and background daemon options for the BenchBear.
          </p>

          <div style="background:var(--wiki-surface); border:1px solid var(--wiki-border); border-radius:var(--wiki-radius); padding:0.85rem; display:flex; flex-direction:column; gap:0.6rem;">
            <div class="row-between" style="align-items:center;">
              <strong style="font-size:0.9rem;">Local Domain Resolution (<code>benchbear.localhost</code>)</strong>
              ${
                isHostsConfigured
                  ? `<span class="badge badge--good">Configured</span>`
                  : `<span class="badge badge--neutral">Fallback: http://127.0.0.1:8000</span>`
              }
            </div>
            ${
              isHostsConfigured
                ? `<p class="muted" style="font-size:0.8rem; margin:0;">
                    <code>benchbear.localhost</code> resolves to loopback automatically; no hosts-file entry is required.
                    ${port80Configured ? "The site is available at <code>http://benchbear.localhost</code>." : "MkDocs serves at <code>http://benchbear.localhost:8000</code> or <code>http://127.0.0.1:8000</code>."}
                  </p>`
                : `<div style="font-size:0.8rem; display:flex; flex-direction:column; gap:0.4rem;">
                    <span class="muted">To resolve <code>http://benchbear.localhost</code> seamlessly in any browser without ports, add this line to your <code>${isWindows ? "C:\\Windows\\System32\\drivers\\etc\\hosts" : "/etc/hosts"}</code>:</span>
                    <pre class="mono" style="background:rgba(0,0,0,0.3); padding:0.4rem 0.6rem; border-radius:4px; margin:0;">127.0.0.1 benchbear.localhost</pre>
                    <span class="muted" style="font-size:0.75rem;">No administrator rights required right now — Kodiak connects to <code>http://127.0.0.1:8000</code> automatically.</span>
                  </div>`
            }
          </div>

          <div style="display:flex; flex-direction:column; gap:0.6rem; padding:0.25rem 0;">
            <div style="display:flex; align-items:flex-start; gap:0.6rem;">
              <input
                type="checkbox"
                id="wizard-enable-service-cb"
                style="margin-top:0.25rem;"
                ${state.wikiWizardEnableService ? "checked" : ""}
              />
              <div>
                <label for="wizard-enable-service-cb" style="font-weight:600; font-size:0.85rem; cursor:pointer;">
                  ${isWindows ? "Manage Background Daemon with Kodiak" : "Enable systemd User Service (<code>benchbear.service</code>)"}
                </label>
                <div class="muted" style="font-size:0.78rem;">
                  ${isWindows ? "Automatically coordinates the MkDocs server and Sync API in the background while Kodiak runs." : "Automatically runs the MkDocs server and Sync API in the background at user login."}
                </div>
              </div>
            </div>

            <div style="display:flex; align-items:flex-start; gap:0.6rem;">
              <input
                type="checkbox"
                id="wizard-start-now-cb"
                style="margin-top:0.25rem;"
                ${state.wikiWizardStartNow ? "checked" : ""}
              />
              <div>
                <label for="wizard-start-now-cb" style="font-weight:600; font-size:0.85rem; cursor:pointer;">
                  Start BenchBear Server Immediately
                </label>
                <div class="muted" style="font-size:0.78rem;">
                  Launches MkDocs Material server and the Sync API daemon immediately upon finishing setup.
                </div>
              </div>
            </div>
          </div>

          <div class="row-between" style="margin-top:0.5rem;">
            <button type="button" id="wizard-back-step3-btn" class="btn">← Back</button>
            <button type="button" id="wizard-next-step3-btn" class="btn btn--primary">Next: Review & Finish →</button>
          </div>
        </div>
      `;
      break;
    }
    case 4: {
      const detectedCount = state.wikiWizardDetected.length;
      stepBodyHtml = `
        <div style="display:flex; flex-direction:column; gap:1rem;">
          <p class="muted" style="font-size:0.85rem; margin:0;">
            Review your configuration below. Clicking <strong>Complete Setup</strong> will save your settings,
            sync your catalog, and open the BenchBear tab in Kodiak.
          </p>

          <div style="background:var(--wiki-surface); border:1px solid var(--wiki-border); border-radius:var(--wiki-radius); padding:0.85rem; display:flex; flex-direction:column; gap:0.5rem; font-size:0.82rem;">
            <div class="row-between">
              <span class="muted">Projects Directory:</span>
              <strong class="mono">${escapeHtml(state.wikiWizardProjectsDir)}</strong>
            </div>
            <div class="row-between">
              <span class="muted">Detected Repositories:</span>
              <span><strong>${detectedCount}</strong> project(s)</span>
            </div>
            <div class="row-between">
              <span class="muted">Kodiak Whitelist Sync:</span>
              <span>${state.wikiWizardAddToWhitelist ? "Add all detected projects (READ)" : "Do not modify whitelist"}</span>
            </div>
            <div class="row-between">
              <span class="muted">Access URL:</span>
              <span class="mono">${info?.hosts_configured ? "http://benchbear.localhost" : "http://127.0.0.1:8000"}</span>
            </div>
            <div class="row-between">
              <span class="muted">systemd Service Autostart:</span>
              <span>${state.wikiWizardEnableService ? "Enabled" : "Disabled"}</span>
            </div>
            <div class="row-between">
              <span class="muted">Start Server Now:</span>
              <span>${state.wikiWizardStartNow ? "Yes" : "No"}</span>
            </div>
          </div>

          <div class="row-between" style="margin-top:0.5rem;">
            <button type="button" id="wizard-back-step4-btn" class="btn" ${state.wikiWizardSaving ? "disabled" : ""}>← Back</button>
            <button
              type="button"
              id="wizard-finish-btn"
              class="btn btn--primary"
              ${state.wikiWizardSaving ? "disabled" : ""}
            >
              ${state.wikiWizardSaving ? "Saving & Cataloging..." : "Complete Setup & Open Wiki"}
            </button>
          </div>
        </div>
      `;
      break;
    }
  }

  return `
    <div class="modal-backdrop" id="wiki-wizard-modal-backdrop">
      <div class="modal-box" role="dialog" aria-modal="true" style="max-inline-size: 640px; width: 100%;">
        <div class="row-between" style="border-block-end: 1px solid var(--wiki-border); padding-block-end: 0.6rem; margin-block-end: 0.75rem;">
          <div style="display:flex; align-items:center; gap:0.5rem;">
            
            <div>
              <strong style="font-size:1.05rem;">BenchBear Setup Wizard</strong>
              <div class="muted" style="font-size:0.75rem;">Step ${currentStep} of 4</div>
            </div>
          </div>
          <button type="button" class="btn btn--sm" id="wizard-close-x-btn" title="Close Wizard">Close</button>
        </div>

        <!-- Step Indicator -->
        <div style="display:flex; justify-content:space-between; margin-block-end:0.75rem; background:rgba(0,0,0,0.15); padding:0.4rem 0.6rem; border-radius:var(--wiki-radius-sm); font-size:0.75rem;">
          <span style="${currentStep === 1 ? "color:var(--wiki-accent); font-weight:700;" : "color:var(--text-muted);"}">1. Welcome</span>
          <span class="muted">›</span>
          <span style="${currentStep === 2 ? "color:var(--wiki-accent); font-weight:700;" : "color:var(--text-muted);"}">2. Directory</span>
          <span class="muted">›</span>
          <span style="${currentStep === 3 ? "color:var(--wiki-accent); font-weight:700;" : "color:var(--text-muted);"}">3. Domain & Service</span>
          <span class="muted">›</span>
          <span style="${currentStep === 4 ? "color:var(--wiki-accent); font-weight:700;" : "color:var(--text-muted);"}">4. Finish</span>
        </div>

        ${stepBodyHtml}
      </div>
    </div>
  `;
}

function renderWikiAiModal(): string {
  if (!state.wikiAiModalOpen) return "";

  const projectNames = new Set<string>();
  if (state.config?.active_project) {
    const base = state.config.active_project.split("/").pop();
    if (base) projectNames.add(base);
  }
  for (const w of state.config?.whitelist || []) {
    const base = w.path.split("/").pop();
    if (base) projectNames.add(base);
  }
  for (const p of state.wikiProjects || []) {
    if (p.name) projectNames.add(p.name);
  }
  const projectList = Array.from(projectNames).sort();

  const optionsHtml = projectList
    .map(
      (name) =>
        `<option value="${escapeHtml(name)}" ${
          state.wikiAiSelectedProject === name ? "selected" : ""
        }>${escapeHtml(name)}</option>`
    )
    .join("");

  return `
    <div class="modal-backdrop" id="wiki-ai-modal-backdrop">
      <div class="modal-box" role="dialog" aria-modal="true" style="max-inline-size: 640px; width: 100%;">
        <div class="row-between" style="border-block-end: 1px solid var(--wiki-border); padding-block-end: 0.5rem; margin-block-end: 0.75rem;">
          <strong style="font-size: 1.05rem;">Build Project Documentation with Local AI</strong>
          <button type="button" class="btn btn--sm" id="close-wiki-ai-modal-btn">Close</button>
        </div>

        <p class="muted" style="font-size: 0.85rem; margin-block-end: 1rem;">
          Kodiak utilizes your local Ollama models (such as <code>qwen2.5-coder:7b</code>) to inspect project code,
          hardware architecture, pinouts, and assets to write comprehensive Markdown documentation for the BenchBear.
        </p>

        <div style="display:flex; flex-direction:column; gap:0.75rem; margin-block-end: 1rem;">
          <div>
            <label class="form-label" for="wiki-ai-project-select">Target Project</label>
            <select id="wiki-ai-project-select" class="form-select" style="width: 100%;">
              ${optionsHtml || `<option value="demo-project">demo-project</option>`}
            </select>
          </div>

          <div>
            <label class="form-label" for="wiki-ai-model-select">Local AI Model</label>
            <select id="wiki-ai-model-select" class="form-select" style="width: 100%;">
              <option value="qwen2.5-coder:7b" ${state.wikiAiSelectedModel === "qwen2.5-coder:7b" ? "selected" : ""}>qwen2.5-coder:7b (Recommended - Default Local Coder)</option>
              <option value="qwen2.5-coder" ${state.wikiAiSelectedModel === "qwen2.5-coder" ? "selected" : ""}>qwen2.5-coder (Standard)</option>
              <option value="llama3.2:3b" ${state.wikiAiSelectedModel === "llama3.2:3b" ? "selected" : ""}>llama3.2:3b (Fast Summary)</option>
              <option value="qwen2.5-coder:14b" ${state.wikiAiSelectedModel === "qwen2.5-coder:14b" ? "selected" : ""}>qwen2.5-coder:14b (Heavy Synthesis)</option>
            </select>
          </div>

          <label class="row-inline" style="gap:0.5rem; cursor:pointer; font-size:0.85rem; user-select:none;">
            <input type="checkbox" id="wiki-ai-overwrite-checkbox" ${state.wikiAiOverwrite ? "checked" : ""} />
            <span>Overwrite existing doc page if it already exists in <code>docs/</code></span>
          </label>
        </div>

        ${
          state.wikiAiStatusMessage
            ? `<div style="padding:0.6rem 0.8rem; border-radius:var(--wiki-radius-sm); margin-block-end:0.75rem; font-size:0.85rem; background:var(--wiki-surface); border:1px solid var(--wiki-border);">
                ${escapeHtml(state.wikiAiStatusMessage)}
              </div>`
            : ""
        }

        ${
          state.wikiAiOutput
            ? `<pre style="max-height:160px; overflow-y:auto; padding:0.6rem; background:#11141a; border-radius:var(--wiki-radius-sm); font-family:var(--wiki-font-mono); font-size:0.75rem; white-space:pre-wrap; margin-block-end:0.75rem;">${escapeHtml(state.wikiAiOutput)}</pre>`
            : ""
        }

        <div class="row-between" style="border-block-start: 1px solid var(--wiki-border); padding-block-start: 0.75rem;">
          <button type="button" class="btn btn--sm" id="close-wiki-ai-modal-cancel-btn">Close</button>
          <div class="row-inline" style="gap:0.5rem;">
            <button
              type="button"
              class="btn btn--sm btn--primary"
              id="run-wiki-ai-build-btn"
              ${state.buildingWikiAi ? "disabled" : ""}
            >
              ${state.buildingWikiAi ? "Generating Documentation with AI..." : "Run AI Documentation Builder"}
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderWikiTab(): string {
  const h = state.health;
  const cfg = state.config;
  if (!h || !cfg) return "";

  const wd = state.wikiDetails;
  const docCountStr = wd?.doc_count ? `${wd.doc_count} Docs` : "74 Docs";
  const catalogCountStr = wd?.catalog_count ? `${wd.catalog_count} Projects` : "74 Projects";

  if (!h.wiki_reachable || !h.wiki_url) {
    return `
      <section class="panel-card" style="margin:1.25rem;">
        <div class="panel-header">
          <h2 class="panel-title"><img src="${bearBuiltLogoUrl}" alt="BenchBear" style="height:1.6rem; width:auto; vertical-align:middle; margin-inline-end:0.5rem;" />BenchBear Project Wiki &amp; Inventory Hub</h2>
          <span class="badge badge--bad">MkDocs & Sync API Offline</span>
        </div>
        <p class="muted">
          Kodiak includes the BenchBear and local AI documentation generator directly at <code>${escapeHtml(wd?.wiki_dir || cfg.wiki_dir || "./BenchBear")}</code>.
          The background MkDocs Material server, Sync API (port 8765), and BenchBear Inventory &amp; Barcode Hub (port 8090) are currently stopped.
        </p>
        <div class="row-inline" style="gap:0.75rem; margin-top:1rem; flex-wrap:wrap;">
          <button
            type="button"
            id="start-wiki-btn"
            class="btn btn--primary"
            ${state.startingWiki ? "disabled" : ""}
          >
            ${state.startingWiki ? "Starting BenchBear..." : "Start BenchBear Server"}
          </button>
          <button
            type="button"
            id="sync-wiki-btn"
            class="btn"
            ${state.syncingWiki ? "disabled" : ""}
          >
            ${state.syncingWiki ? "Syncing..." : "Sync Catalog Now"}
          </button>
          <button
            type="button"
            id="open-wiki-ai-modal-btn"
            class="btn btn--accent"
          >
            Build Wiki with AI
          </button>
          <button type="button" id="recheck-wiki-btn" class="btn">Re-check Connection</button>
        </div>
      </section>
      ${renderWikiAiModal()}
    `;
  }

  return `
    <div style="display:flex; flex-direction:column; block-size:100%; inline-size:100%;">
      <div class="row-between" style="padding:0.45rem 1.25rem; background:var(--wiki-surface); border-block-end:1px solid var(--wiki-border); font-size:0.82rem; gap:0.5rem; flex-wrap:wrap;">
        <div class="row-inline" style="gap:0.6rem; align-items:center;">
          <span class="badge badge--good" title="MkDocs HTTP Live">Wiki Live</span>
          <code class="mono" style="font-size:0.8rem;">${escapeHtml(h.wiki_url)}</code>
          ${wd?.api_reachable ? `<span class="badge badge--neutral" title="Sync & Asset API on port 8765">API :8765</span>` : ""}
          ${
            wd?.inventory_reachable
              ? `<span class="badge badge--good" title="${escapeHtml(
                  `BenchBear Inventory Hub live on port 8090 (${wd.inventory_parts_count ?? 0} SKUs, ${wd.inventory_locations_count ?? 0} bins, ${wd.inventory_suppliers_count ?? 0} suppliers, ${wd.inventory_boms_count ?? 0} BOMs)`
                )}">Inventory :8090${wd.inventory_parts_count != null ? ` (${wd.inventory_parts_count})` : ""}</span>`
              : ""
          }
          <span class="badge badge--neutral" title="Cataloged Project Docs">${escapeHtml(docCountStr)} • ${escapeHtml(catalogCountStr)}</span>
        </div>
        <div class="row-inline" style="gap:0.4rem; align-items:center;">
          <button type="button" id="open-wiki-ai-modal-btn" class="btn btn--sm btn--primary" title="Generate or refresh project docs with Ollama">
            AI Build Doc
          </button>
          <button type="button" id="open-wiki-inventory-btn" class="btn btn--sm" title="Open BenchBear Inventory, Locations, Suppliers & Barcodes in iframe">
            Inventory Hub
          </button>
          <button type="button" id="sync-wiki-btn" class="btn btn--sm" ${state.syncingWiki ? "disabled" : ""} title="Refresh catalog and mkdocs navigation">
            ${state.syncingWiki ? "Syncing..." : "Sync Catalog"}
          </button>
          <button type="button" id="rebuild-wiki-assets-btn" class="btn btn--sm" ${state.rebuildingWikiAssets ? "disabled" : ""} title="Index PDFs, manuals, schematics">
            ${state.rebuildingWikiAssets ? "Indexing..." : "Rebuild Assets"}
          </button>
          <button type="button" id="reload-wiki-iframe-btn" class="btn btn--sm" title="Reload embedded iframe">Reload</button>
          <button type="button" id="stop-wiki-btn" class="btn btn--sm btn--danger" ${state.stoppingWiki ? "disabled" : ""} title="Stop background server">Stop</button>
          ${
            wd?.inventory_reachable && wd.inventory_url
              ? `<a href="${escapeHtml(wd.inventory_url)}" target="_blank" rel="noopener noreferrer" class="btn btn--sm" title="Open BenchBear Inventory Hub directly in system browser" style="text-decoration:none;">Hub :8090</a>`
              : ""
          }
          <a href="${escapeHtml(h.wiki_url)}" target="_blank" rel="noopener noreferrer" class="btn btn--sm" title="Open in system browser" style="text-decoration:none;">External</a>
        </div>
      </div>
      <iframe
        id="benchbear-iframe"
        class="wiki-iframe"
        src="${escapeHtml(h.wiki_url)}"
        title="BenchBear"
      ></iframe>
    </div>
    ${renderWikiAiModal()}
  `;
}

function getCanonicalCascadeOrder(cfg: AppConfig): string[] {
  const allIds = ["primary", ...(cfg.alt_provider?.map((p) => p.name) ?? [])];
  const existing = (cfg.cascade?.order ?? []).filter((id) => allIds.includes(id));
  for (const id of allIds) {
    if (!existing.includes(id)) {
      existing.push(id);
    }
  }
  return existing;
}

function renderCascadeOrderList(cfg: AppConfig): string {
  const allProviders = [
    { id: "primary", name: "Lumo (Primary Cloud)", tier: cfg.tier || "medium" },
    ...(cfg.alt_provider ?? []).map((p) => ({
      id: p.name,
      name: `${p.name} (Alternate)`,
      tier: p.tier || "medium",
    })),
  ];

  const canonicalOrder = getCanonicalCascadeOrder(cfg);
  const orderedList: Array<{ id: string; name: string; tier: string }> = [];
  for (const id of canonicalOrder) {
    const found = allProviders.find((p) => p.id === id);
    if (found) {
      orderedList.push(found);
    }
  }

  if (orderedList.length === 0) {
    return `<p class="muted">No providers configured for cascade.</p>`;
  }

  return orderedList
    .map(
      (item, idx) => `
      <div class="cascade-order-item" data-provider-id="${escapeHtml(item.id)}">
        <div class="row-inline">
          <span class="badge badge--neutral">#${idx + 1}</span>
          <strong>${escapeHtml(item.name)}</strong>
          <span class="badge">Tier: ${escapeHtml(item.tier)}</span>
          ${item.id === "primary" ? `<span class="badge badge--ok">Zero-Access</span>` : ""}
        </div>
        <div class="row-inline">
          <button
            type="button"
            class="btn btn--sm btn-cascade-up"
            data-idx="${idx}"
            ${idx === 0 ? "disabled" : ""}
            title="Move earlier in failover order"
          >▲ Up</button>
          <button
            type="button"
            class="btn btn--sm btn-cascade-down"
            data-idx="${idx}"
            ${idx === orderedList.length - 1 ? "disabled" : ""}
            title="Move later in failover order"
          >▼ Down</button>
        </div>
      </div>
    `
    )
    .join("");
}

function renderHardwareCard(hw: HardwareProfile | null): string {
  if (!hw) {
    return `
      <div class="panel-card" style="grid-column: 1 / -1; margin-block-end: 0.75rem; padding: 0.75rem 1rem;">
        <span class="muted" style="font-size: 0.85rem;">Hardware evaluation in progress...</span>
      </div>
    `;
  }

  const tierBadgeClass =
    hw.hardware_tier === "Tier4Workstation"
      ? "badge--accent"
      : hw.hardware_tier === "Tier3Performance"
      ? "badge--ok"
      : hw.hardware_tier === "Tier2Mid"
      ? "badge--neutral"
      : "badge--warn";

  const vramText = hw.gpu
    ? `${(hw.gpu.vram_total_mb / 1024).toFixed(1)} GB VRAM (${(hw.gpu.vram_free_mb / 1024).toFixed(1)} GB free)`
    : "Shared System Memory (Integrated/CPU)";

  return `
    <div class="panel-card" style="grid-column: 1 / -1; margin-block-end: 0.75rem; padding: 0.85rem 1.1rem; border: 1px solid var(--color-border); border-radius: var(--radius-sm);">
      <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; margin-block-end: 0.6rem;">
        <div>
          <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
            <strong style="font-size: 0.95rem;">Host Hardware Profile & Recommendations</strong>
            <span class="badge ${tierBadgeClass}">${escapeHtml(hw.tier_label)}</span>
          </div>
          <p class="muted" style="font-size: 0.82rem; margin: 0.2rem 0 0 0;">
            ${escapeHtml(hw.tier_description)}
          </p>
        </div>
        <button type="button" id="btn-apply-hardware-models" class="btn btn--sm btn--primary" style="display: inline-flex; align-items: center; gap: 0.35rem;">
          <span>Adopt Recommended Models</span>
        </button>
      </div>

      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 0.6rem; font-size: 0.82rem; margin-block-end: 0.6rem;">
        <div style="background: var(--color-bg-base); padding: 0.45rem 0.65rem; border-radius: var(--radius-sm); border: 1px solid var(--color-border-subtle);">
          <span class="muted">GPU:</span> <strong>${escapeHtml(hw.gpu?.name || "Integrated / CPU-only")}</strong><br/>
          <span class="muted">VRAM:</span> <strong>${escapeHtml(vramText)}</strong>
        </div>
        <div style="background: var(--color-bg-base); padding: 0.45rem 0.65rem; border-radius: var(--radius-sm); border: 1px solid var(--color-border-subtle);">
          <span class="muted">System RAM:</span> <strong>${(hw.system_ram_total_mb / 1024).toFixed(1)} GB</strong> (${(hw.system_ram_available_mb / 1024).toFixed(1)} GB avail)<br/>
          <span class="muted">Queue Concurrency:</span> <strong style="text-transform: capitalize;">${escapeHtml(hw.recommended_models.concurrency_mode.replace("_", " "))}</strong>
        </div>
        <div style="background: var(--color-bg-base); padding: 0.45rem 0.65rem; border-radius: var(--radius-sm); border: 1px solid var(--color-border-subtle);">
          <span class="muted">Fast Model:</span> <code>${escapeHtml(hw.recommended_models.fast_model)}</code><br/>
          <span class="muted">Coder / Deep:</span> <code>${escapeHtml(hw.recommended_models.coder_model)}</code> / <code>${escapeHtml(hw.recommended_models.heavy_model)}</code>
        </div>
      </div>

      <div style="background: rgba(255, 122, 24, 0.08); border-left: 3px solid var(--color-accent); padding: 0.45rem 0.65rem; border-radius: 0 var(--radius-sm) var(--radius-sm) 0; font-size: 0.82rem;">
        <strong>Hardware Rationale:</strong> ${escapeHtml(hw.recommended_models.rationale)}
      </div>
    </div>
  `;
}

function renderSettingsTab(): string {
  const cfg = state.config!;
  const editingIdx = state.editingAltProviderIdx;
  const editingProv =
    editingIdx !== null && cfg.alt_provider && cfg.alt_provider[editingIdx]
      ? cfg.alt_provider[editingIdx]
      : null;
  const draft = editingProv
    ? {
        preset: getPresetForProvider(editingProv),
        name: editingProv.name,
        base_url: editingProv.base_url,
        api_key: editingProv.api_key,
        tier: editingProv.tier || "medium",
        model: editingProv.model,
        max_context_chars: editingProv.max_context_chars,
      }
    : state.altProviderFormDraft;
  const currentPreset = draft ? draft.preset : "";
  const liveFetched = currentPreset && state.fetchedModelsForPreset[currentPreset]
    ? state.fetchedModelsForPreset[currentPreset]
    : (draft && draft.base_url && state.fetchedModelsForPreset[draft.base_url]
      ? state.fetchedModelsForPreset[draft.base_url]
      : null);
  const modelOptions = liveFetched
    ? liveFetched.map((m) => ({ id: m, label: m }))
    : (currentPreset && PRESET_MODELS[currentPreset] ? PRESET_MODELS[currentPreset] : []);

  return `
    <!-- Appearance & Theme -->
    <section class="panel-card" id="appearance-settings-section">
      <div class="panel-header">
        <div class="row-inline">
          <h2 class="panel-title">Appearance & Theme</h2>
          <span class="badge badge--neutral">${
            (() => {
              const p = getThemePreference();
              if (p === "system") return `Match System (Currently ${getSystemColorScheme() === "dark" ? "Dark" : "Light"})`;
              return p === "dark" ? "Dark" : "Light";
            })()
          }</span>
        </div>
        <span class="muted">Choose Light, Dark, or Match System (follows your OS color scheme automatically).</span>
      </div>
      <div class="row-inline" style="gap:0.5rem; flex-wrap:wrap;">
        <button type="button" class="btn btn--sm ${getThemePreference() === "system" ? "btn--primary" : ""}" data-theme-pref="system">
          Match System (Currently ${getSystemColorScheme() === "dark" ? "Dark" : "Light"})
        </button>
        <button type="button" class="btn btn--sm ${getThemePreference() === "light" ? "btn--primary" : ""}" data-theme-pref="light">
          Light
        </button>
        <button type="button" class="btn btn--sm ${getThemePreference() === "dark" ? "btn--primary" : ""}" data-theme-pref="dark">
          Dark
        </button>
      </div>
    </section>

    <!-- Software Updates (GitHub Releases) -->
    <section class="panel-card" id="updates-settings-section">
      <div class="panel-header">
        <div class="row-inline">
          <h2 class="panel-title">Software Updates (GitHub Releases)</h2>
          ${
            state.updateCheck
              ? state.updateCheck.update_available
                ? `<span class="badge badge--warn">Update Available: v${escapeHtml(state.updateCheck.latest_version)}</span>`
                : `<span class="badge badge--ok">Up to Date (v${escapeHtml(state.updateCheck.current_version)})</span>`
              : `<span class="badge badge--neutral">Not Checked</span>`
          }
        </div>
        <span class="muted">Optional check against Aureustaur/Kodiak releases with SHA-256 verification. Off by default.</span>
      </div>
      <div style="display:flex; flex-direction:column; gap:0.7rem;">
        <label class="row-inline" style="cursor:pointer;">
          <input type="checkbox" id="cfg-check-for-updates" ${cfg.check_for_updates ? "checked" : ""} />
          <span>Check GitHub Releases for updates on startup (opt-in)</span>
        </label>
        <div class="row-inline" style="gap:0.5rem; flex-wrap:wrap;">
          <button type="button" id="check-updates-now-btn" class="btn btn--sm btn--primary" ${state.updateChecking ? "disabled" : ""}>
            ${state.updateChecking ? "Checking GitHub..." : "Check for Updates Now"}
          </button>
          ${
            cfg.skipped_update_version
              ? `<button type="button" id="clear-skipped-update-btn" class="btn btn--sm">Clear Skipped Version (v${escapeHtml(cfg.skipped_update_version)})</button>`
              : ""
          }
        </div>
        ${
          state.updateError
            ? `<div class="stage-alert"><span><strong>Update Check Error:</strong> ${escapeHtml(state.updateError)}</span></div>`
            : ""
        }
        ${
          (() => {
            const u = state.updateCheck;
            if (!u) return "";
            const hasCompanionWikiAsset =
              (u.platform_kind === "arch" || u.platform_kind === "debian") &&
              u.all_assets.some((a) => a.is_companion_wiki);
            const selectedAssets = getSelectedUpdateAssets(u, state.updateIncludeWiki);
            const publishedShort = u.published_at ? u.published_at.slice(0, 10) : "unknown date";

            return `
              <div style="padding:0.75rem 1rem; background:var(--wiki-surface); border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); display:flex; flex-direction:column; gap:0.55rem;">
                <div class="row-between" style="flex-wrap:wrap; gap:0.5rem; font-size:0.84rem;">
                  <span>
                    <strong>Installed:</strong> v${escapeHtml(u.current_version)} |
                    <strong>Latest:</strong> v${escapeHtml(u.latest_version)} (${escapeHtml(publishedShort)}) |
                    <strong>Platform:</strong> ${escapeHtml(u.detected_platform)}
                  </span>
                  <a href="${escapeHtml(u.release_url)}" target="_blank" rel="noopener" class="muted">View Release Page</a>
                </div>
                ${
                  u.update_available
                    ? `<div class="diff-view" style="max-block-size:10rem; overflow-y:auto; white-space:pre-wrap; font-size:0.78rem;">${escapeHtml(u.notes_summary || u.release_name)}</div>
                       ${
                         hasCompanionWikiAsset
                           ? `<label class="row-inline" style="font-size:0.82rem; cursor:pointer;">
                                <input type="checkbox" id="update-include-wiki-toggle" ${state.updateIncludeWiki ? "checked" : ""} />
                                <span>Include companion <code>kodiak-benchbear</code> package</span>
                              </label>`
                           : ""
                       }
                       <div style="font-size:0.8rem;" class="muted">
                         <strong>Packages to download (${selectedAssets.length}):</strong>
                         ${
                           selectedAssets.length === 0
                             ? "<span>No matching asset found for detected platform.</span>"
                             : selectedAssets
                                 .map(
                                   (a) =>
                                     `<div class="mono" style="margin-top:0.2rem;">- ${escapeHtml(a.name)} (${escapeHtml(formatAssetSizeMb(a.size))})${a.sha256 ? " [SHA-256 available]" : ""}</div>`
                                 )
                                 .join("")
                         }
                       </div>
                       <div class="row-inline" style="gap:0.5rem; flex-wrap:wrap;">
                         <button type="button" id="download-update-btn" class="btn btn--sm btn--primary" ${state.updateDownloading || selectedAssets.length === 0 ? "disabled" : ""}>
                           ${state.updateDownloading ? "Downloading & Verifying..." : "Download & Verify Update"}
                         </button>
                         <button type="button" id="skip-update-btn" class="btn btn--sm">Skip v${escapeHtml(u.latest_version)}</button>
                       </div>`
                    : `<div class="muted" style="font-size:0.82rem;">You are running the latest Kodiak release (v${escapeHtml(u.current_version)}).</div>`
                }
              </div>
            `;
          })()
        }
        ${
          (() => {
            const d = state.updateDownloadResult;
            if (!d) return "";
            return `
              <div style="padding:0.75rem 1rem; background:var(--wiki-surface); border:1px solid var(--status-ok); border-radius:var(--wiki-radius-sm); display:flex; flex-direction:column; gap:0.5rem;">
                <div class="row-between" style="flex-wrap:wrap; gap:0.4rem;">
                  <strong style="font-size:0.86rem;">Downloaded v${escapeHtml(d.version)}</strong>
                  <span class="badge badge--ok">Saved to Update Folder</span>
                </div>
                <div class="mono muted" style="font-size:0.76rem; word-break:break-all;">${escapeHtml(d.download_dir)}</div>
                <div style="display:flex; flex-direction:column; gap:0.25rem;">
                  ${d.files
                    .map(
                      (f) => `<div style="font-size:0.78rem;" class="row-inline">
                        <span class="badge ${f.sha256_verified ? "badge--ok" : "badge--neutral"}">${f.sha256_verified ? "SHA-256 Verified" : "No Reference Digest"}</span>
                        <span class="mono">${escapeHtml(f.name)}</span>
                        <span class="muted mono">(${escapeHtml(f.computed_sha256.slice(0, 16))}...)</span>
                      </div>`
                    )
                    .join("")}
                </div>
                ${
                  d.install_command
                    ? `<div style="display:flex; flex-direction:column; gap:0.35rem;">
                        <span class="muted" style="font-size:0.78rem;">Run in your terminal to install (Kodiak never invokes sudo or package managers):</span>
                        <div class="diff-view mono" style="font-size:0.76rem; white-space:pre-wrap; word-break:break-all;">${escapeHtml(d.install_command)}</div>
                      </div>`
                    : ""
                }
                <div class="row-inline" style="gap:0.5rem; flex-wrap:wrap;">
                  <button type="button" id="open-update-dir-btn" class="btn btn--sm">Open Download Folder</button>
                  ${
                    d.install_command
                      ? `<button type="button" id="copy-update-cmd-btn" class="btn btn--sm btn--primary">Copy Install Command</button>`
                      : ""
                  }
                  ${
                    d.can_launch_installer && d.primary_installer_path
                      ? `<button type="button" id="launch-update-installer-btn" class="btn btn--sm btn--primary">Launch Installer</button>`
                      : ""
                  }
                </div>
              </div>
            `;
          })()
        }
      </div>
    </section>

    <!-- Lumo Bridge Authentication -->
    <section class="panel-card" id="lumo-auth-section">
      <div class="panel-header">
        <div class="row-inline">
          <h2 class="panel-title">Lumo Bridge Authentication</h2>
          ${
            state.lumoAuthStatus
              ? state.lumoAuthStatus.authenticated
                ? `<span class="badge badge--good">Authenticated</span>`
                : `<span class="badge badge--bad">Needs Re-auth</span>`
              : `<span class="badge badge--neutral">Not Checked</span>`
          }
          ${
            state.lumoAuthStatus?.cdp_reachable
              ? `<span class="badge badge--good">CDP :9222 Live</span>`
              : ""
          }
        </div>
        <span class="muted">Manage Proton Lumo browser session tokens for lumo-tamer directly inside Kodiak.</span>
      </div>
      <div style="display:flex; flex-direction:column; gap:0.75rem;">
        <div style="padding:0.75rem 1rem; background:var(--wiki-surface); border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm);">
          <div style="font-size:0.84rem;">
            <strong>Session Status:</strong>
            <span class="mono">${escapeHtml(state.lumoAuthStatus ? state.lumoAuthStatus.status_text : "Click 'Check Auth Status' to inspect lumo-tamer.")}</span>
          </div>
          ${
            state.lumoAuthStatus?.browser_available
              ? `<div class="muted" style="font-size:0.78rem; margin-top:0.25rem;">Detected browser: <span class="mono">${escapeHtml(state.lumoAuthStatus.browser_available)}</span></div>`
              : ""
          }
        </div>
        <div class="row-inline" style="gap:0.5rem; flex-wrap:wrap;">
          <button type="button" id="lumo-launch-browser-btn" class="btn btn--sm btn--primary" ${state.lumoAuthBusy ? "disabled" : ""}>
            1. Open Lumo Login Browser
          </button>
          <button type="button" id="lumo-complete-auth-btn" class="btn btn--sm" ${state.lumoAuthBusy ? "disabled" : ""}>
            ${state.lumoAuthBusy ? "Authenticating..." : "2. Extract Tokens & Restart Bridge"}
          </button>
          <button type="button" id="lumo-check-auth-btn" class="btn btn--sm" ${state.lumoAuthBusy ? "disabled" : ""}>
            Check Auth Status
          </button>
        </div>
        <p class="muted" style="margin:0; font-size:0.78rem;">
          Step 1 launches your browser with a persistent Kodiak profile on CDP port 9222 at <span class="mono">https://lumo.proton.me</span>. Log in there, then click Step 2 to extract tokens and restart <span class="mono">lumo-tamer</span>.
        </p>
        <label class="row-inline" style="gap:0.5rem; font-size:0.84rem; cursor:pointer; margin-top:0.25rem;">
          <input type="checkbox" id="cfg-stop-lumo-on-exit" ${cfg.stop_lumo_on_exit !== false ? "checked" : ""} />
          <span>Automatically stop lumo-tamer when Kodiak closes</span>
        </label>
      </div>
    </section>

    <!-- BenchBear & AI Documentation Hub Integration -->
    <section class="panel-card">
      <div class="panel-header">
        <div class="row-inline">
          <h2 class="panel-title"><img src="${bearBuiltLogoUrl}" alt="BenchBear" style="height:1.6rem; width:auto; vertical-align:middle; margin-inline-end:0.5rem;" />BenchBear Project Wiki &amp; Inventory Hub</h2>
          ${
            cfg.wiki_enabled !== false
              ? `<span class="badge badge--good">Enabled</span>`
              : `<span class="badge badge--neutral">Disabled (Button Hidden)</span>`
          }
          ${
            state.health?.wiki_reachable
              ? `<span class="badge badge--good">Live</span>`
              : `<span class="badge badge--bad">Offline</span>`
          }
        </div>
        <span class="muted">Local-first MkDocs Material documentation hub and offline Ollama AI document builder.</span>
      </div>

      <div style="display:flex; flex-direction:column; gap:0.9rem;">
        <div class="row-between" style="padding:0.75rem 1rem; background:var(--wiki-surface); border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); flex-wrap:wrap; gap:0.75rem; align-items:center;">
          <div style="flex:1 1 300px;">
            <strong>Feature Visibility & Status:</strong>
            <p class="muted" style="margin:0.25rem 0 0 0; font-size:0.8rem;">
              ${
                cfg.wiki_enabled !== false
                  ? "The BenchBear tab is active in Kodiak's top navigation bar."
                  : "The BenchBear tab is hidden. Enabling it restores the navigation tab and background services."
              }
            </p>
          </div>
          <div class="row-inline" style="gap:0.5rem; flex-wrap:wrap;">
            <button
              type="button"
              id="toggle-wiki-feature-btn"
              class="btn ${cfg.wiki_enabled !== false ? "btn--danger" : "btn--primary"}"
            >
              ${cfg.wiki_enabled !== false ? "Hide Wiki Tab (Disable Feature)" : "Show Wiki Tab (Enable Feature)"}
            </button>
            <button type="button" id="settings-open-wizard-btn" class="btn btn--accent">
              Run Setup Wizard
            </button>
          </div>
        </div>

        <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; font-size:0.82rem;">
          <div style="padding:0.65rem 0.85rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); background:rgba(0,0,0,0.15);">
            <span class="muted">Projects Directory (Shared):</span>
            <div class="mono" style="margin-top:0.25rem; word-break:break-all;"><strong>${escapeHtml(cfg.projects_dir || "~/Projects")}</strong></div>
          </div>
          <div style="padding:0.65rem 0.85rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); background:rgba(0,0,0,0.15);">
            <span class="muted">Wiki Application Path:</span>
            <div class="mono" style="margin-top:0.25rem; word-break:break-all;"><strong>${escapeHtml(cfg.wiki_dir || "./BenchBear")}</strong></div>
          </div>
        </div>

        ${
          cfg.wiki_enabled !== false
            ? `<div class="row-inline" style="gap:0.5rem; flex-wrap:wrap; align-items:center;">
                <button type="button" id="settings-sync-wiki-btn" class="btn btn--sm" ${state.syncingWiki ? "disabled" : ""}>
                  ${state.syncingWiki ? "Syncing Catalog..." : "Sync Projects Catalog"}
                </button>
                <button type="button" id="settings-rebuild-assets-btn" class="btn btn--sm" ${state.rebuildingWikiAssets ? "disabled" : ""}>
                  ${state.rebuildingWikiAssets ? "Rebuilding Assets..." : "Rebuild Assets & PDFs"}
                </button>
                ${
                  state.health?.wiki_reachable
                    ? `<button type="button" id="settings-stop-wiki-btn" class="btn btn--sm btn--danger" ${state.stoppingWiki ? "disabled" : ""}>Stop Server</button>`
                    : `<button type="button" id="settings-start-wiki-btn" class="btn btn--sm btn--primary" ${state.startingWiki ? "disabled" : ""}>Start Server</button>`
                }
                <button type="button" id="settings-open-ai-modal-btn" class="btn btn--sm btn--accent">AI Doc Builder</button>
              </div>`
            : ""
        }
      </div>
    </section>

    <!-- Project Whitelist & Per-Directory Grant Matrix -->
    <section class="panel-card">
      <div class="panel-header" id="settings-projects-toggle" style="cursor:pointer; user-select:none;" title="Click to collapse/expand">
        <div class="row-inline">
          <h2 class="panel-title">Project Whitelist & Grant Matrix</h2>
          <span class="badge badge--neutral">${cfg.whitelist.length}</span>
          ${renderCharterChip(2, "Human authority")}
        </div>
        <div class="row-inline">
          <span class="muted">Only whitelisted directories are readable/writable. Levels compose downward only.</span>
          <span class="mono muted" style="font-size:0.8rem; font-weight:600; padding:0.15rem 0.45rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm);">
            ${state.settingsProjectsCollapsed ? "▶ Expand" : "▼ Collapse"}
          </span>
        </div>
      </div>

      ${
        state.settingsProjectsCollapsed
          ? `<div class="row-between" style="padding:0.75rem 0.9rem; font-size:0.85rem; background:var(--wiki-surface); border-radius:var(--wiki-radius-sm); border:1px dashed var(--wiki-border);">
              <div class="row-inline" style="gap:0.55rem; align-items:center;">
                <span class="badge badge--ok">Active Project</span>
                <span class="mono"><strong>${escapeHtml(cfg.active_project || "(None selected)")}</strong></span>
              </div>
              <span class="muted">${cfg.whitelist.length} directories whitelisted &bull; Click "Expand" to manage directory grants</span>
            </div>`
          : `
      <div class="row-inline" style="align-items:flex-end;">
        <div class="form-field" style="flex:1 1 360px;">
          <label class="form-label" for="new-whitelist-path">Directory Path (absolute or ~/...)</label>
          <input
            type="text"
            id="new-whitelist-path"
            class="form-input"
            placeholder="e.g., ~/Projects/MyProject"
          />
        </div>
        <div class="form-field">
          <label class="form-label" for="new-whitelist-level">Grant Level</label>
          <select id="new-whitelist-level" class="form-select">
            <option value="READ">READ — Read & propose only; all writes queue</option>
            <option value="CREATE">CREATE — READ + create new files named in plan (never overwrite)</option>
            <option value="BUILD">BUILD — CREATE + mkdir + build/test commands</option>
            <option value="AUTONOMOUS">AUTONOMOUS — Full R/W/X inside tree (bounded by deny list)</option>
          </select>
        </div>
        <button type="button" id="add-whitelist-btn" class="btn btn--primary">+ Add to Whitelist</button>
        <button type="button" id="settings-new-project-btn" class="btn btn--accent" title="Create a new folder on disk and optionally add it to the whitelist">+ New Folder / Project</button>
        <button type="button" id="settings-rescan-projects-btn" class="btn btn--secondary ${state.rescanningProjects ? "is-spinning" : ""}" ${state.rescanningProjects ? "disabled" : ""}>↻ Rescan Directory</button>
      </div>

      ${
        cfg.whitelist.length === 0
          ? `<p class="muted">Whitelist is currently empty (<code>whitelist = []</code> by default).</p>`
          : `<div class="queue-grid">
              ${cfg.whitelist
                .map(
                  (entry, idx) => `
                  <div class="row-between" style="padding:0.65rem 0.9rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm);">
                    <div class="row-inline">
                      <span class="mono"><strong>${escapeHtml(entry.path)}</strong></span>
                      ${
                        cfg.active_project === entry.path
                          ? `<span class="badge badge--ok">Active Project</span>`
                          : `<button type="button" class="btn btn--sm set-active-proj-btn" data-path="${escapeHtml(
                              entry.path
                            )}">Set Active</button>`
                      }
                    </div>
                    <div class="row-inline">
                      <select class="form-select whitelist-level-select" data-idx="${idx}">
                        <option value="READ" ${entry.level === "READ" ? "selected" : ""}>READ</option>
                        <option value="CREATE" ${entry.level === "CREATE" ? "selected" : ""}>CREATE</option>
                        <option value="BUILD" ${entry.level === "BUILD" ? "selected" : ""}>BUILD</option>
                        <option value="AUTONOMOUS" ${
                          entry.level === "AUTONOMOUS" ? "selected" : ""
                        }>AUTONOMOUS</option>
                      </select>
                      <button type="button" class="btn btn--bad btn--sm remove-whitelist-btn" data-idx="${idx}">Remove</button>
                    </div>
                  </div>`
                )
                .join("")}
            </div>`
      }
      `
      }
    </section>

    <!-- Project Exclusion List -->
    <section class="panel-card">
      <div class="panel-header">
        <div class="row-inline">
          <h2 class="panel-title">Excluded Projects</h2>
          <span class="badge badge--neutral">${(cfg.exclusion_list ?? []).length}</span>
        </div>
        <span class="muted">Projects excluded from the sidebar listing. Right-click any project in the sidebar to exclude it, or restore it here.</span>
      </div>
      ${
        (cfg.exclusion_list ?? []).length === 0
          ? `<p class="muted" style="font-size:0.85rem; padding:0.5rem 0;">No projects currently excluded.</p>`
          : `<div class="queue-grid">
              ${(cfg.exclusion_list ?? [])
                .map(
                  (excludedPath) => `
                  <div class="row-between" style="padding:0.65rem 0.9rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); margin-bottom:0.4rem;">
                    <div class="row-inline" style="gap:0.5rem;">
                      <span class="mono"><strong>${escapeHtml(excludedPath)}</strong></span>
                    </div>
                    <button type="button" class="btn btn--sm restore-excluded-btn" data-restore-path="${escapeHtml(excludedPath)}" title="Restore to sidebar project listing">
                      ↺ Restore
                    </button>
                  </div>`
                )
                .join("")}
            </div>`
      }
    </section>

    <!-- Cloud & Providers ([[alt_provider]]) -->
    <section class="panel-card ${editingProv ? "is-editing" : ""}" id="edit-alt-provider-panel">
      <div class="panel-header">
        <div class="row-inline">
          <h2 class="panel-title">Cloud & Providers ([[alt_provider]])</h2>
          ${renderCharterChip(1, "Your files stay home")}
        </div>
        <span class="muted">Configured OpenAI-compatible endpoints for standby & failover cascade.</span>
      </div>
      <p class="muted" style="margin:0 0 0.75rem 0; font-size:0.85rem;">
        Alternate providers are standby endpoints invoked when cloud quota is exhausted or via automated failover cascade. ${renderCharterChip(1, "Privacy Note")}
      </p>

      <div class="row-between" style="margin-top:0.6rem; align-items:center;">
        <h3 id="edit-alt-provider-heading" style="margin:0; font-size:0.95rem; font-weight:600;">
          ${editingProv ? `Edit Alternate Provider (${escapeHtml(editingProv.name)})` : "Add Alternate Provider"}
        </h3>
        ${editingProv ? `<button type="button" id="cancel-edit-alt-provider-btn" class="btn btn--sm">Cancel Edit</button>` : ""}
      </div>

      <div class="alt-provider-form">
        <!-- Row 1: Preset, Name, Tier, Max Chars -->
        <div class="alt-provider-form__row">
          <div class="form-field">
            <label class="form-label" for="new-alt-preset">Preset</label>
            <select id="new-alt-preset" class="form-select">
              <option value="" ${!currentPreset ? "selected" : ""}>-- Choose Preset --</option>
              <option value="gemini" ${currentPreset === "gemini" ? "selected" : ""}>Gemini (OpenAI-compat)</option>
              <option value="lumo" ${currentPreset === "lumo" ? "selected" : ""}>Lumo (lumo-tamer bridge)</option>
              <option value="groq" ${currentPreset === "groq" ? "selected" : ""}>Groq</option>
              <option value="openrouter" ${currentPreset === "openrouter" ? "selected" : ""}>OpenRouter</option>
              <option value="ollama" ${currentPreset === "ollama" ? "selected" : ""}>Self-hosted Ollama</option>
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="new-alt-name">Name</label>
            <input type="text" id="new-alt-name" class="form-input" value="${draft ? escapeHtml(draft.name) : ""}" placeholder="e.g. Gemini" />
          </div>
          <div class="form-field">
            <label class="form-label" for="new-alt-tier">Tier</label>
            <select id="new-alt-tier" class="form-select">
              <option value="low" ${draft?.tier === "low" ? "selected" : ""}>Low (Fast / Cheap)</option>
              <option value="medium" ${!draft?.tier || draft?.tier === "medium" ? "selected" : ""}>Medium (Standard)</option>
              <option value="high" ${draft?.tier === "high" ? "selected" : ""}>High (Premium / Deep)</option>
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="new-alt-max-chars">Max Context Chars</label>
            <input type="number" id="new-alt-max-chars" class="form-input" value="${draft?.max_context_chars ? draft.max_context_chars : ""}" placeholder="Optional (e.g. 128000)" />
          </div>
        </div>

        <!-- Row 2: Base URL and API Key -->
        <div class="alt-provider-form__row--split">
          <div class="form-field">
            <label class="form-label" for="new-alt-url">Base URL</label>
            <input type="text" id="new-alt-url" class="form-input" value="${draft ? escapeHtml(draft.base_url) : ""}" placeholder="https://generativelanguage.googleapis.com/v1beta/openai/" />
          </div>
          <div class="form-field">
            <label class="form-label" for="new-alt-key">API Key</label>
            <input type="password" id="new-alt-key" class="form-input" value="${draft ? escapeHtml(draft.api_key) : ""}" placeholder="API key (stored locally)" />
          </div>
        </div>

        <!-- Row 3: Model Selection & Live Fetch -->
        <div class="form-field">
          <div class="row-between" style="align-items:center; margin-bottom:0.25rem;">
            <label class="form-label" for="new-alt-model" style="margin:0;">Model ID / Agent</label>
            <button
              type="button"
              id="fetch-live-models-btn"
              class="btn btn--sm"
              style="font-size:0.75rem; padding:0.2rem 0.65rem;"
              title="Query the provider API (Google ModelService.ListModels, Groq, Ollama, etc.) to list active live models"
              ${state.fetchingLiveModels ? "disabled" : ""}
            >
              ${state.fetchingLiveModels ? "Fetching live models..." : "↻ Fetch Live Models"}
            </button>
          </div>
          <div style="display:flex; gap:0.5rem; align-items:center;">
            <select id="new-alt-model-select" class="form-select" style="flex:1 1 50%;">
              ${
                modelOptions.length > 0
                  ? modelOptions
                      .map(
                        (m) =>
                          `<option value="${escapeHtml(m.id)}" ${
                            (draft ? draft.model : "") === m.id ? "selected" : ""
                          }>${escapeHtml(m.label)}</option>`
                      )
                      .join("") +
                    `<option value="__custom__" ${
                      draft && !modelOptions.some((m) => m.id === draft.model) ? "selected" : ""
                    }>Custom Model ID...</option>`
                  : `<option value="__custom__" selected>Custom / Enter ID below...</option>`
              }
            </select>
            <input
              type="text"
              id="new-alt-model"
              class="form-input"
              style="flex:1 1 50%; min-width:140px;"
              value="${draft ? escapeHtml(draft.model) : ""}"
              placeholder="e.g. gemini-3.0-flash"
            />
          </div>
          <div id="fetch-models-status-msg" style="font-size:0.78rem; margin-top:0.3rem;">
            ${state.fetchModelsStatus || ""}
          </div>
        </div>

        <!-- Row 4: Actions -->
        <div class="alt-provider-form__actions">
          ${
            editingProv
              ? `<button type="button" id="save-alt-provider-btn" class="btn btn--primary" style="min-width:140px;">Save Changes</button>
                 <button type="button" id="cancel-edit-alt-provider-bottom-btn" class="btn btn--neutral">Cancel</button>`
              : `<button type="button" id="add-alt-provider-btn" class="btn btn--primary" style="min-width:160px;">+ Add Provider</button>`
          }
        </div>
      </div>

      ${
        !cfg.alt_provider || cfg.alt_provider.length === 0
          ? `<p class="muted" style="margin-top:0.75rem;">No alternate providers configured. Standby failover and Choice Cards will offer Defer and Local options only.</p>`
          : `<div class="queue-grid" style="margin-top:0.75rem;">
              ${cfg.alt_provider
                .map(
                  (p, idx) => `
                  <div class="row-between" style="padding:0.65rem 0.9rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); gap:0.75rem; align-items:flex-start;">
                    <div style="display:flex; flex-direction:column; gap:0.3rem; flex:1;">
                      <div class="row-inline">
                        <span class="badge badge--neutral"><strong>${escapeHtml(p.name)}</strong></span>
                        <span class="badge">Tier: ${escapeHtml(p.tier || "medium")}</span>
                        <span class="badge">Model: ${escapeHtml(p.model)}</span>
                        <span class="mono muted">${escapeHtml(p.base_url)}</span>
                        ${p.max_context_chars ? `<span class="badge badge--neutral">Max: ${p.max_context_chars} chars</span>` : ""}
                      </div>
                      <div class="muted" style="font-size:0.8rem;">
                        Endpoint slot: completion queries to <code>${escapeHtml(p.base_url)}</code> with model <code>${escapeHtml(p.model)}</code>.
                      </div>
                      <div id="test-provider-result-${idx}" style="font-size:0.8rem; margin-top:0.2rem;"></div>
                    </div>
                    <div class="row-inline" style="align-self:center;">
                      <button type="button" class="btn btn--sm test-alt-provider-btn" data-idx="${idx}">
                        Test connection
                      </button>
                      <button type="button" class="btn btn--sm edit-alt-provider-btn" data-idx="${idx}">
                        Edit
                      </button>
                      <button type="button" class="btn btn--bad btn--sm remove-alt-provider-btn" data-idx="${idx}">Remove</button>
                    </div>
                  </div>`
                )
                .join("")}
            </div>`
      }

      <!-- Failover cascade panel (§2) -->
      <div style="margin-top:1.25rem; border-top:1px solid var(--wiki-border); padding-top:1rem;">
        <div class="panel-header" style="margin-bottom:0.4rem;">
          <div class="row-inline">
            <h3 style="margin:0; font-size:1rem; font-weight:600;">Failover Cascade</h3>
            <span class="badge ${cfg.cascade?.enabled ? "badge--ok" : "badge--neutral"}">
              ${cfg.cascade?.enabled ? "Enabled" : "Disabled (Default)"}
            </span>
          </div>
          <span class="muted" style="font-size:0.8rem;">Ordered failover when cloud quota or retryable errors occur</span>
        </div>

        <div class="stage-alert" style="margin-bottom:0.75rem;">
          <div>
            <strong>Privacy Governance:</strong> Automatic failover sends task prompts to providers further down this list without asking each time. Alternate providers do not inherit the privacy guarantee — see ${renderCharterChip(1, "Your files stay home")}.
          </div>
          <label style="display:flex; align-items:center; gap:0.5rem; margin-top:0.35rem; cursor:pointer;">
            <input type="checkbox" id="cfg-cascade-consent" ${cfg.cascade?.consent ? "checked" : ""} />
            <span><strong>Explicit Consent:</strong> I understand and consent to automatic failover routing task prompts to alternate providers.</span>
          </label>
        </div>

        <div style="margin-bottom:0.75rem;">
          <label class="row-inline" style="cursor:pointer;">
            <input type="checkbox" id="cfg-cascade-enabled" ${cfg.cascade?.enabled ? "checked" : ""} />
            <span><strong>Enable Cascade:</strong> Automatically try standby providers in sequence before falling back to manual Choice Card.</span>
          </label>
        </div>

        <div class="muted" style="font-size:0.8rem; margin-bottom:0.4rem;">
          Failover evaluation sequence (top to bottom):
        </div>
        <div class="queue-grid" id="cascade-order-list">
          ${renderCascadeOrderList(cfg)}
        </div>
      </div>

      <!-- Setup guides collapsible -->
      <details style="margin-top:1rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); background:var(--wiki-surface); padding:0.5rem 0.75rem;">
        <summary style="cursor:pointer; font-weight:600; padding:0.25rem 0;">Setup Guides (Lumo, Gemini, Alternate Providers & Privacy)</summary>
        <div style="display:flex; flex-direction:column; gap:0.75rem; margin-top:0.5rem; font-size:0.85rem; line-height:1.45;">
          <div>
            <strong>1. Lumo via lumo-tamer (Primary Cloud)</strong>
            <p style="margin:0.25rem 0 0 0;" class="muted">
              Lumo is Proton's privacy-first language model. <code>lumo-tamer</code> is a local bridge listening on <code>http://127.0.0.1:3003/v1</code> translating OpenAI chat completions to Proton's internal API. Tiers: Standard (<code>lumo</code>), Lite (<code>lumo-lite</code>), Max (<code>lumo-max</code>). Pre-wired out of the box.
            </p>
          </div>
          <div>
            <strong>2. Gemini via OpenAI-Compatible Endpoint</strong>
            <p style="margin:0.25rem 0 0 0;" class="muted">
              Google Gemini offers an OpenAI-compatible endpoint at <code>https://generativelanguage.googleapis.com/v1beta/openai/</code>.
              <br/>• <strong>Tier Low (Fast/Efficient):</strong> <code>gemini-3.0-flash</code>
              <br/>• <strong>Tier High (Deep Reasoning):</strong> <code>gemini-1.5-pro</code>
              <br/>Use your Google AI Studio API key. Stored locally in <code>~/.config/kodiak/config.toml</code>.
            </p>
          </div>
          <div>
            <strong>3. Any OpenAI-Compatible Endpoint (Standby)</strong>
            <p style="margin:0.25rem 0 0 0;" class="muted">
              You can configure any API endpoint that speaks OpenAI JSON (<code>POST /chat/completions</code>).
              <br/>• <strong>Self-hosted Ollama</strong>: URL <code>http://192.168.1.x:11434/v1</code>, Key: <code>ollama</code>, Model: e.g. <code>qwen2.5-coder:14b</code>.
              <br/>• <strong>Groq / OpenRouter</strong>: URL <code>https://api.groq.com/openai/v1</code> or <code>https://openrouter.ai/api/v1</code>, Key: your secret API key, Model: e.g. <code>llama-3.3-70b-versatile</code>.
            </p>
          </div>
          <div>
            <strong>4. Privacy Governance (The Charter vs Alternate Providers)</strong>
            <p style="margin:0.25rem 0 0 0;" class="muted">
              Kodiak's core privacy rule ensures raw file dumps never leave your machine, and only Proton's zero-access privacy infrastructure handles default cloud plan generation. <strong>Alternate providers do not inherit the privacy guarantee</strong>: when you choose an alternate provider on a Choice Card or via cascade, your task prompt and plan context are transmitted to that provider. (See ${renderCharterChip(1, "Tenet 1")} and ${renderCharterChip(5, "Tenet 5")}).
            </p>
          </div>
        </div>
      </details>
    </section>

    <!-- Diagnostics & Run Logs (§3) -->
    <section class="panel-card" id="settings-diagnostics-panel">
      <div class="panel-header">
        <div class="row-inline">
          <h2 class="panel-title">Diagnostics & Run Logs</h2>
          ${renderCharterChip(6, "Paper trail")}
        </div>
        <span class="muted">Structured per-run logs saved to <code>~/.local/share/kodiak/runs/&lt;task-id&gt;/run.log</code></span>
      </div>
      <p class="muted" style="margin:0 0 0.75rem 0; font-size:0.85rem;">
        Captures stage transitions, model routing, memory delivery chips, cascade attempts, and error classifications concurrently with the Live Event Ticker. Retention pruning cleans oldest run logs only — task history and decision journals are never touched.
      </p>

      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:0.85rem;">
        <div class="form-field">
          <label class="form-label" for="cfg-run-log-level">Log Level</label>
          <select id="cfg-run-log-level" class="form-select">
            <option value="debug" ${cfg.run_log_level === "debug" ? "selected" : ""}>debug (verbose, payloads & timings)</option>
            <option value="info" ${(cfg.run_log_level ?? "info") === "info" ? "selected" : ""}>info (default)</option>
            <option value="warn" ${cfg.run_log_level === "warn" ? "selected" : ""}>warn</option>
            <option value="error" ${cfg.run_log_level === "error" ? "selected" : ""}>error</option>
          </select>
        </div>

        <div class="form-field">
          <label class="form-label" for="cfg-run-log-max-mb">Max Log Storage (MB)</label>
          <input
            type="number"
            id="cfg-run-log-max-mb"
            class="form-input"
            min="5"
            max="1000"
            value="${cfg.run_log_max_mb ?? 50}"
          />
        </div>

        <div class="form-field">
          <label class="form-label" for="cfg-run-log-keep-runs">Keep Maximum Runs</label>
          <input
            type="number"
            id="cfg-run-log-keep-runs"
            class="form-input"
            min="1"
            max="500"
            value="${cfg.run_log_keep_runs ?? 20}"
          />
        </div>
      </div>
    </section>

    <!-- Model & Execution Settings -->
    <section class="panel-card">
      <div class="panel-header">
        <h2 class="panel-title">Pipeline, Models & Safety Settings</h2>
        <span class="muted">Saved to <code>~/.config/kodiak/config.toml</code></span>
      </div>

      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:0.85rem;">
        <!-- Two-level Cloud Model picker (§1) -->
        <div class="form-field">
          <label class="form-label" for="cfg-cloud-provider">Cloud Provider</label>
          <select id="cfg-cloud-provider" class="form-select">
            <option value="primary" selected>Lumo (Primary Bridge)</option>
            ${(cfg.alt_provider ?? []).map(
              (p) => `<option value="${escapeHtml(p.name)}">${escapeHtml(p.name)} (Alternate)</option>`
            ).join("")}
          </select>
        </div>

        <div class="form-field">
          <label class="form-label" for="cfg-cloud-tier">Model Tier</label>
          <select id="cfg-cloud-tier" class="form-select">
            <option value="low" ${cfg.tier === "low" || cfg.cloud_model === "lumo-lite" ? "selected" : ""}>Low (Fast / Lite)</option>
            <option value="medium" ${!cfg.tier || cfg.tier === "medium" || cfg.cloud_model === "lumo" ? "selected" : ""}>Medium (Standard)</option>
            <option value="high" ${cfg.tier === "high" || cfg.cloud_model === "lumo-max" ? "selected" : ""}>High (Premium / Max)</option>
          </select>
        </div>

        <div class="form-field">
          <label class="form-label" for="cfg-cloud-model">Resolved Cloud Model ID</label>
          <input type="text" id="cfg-cloud-model" class="form-input" value="${escapeHtml(cfg.cloud_model)}" placeholder="e.g. lumo" />
        </div>

        <div class="form-field">
          <label class="form-label" for="cfg-lumo-url">Lumo Bridge URL</label>
          <input type="text" id="cfg-lumo-url" class="form-input" value="${escapeHtml(cfg.lumo_url)}" />
        </div>

        <div class="form-field">
          <label class="form-label" for="cfg-ollama-url">Ollama URL</label>
          <input type="text" id="cfg-ollama-url" class="form-input" value="${escapeHtml(cfg.ollama_url)}" />
        </div>

        ${renderHardwareCard(state.hardwareProfile)}

        <div class="form-field">
          <label class="form-label" for="cfg-fast-model">Local Fast/Indexing Model</label>
          <input type="text" id="cfg-fast-model" class="form-input" value="${escapeHtml(cfg.fast_model)}" />
        </div>

        <div class="form-field">
          <label class="form-label" for="cfg-coder-model">Local Default Coder Model</label>
          <input type="text" id="cfg-coder-model" class="form-input" value="${escapeHtml(cfg.coder_model)}" />
        </div>

        <div class="form-field">
          <label class="form-label" for="cfg-heavy-model">Local Heavy Coder Model</label>
          <input type="text" id="cfg-heavy-model" class="form-input" value="${escapeHtml(cfg.heavy_model)}" />
        </div>

        <div class="form-field">
          <label class="form-label" for="cfg-timeout">Shell Command Timeout (seconds)</label>
          <input
            type="number"
            id="cfg-timeout"
            class="form-input"
            min="5"
            max="600"
            value="${cfg.command_timeout_secs}"
          />
        </div>

        <div class="form-field">
          <label class="form-label" for="cfg-wiki-dir">BenchBear On-Disk Directory</label>
          <input type="text" id="cfg-wiki-dir" class="form-input" value="${escapeHtml(cfg.wiki_dir)}" />
        </div>
      </div>

      <div style="display:flex; flex-direction:column; gap:0.5rem; margin-block-start:0.75rem;">
        <label class="row-inline" style="cursor:pointer;">
          <input type="checkbox" id="cfg-memory-auto-sanitize" ${cfg.memory_auto_sanitize ?? true ? "checked" : ""} />
          <span><strong>Memory Auto-Sanitize:</strong> Deterministic write-time heuristic pass to strip ASCII art logos & ANSI escapes from memory files (.orig backup kept)</span>
        </label>

        <label class="row-inline" style="cursor:pointer;">
          <input type="checkbox" id="cfg-dry-run" ${cfg.dry_run ? "checked" : ""} />
          <span><strong>Dry-Run Mode:</strong> Run Interpret → Plan → Local Drafting, but suppress all file writes and shell execution</span>
        </label>

        <label class="row-inline" style="cursor:pointer;">
          <input type="checkbox" id="cfg-auto-repair-enabled" ${cfg.auto_repair_enabled ? "checked" : ""} />
          <span><strong>Auto-Repair Loop:</strong> Automatically re-plan and re-run when Stage 3 Verify returns FAIL or auto-executed commands fail</span>
        </label>

        <label class="row-inline" style="cursor:pointer;">
          <input type="checkbox" id="cfg-discovery-pass-enabled" ${cfg.discovery_pass_enabled ?? true ? "checked" : ""} />
          <span><strong>Two-Phase Discovery Pass:</strong> Allow Stage 1 to gather read-only local summaries before drafting complex multi-file edits</span>
        </label>

        <label class="row-inline" style="cursor:pointer;">
          <input type="checkbox" id="cfg-pause-on-request" ${cfg.pause_on_request ?? true ? "checked" : ""} />
          <span><strong>Pause on REQUEST Cards:</strong> Pause Stage 2 at information/capability requests and resume downstream steps once answered or granted</span>
        </label>

        <label class="row-inline" style="cursor:pointer;">
          <input type="checkbox" id="cfg-pause-after-plan" ${cfg.pause_after_plan ?? true ? "checked" : ""} />
          <span><strong>Pause for Plan Review:</strong> Stop after Stage 1 so you can approve, uncheck steps, or revise the plan before local Ollama executes</span>
        </label>

        <div class="form-field" style="max-width:260px; margin-top:0.25rem;">
          <label class="form-label" for="cfg-max-auto-repair-rounds">Max Auto-Repair Rounds (0-5)</label>
          <input
            type="number"
            id="cfg-max-auto-repair-rounds"
            class="form-input"
            min="0"
            max="5"
            value="${cfg.max_auto_repair_rounds ?? 2}"
          />
        </div>
      </div>

      <!-- Custom CSS Editor -->
      <div class="panel-card" style="margin-block-start:1rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); padding:1rem;">
        <div class="panel-header" style="margin-block-end:0.5rem;">
          <div class="row-inline">
            <h3 class="panel-title" style="font-size:1rem;">Custom CSS (Main Window)</h3>
            <span class="badge badge--neutral">Live Inject</span>
          </div>
          <span class="muted" style="font-size:0.8rem;">Inject custom CSS overrides into the Kodiak desktop interface at runtime. Persists across restarts in config.toml.</span>
        </div>
        <div class="form-field">
          <textarea
            id="cfg-custom-css"
            class="form-input mono"
            rows="6"
            style="width:100%; font-family:monospace; font-size:0.8rem; line-height:1.4; resize:vertical;"
            placeholder="/* Enter custom CSS here. Example:&#10;.sidebar { background-color: #12151c !important; }&#10;.btn--primary { border-radius: 8px !important; }&#10;*/"
          >${escapeHtml(cfg.custom_css ?? "")}</textarea>
        </div>
      </div>

      <div class="row-between" style="margin-block-start:0.75rem;">
        <span></span>
        <button type="button" id="save-settings-btn" class="btn btn--primary">Save Settings</button>
      </div>
    </section>
  `;
}

function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function renderDashboardTab(): string {
  const dash = state.dashboardData;
  const cfg = state.config;
  const projects = dash?.projects ?? [];
  const tel = dash?.telemetry ?? {
    total_tasks: 0,
    total_local_actions: 0,
    total_cloud_calls: 0,
    zero_cloud_token_ratio_pct: 100,
    estimated_tokens_saved: 0,
    total_verified_tasks: 0,
  };

  const activeProjName = cfg?.active_project
    ? cfg.active_project.split("/").pop() || cfg.active_project
    : "None";

  // Telemetry metric cards (§2.3)
  const telemetryHtml = `
    <div class="dashboard-telemetry-grid">
      <div class="telemetry-metric-card">
        <div class="telemetry-metric-lbl">Managed Projects</div>
        <div class="telemetry-metric-val">${projects.length}</div>
        <div class="telemetry-metric-sub">Active: <strong>${escapeHtml(activeProjName)}</strong></div>
      </div>
      <div class="telemetry-metric-card">
        <div class="telemetry-metric-lbl">Local Autonomy Ratio</div>
        <div class="telemetry-metric-val" style="color:var(--wiki-accent);">${tel.zero_cloud_token_ratio_pct}%</div>
        <div class="telemetry-metric-sub">${tel.total_local_actions} local / ${tel.total_cloud_calls} cloud actions</div>
      </div>
      <div class="telemetry-metric-card">
        <div class="telemetry-metric-lbl">Estimated Cloud Tokens Saved</div>
        <div class="telemetry-metric-val" style="color:#10b981;">~${(tel.estimated_tokens_saved / 1000).toFixed(0)}k</div>
        <div class="telemetry-metric-sub">Zero-token Ollama delegation</div>
      </div>
      <div class="telemetry-metric-card">
        <div class="telemetry-metric-lbl">Verified Pass Rate</div>
        <div class="telemetry-metric-val" style="color:#0284c7;">${tel.total_verified_tasks}</div>
        <div class="telemetry-metric-sub">Out of ${tel.total_tasks} completed tasks</div>
      </div>
    </div>
  `;

  // Projects Grid
  const projectCardsHtml = projects.length === 0
    ? `<div style="text-align:center; padding:3rem; background:var(--wiki-surface); border:1px solid var(--wiki-border); border-radius:var(--wiki-radius);">
         
         <strong>No Whitelisted Projects Configured</strong>
         <p style="font-size:0.85rem; color:var(--md-default-fg-color--light); margin-top:0.35rem;">Create a new project folder or add existing project folders in Settings to start delegating tasks and reviewing diffs.</p>
         <div class="row-inline" style="justify-content:center; gap:0.5rem; margin-top:0.75rem;">
           <button type="button" class="btn btn--primary" id="dash-empty-new-project-btn">+ New Project</button>
           <button type="button" class="btn" id="dash-go-settings-btn">Configure Projects in Settings →</button>
         </div>
       </div>`
    : `
      <div class="dashboard-projects-grid">
        ${projects.map((p) => {
          let grantClass = "badge--neutral";
          if (p.grant_level === "AUTONOMOUS") grantClass = "badge--ok";
          else if (p.grant_level === "BUILD") grantClass = "badge--info";
          else if (p.grant_level === "CREATE") grantClass = "badge--warn";

          return `
            <div class="dashboard-project-card ${p.is_active ? 'is-active' : ''}">
              <div class="row-between" style="align-items:flex-start;">
                <div>
                  <div class="row-inline" style="gap:0.4rem; align-items:center;">
                    <h3 style="margin:0; font-size:1.15rem; font-weight:600;">${escapeHtml(p.name)}</h3>
                    ${p.is_active ? `<span class="badge badge--ok" style="font-size:0.68rem;">Active</span>` : ""}
                  </div>
                  <div class="mono" style="font-size:0.72rem; color:var(--md-default-fg-color--light); margin-top:0.2rem; word-break:break-all;">${escapeHtml(p.path)}</div>
                </div>
                <span class="badge ${grantClass}">${escapeHtml(p.grant_level)}</span>
              </div>

              <div class="dashboard-project-card__status-row">
                <div class="row-inline" style="gap:0.4rem; align-items:center;">
                  ${p.is_git_repo ? `
                    <span class="badge badge--neutral">branch: ${escapeHtml(p.git_branch || "main")}</span>
                    ${p.git_dirty_count === 0 ? `<span class="badge badge--ok">Git Clean</span>` : `<span class="badge badge--warn">${p.git_dirty_count} uncommitted</span>`}
                  ` : `<span class="badge badge--neutral">Non-Git</span>`}
                </div>
                <div class="row-inline" style="gap:0.4rem; align-items:center;">
                  <span class="badge badge--neutral">${p.total_tasks_count} tasks</span>
                  ${p.pending_approval_count > 0 ? `<span class="badge badge--warn">${p.pending_approval_count} pending</span>` : `<span class="badge badge--ok">0 pending</span>`}
                </div>
              </div>

              ${p.last_task_prompt ? `
                <div class="dashboard-project-card__last-task">
                  <div class="row-between" style="font-size:0.72rem; color:var(--md-default-fg-color--light); margin-bottom:0.25rem;">
                    <span>Last Task</span>
                    <span>${p.last_task_verdict ? `<span class="badge ${p.last_task_verdict.toLowerCase() === 'pass' ? 'badge--ok' : 'badge--bad'}" style="font-size:0.65rem;">${escapeHtml(p.last_task_verdict.toUpperCase())}</span>` : ""}</span>
                  </div>
                  <div style="font-size:0.78rem; font-weight:500; line-height:1.35; color:var(--md-default-fg-color);">${escapeHtml(p.last_task_prompt.slice(0, 110))}${p.last_task_prompt.length > 110 ? "..." : ""}</div>
                </div>
              ` : `
                <div class="dashboard-project-card__last-task" style="color:var(--md-default-fg-color--light); font-size:0.75rem; font-style:italic;">
                  No task executions recorded yet.
                </div>
              `}

              <div class="dashboard-project-card__actions">
                ${!p.is_active ? `
                  <button type="button" class="btn btn--sm set-active-project-btn" data-project-path="${escapeHtml(p.path)}" title="Make this the active project for workbench prompts">Set Active</button>
                ` : ""}
                <button type="button" class="btn btn--sm open-workbench-project-btn" data-project-path="${escapeHtml(p.path)}" title="Open this project in the Workbench">Open Workbench →</button>
                ${p.wiki_doc_exists ? `
                  <button type="button" class="btn btn--sm open-wiki-project-btn" data-project-name="${escapeHtml(p.name)}" title="View this project in BenchBear">Wiki</button>
                ` : ""}
                ${p.pending_approval_count > 0 ? `
                  <button type="button" class="btn btn--sm btn--primary open-inbox-project-btn" title="Review pending cards in the Unified Inbox">Review (${p.pending_approval_count})</button>
                ` : ""}
              </div>
            </div>
          `;
        }).join("")}
      </div>
    `;

  return `
    <div class="dashboard-shell">
      <div class="row-between" style="align-items:flex-end;">
        <div>
          <h2 style="font-size:1.45rem; font-weight:700; margin:0; display:flex; align-items:center; gap:0.5rem;">
            <span>Multi-Project Aggregation & Health Dashboard</span>
          </h2>
          <p style="margin:0.25rem 0 0; font-size:0.85rem; color:var(--md-default-fg-color--light);">
            Unified repository health, dirty Git changes, approval loads, and local-first telemetry.
          </p>
        </div>
        <div class="row-inline" style="gap:0.5rem;">
          <button type="button" id="dash-new-project-btn" class="btn btn--sm btn--primary" title="Create a new folder or project">+ New Project</button>
          <button type="button" id="refresh-dashboard-btn" class="btn btn--sm" title="Refresh project states, git status, and telemetry">↻ Refresh</button>
        </div>
      </div>

      ${telemetryHtml}

      <div style="margin-top:0.5rem;">
        <h3 style="font-size:1.05rem; font-weight:600; margin:0 0 0.85rem 0;">Whitelisted Project Workspaces</h3>
        ${projectCardsHtml}
      </div>
    </div>
  `;
}

function renderAboutTab(): string {
  const h = state.health;
  const cfg = state.config;
  const uptimeSecs = Math.floor((Date.now() - state.appSessionStartTime) / 1000);

  return `
    <div style="display:flex; flex-direction:column; gap:1.25rem; max-width:960px; margin:0 auto; padding-bottom:3rem;">
      <!-- Hero / Branding -->
      <section class="about-hero">
        <img src="${bearBuiltLogoUrl}" alt="Bear Built mark" class="about-logo-img" />
        <div style="flex:1; min-width:240px;">
          <div class="row-inline" style="gap:0.75rem; align-items:center; flex-wrap:wrap;">
            <h1 style="margin:0; font-size:1.8rem; font-weight:700; color:var(--md-default-fg-color);">Kodiak</h1>
            <span class="badge badge--ok" style="font-size:0.85rem;">v1.3.9</span>
            <button type="button" id="about-check-updates-btn" class="btn btn--sm" ${state.updateChecking ? "disabled" : ""}>
              ${state.updateChecking ? "Checking Updates..." : "Check for Updates"}
            </button>
            ${
              state.updateCheck
                ? state.updateCheck.update_available
                  ? `<button type="button" id="about-view-update-btn" class="badge badge--warn" style="cursor:pointer; border:none;">Update Available: v${escapeHtml(state.updateCheck.latest_version)} — View in Settings</button>`
                  : `<span class="badge badge--ok">Up to Date</span>`
                : ""
            }
          </div>
          <p style="margin:0.35rem 0 0.5rem 0; font-size:1.05rem; font-weight:500; color:var(--md-default-fg-color);">
            The bear who runs the job site — local-first AI task delegation
          </p>
          <p class="muted" style="margin:0; font-size:0.85rem; line-height:1.45;">
            Zero raw file dumps leave your machine; the cloud plans, the local bear builds.
          </p>
        </div>
      </section>

      <!-- Live Status Block -->
      <section class="panel-card">
        <div class="panel-header">
          <h2 class="panel-title">Live System Status</h2>
          <span class="muted">Live health and active session</span>
        </div>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:0.75rem;">
          <div style="padding:0.75rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); background:var(--wiki-surface);">
            <div class="muted" style="font-size:0.75rem;">Lumo Cloud Bridge</div>
            <div class="row-inline" style="margin-top:0.25rem;">
              <span class="status-dot ${h?.bridge_reachable ? "is-ok" : "is-bad"}"></span>
              <strong>${h?.bridge_reachable ? "Online (Proton Lumo)" : "Offline"}</strong>
            </div>
            <div class="muted mono" style="font-size:0.75rem; margin-top:0.2rem;">${escapeHtml(cfg?.lumo_url ?? "")}</div>
          </div>

          <div style="padding:0.75rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); background:var(--wiki-surface);">
            <div class="muted" style="font-size:0.75rem;">Local Ollama Engine</div>
            <div class="row-inline" style="margin-top:0.25rem;">
              <span class="status-dot ${h?.ollama_reachable ? "is-ok" : "is-bad"}"></span>
              <strong>${h?.ollama_reachable ? `Online (${h?.ollama_models.length} models)` : "Offline"}</strong>
            </div>
            <div class="muted mono" style="font-size:0.75rem; margin-top:0.2rem;">${escapeHtml(cfg?.ollama_url ?? "")}</div>
          </div>

          <div style="padding:0.75rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); background:var(--wiki-surface);">
            <div class="muted" style="font-size:0.75rem;">Active Project</div>
            <div style="font-weight:600; margin-top:0.25rem; font-size:0.9rem;" class="mono">${escapeHtml(cfg?.active_project ?? "None selected")}</div>
            <div class="muted" style="font-size:0.75rem; margin-top:0.2rem;">Grant: ${escapeHtml(h?.active_project_grant ?? "NONE")}</div>
          </div>

          <div style="padding:0.75rem; border:1px solid var(--wiki-border); border-radius:var(--wiki-radius-sm); background:var(--wiki-surface);">
            <div class="muted" style="font-size:0.75rem;">App-Session Uptime</div>
            <div style="font-weight:600; margin-top:0.25rem; font-size:0.9rem;">${formatUptime(uptimeSecs)}</div>
            <div class="muted" style="font-size:0.75rem; margin-top:0.2rem;">Started at launch</div>
          </div>
        </div>
      </section>

      <!-- The Charter Section -->
      <section class="panel-card" id="the-charter-section">
        <div class="panel-header">
          <div class="row-inline">
            <h2 class="panel-title">The Charter</h2>
            <span class="badge badge--ok">Operating Tenets</span>
          </div>
          <span class="muted">Kodiak's non-negotiable architectural principles & mechanical enforcement</span>
        </div>
        <p class="muted" style="margin:0 0 1rem 0; font-size:0.88rem; line-height:1.45;">
          The Charter is the binding operating contract of Kodiak. Every rule, badge, and permission boundary in the UI links directly to one of these six tenets.
        </p>

        <div class="charter-grid">
          ${CHARTER_TENETS.map((t) => `
            <article class="charter-card" id="charter-${t.id}" style="scroll-margin-top:2rem;">
              <div class="charter-card__header">
                <h3 class="charter-card__title" style="color:var(--wiki-accent);">
                  ${escapeHtml(t.title)}
                </h3>
                <span class="badge badge--neutral">Tenet ${t.number}</span>
              </div>
              <p class="charter-card__statement">
                ${escapeHtml(t.statement)}
              </p>
              <div class="charter-card__enforcement">
                <strong>Enforced by:</strong>
                <span style="margin-left:0.35rem;">
                  ${t.enforcedBy.map((e) => `<span class="badge badge--neutral" style="margin:0.15rem 0.25rem 0.15rem 0;">${escapeHtml(e)}</span>`).join("")}
                </span>
              </div>
            </article>
          `).join("")}
        </div>
      </section>

      <!-- Acknowledgements & Shout-Outs -->
      <section class="panel-card">
        <div class="panel-header">
          <h2 class="panel-title">Acknowledgements & Shout-Outs</h2>
          <span class="muted">Primary author, AI collaborators, and foundational technologies</span>
        </div>
        <div style="font-size:0.85rem; line-height:1.6; color:var(--md-default-fg-color);">
          <div style="margin-bottom:0.75rem;">
            <strong>Creator & Systems Architecture:</strong> Aureus K'Tharr — creator, systems architecture, security model design, multi-platform packaging, and engineering direction.
          </div>
          <div style="margin-bottom:0.75rem;">
            <strong>AI Model Collaborators:</strong> Codebase co-developed, refined, and verified in close collaboration with Proton Lumo, Google Gemini Models (Gemini 2.5 Pro / Flash & DeepMind Antigravity orchestration), OpenAI ChatGPT & o-series models, Anthropic Claude Models (Claude 3.7 / 3.5 Sonnet), and Local Ollama Models (llama3.2:3b, qwen2.5-coder:7b/14b).
          </div>
          <div>
            <strong>Core Technologies & Ecosystem:</strong> Python 3, MkDocs Material, PyInstaller, PyYAML, Jinja2, Rust, Tauri v2, Tokio, Reqwest, Serde, Sysinfo, Notify, Chrono, Parking_lot, TypeScript, Vite, NVIDIA CUDA, and Ollama.
          </div>
        </div>
      </section>

      <!-- Links & Licenses -->
      <section class="panel-card">
        <div class="panel-header">
          <h2 class="panel-title">Links & Licenses</h2>
        </div>
        <div class="row-between" style="font-size:0.85rem; flex-wrap:wrap; gap:0.75rem;">
          <div class="row-inline">
            <span><strong>App License:</strong> Apache-2.0</span>
            <span>•</span>
            <span><strong>Copyright:</strong> &copy; 2026 Aureus K'Tharr</span>
            <span>•</span>
            <span><strong>Brand Asset:</strong> Morninglion Industries</span>
          </div>
          <div class="row-inline muted">
            <span>Kodiak Task Delegation System (v1.3.9)</span>
          </div>
        </div>
        <div style="text-align:center; padding-top:1.5rem; border-top:1px solid var(--wiki-border); margin-top:1.25rem;">
          <img src="${morninglionLogoUrl}" alt="Morninglion Industries Logo" style="width:140px; height:auto;" />
          <p style="margin:0.5rem 0 0; font-size:0.85rem; font-weight:600; color:var(--md-default-fg-color);">Created and Engineered by Aureus K'Tharr</p>
        </div>
      </section>
    </div>
  `;
}

function renderRunLogModal(): string {
  if (!state.activeRunLog) return "";
  const log = state.activeRunLog;

  return `
    <div class="run-log-modal-backdrop" id="run-log-modal-overlay">
      <div class="run-log-modal" role="dialog" aria-modal="true" aria-labelledby="run-log-title">
        <div class="run-log-modal__header">
          <div class="row-inline">
            <h2 id="run-log-title" class="panel-title" style="margin:0;">Diagnostic Run Log</h2>
            <span class="mono muted">[${escapeHtml(log.task_id)}]</span>
            ${log.pruned ? `<span class="badge badge--warn">Pruned</span>` : log.exists ? `<span class="badge badge--ok">Recorded</span>` : `<span class="badge badge--neutral">Unavailable</span>`}
          </div>
          <div class="row-inline">
            ${
              log.content
                ? `<button type="button" class="btn btn--sm" id="copy-run-log-btn" title="Copy full log to clipboard"> Copy All</button>`
                : ""
            }
            <button type="button" class="side-icon-btn" id="close-run-log-modal-btn" title="Close run log">Close</button>
          </div>
        </div>
        <div class="run-log-modal__body">
          ${
            log.pruned || !log.exists
              ? `<div class="stage-alert" style="margin-bottom:0.75rem;">
                  <span><strong>Notice:</strong> This diagnostic log was pruned or is unavailable (retention limit reached). Note: Task history and results remain fully preserved. (${renderCharterChip(6, "Paper trail")})</span>
                </div>`
              : ""
          }
          <pre class="run-log-viewer-pre">${escapeHtml(
            log.content || (log.pruned ? "(Run log was pruned per retention limit)" : "(No diagnostic log found for this task)")
          )}</pre>
        </div>
      </div>
    </div>
  `;
}

function renderCloudToast(): string {
  if (!state.cloudToast || !state.cloudToast.show || state.cloudToast.count === 0) return "";
  return `
    <div class="cloud-toast">
      <span><strong>Cloud is back</strong> — ${state.cloudToast.count} deferred task(s) ready.</span>
      <div class="row-inline">
        <button type="button" class="btn btn--sm btn--primary" id="toast-review-btn">Review</button>
        <button type="button" class="btn btn--sm" id="toast-later-btn">Later</button>
      </div>
    </div>
  `;
}

function renderQueueDrawer(): string {
  if (!state.queueDrawerOpen) return "";

  const items = state.queueItems;
  const runningItem = items.find(
    (i) => i.status === "interpreting" || i.status === "local_working" || i.status === "verifying"
  );

  const inbox = state.unifiedInbox;
  const inboxTotal = inbox?.total_pending ?? 0;
  const inboxConflicts = inbox?.conflict_count ?? 0;

  // Tab Navigation Header Pills (§2.2 Slice 2)
  const tabNavHtml = `
    <div class="queue-drawer__tabs">
      <button type="button" class="queue-tab-btn ${state.queueDrawerTab === "queue" ? "is-active" : ""}" id="queue-tab-btn-tasks">
        <span>Tasks (${items.length})</span>
        ${runningItem ? `<span class="badge badge--ok pulse" style="font-size:0.65rem; padding:0.1rem 0.35rem;">Active</span>` : ""}
      </button>
      <button type="button" class="queue-tab-btn ${state.queueDrawerTab === "inbox" ? "is-active" : ""}" id="queue-tab-btn-inbox">
        <span>Review cards (${inboxTotal})</span>
        ${inboxConflicts > 0 ? `<span class="badge badge--bad" style="font-size:0.65rem; padding:0.1rem 0.35rem;">${inboxConflicts} conflict${inboxConflicts > 1 ? "s" : ""}</span>` : ""}
      </button>
    </div>
  `;

  let bodyContent = "";

  if (state.queueDrawerTab === "queue") {
    const itemsHtml = items.length === 0
      ? `<div style="text-align:center; padding:3rem 1rem; color:var(--md-default-fg-color--light);">
           
           <strong>No tasks currently queued</strong>
           <p style="font-size:0.85rem; margin-top:0.35rem;">Enter a prompt in the workbench bar and hit Enter to queue tasks asynchronously without blocking!</p>
         </div>`
      : items.map((item, idx) => {
          let badgeHtml = "";
          let pulseClass = "";
          switch (item.status) {
            case "queued":
              badgeHtml = `<span class="badge badge--neutral">Queued #${idx + 1}</span>`;
              break;
            case "interpreting":
              badgeHtml = `<span class="badge badge--info" style="background:#0284c7; color:#fff;">Stage 1: Interpreting...</span>`;
              pulseClass = "is-active";
              break;
            case "waiting_for_dependency":
              badgeHtml = `<span class="badge badge--warn" title="Paused until earlier tasks in this repository are reviewed">Waiting for Dependency</span>`;
              break;
            case "local_working":
              badgeHtml = `<span class="badge badge--ok" style="background:#16a34a; color:#fff;" title="Active local model inference under VRAM lock">Local Working (VRAM)</span>`;
              pulseClass = "is-active";
              break;
            case "verifying":
              badgeHtml = `<span class="badge badge--info" style="background:#2563eb; color:#fff;">Stage 3: Verifying...</span>`;
              pulseClass = "is-active";
              break;
            case "waiting_approval":
              badgeHtml = `<span class="badge" style="background:#a855f7; color:#fff;">Waiting Approval (${item.pending_cards_count})</span>`;
              break;
            case "completed":
              badgeHtml = `<span class="badge badge--ok">Completed</span>`;
              break;
            case "failed":
              badgeHtml = `<span class="badge badge--bad">Failed</span>`;
              break;
            case "cancelled":
              badgeHtml = `<span class="badge badge--neutral">Cancelled</span>`;
              break;
          }

          const projName = item.project_root.split("/").pop() || item.project_root;
          const canCancel = item.status !== "completed" && item.status !== "failed" && item.status !== "cancelled";
          const canRemove = item.status === "completed" || item.status === "failed" || item.status === "cancelled";
          const canReorder = item.status === "queued" || item.status === "waiting_for_dependency";

          return `
            <div class="queue-item-card ${pulseClass}">
              <div class="row-between" style="align-items:flex-start;">
                ${badgeHtml}
                <div class="queue-item-card__controls">
                  ${canReorder && idx > 0 ? `<button type="button" class="btn btn--sm queue-move-up-btn" data-queue-id="${escapeHtml(item.queue_id)}" data-new-idx="${idx - 1}" title="Move up">▲</button>` : ""}
                  ${canReorder && idx < items.length - 1 ? `<button type="button" class="btn btn--sm queue-move-down-btn" data-queue-id="${escapeHtml(item.queue_id)}" data-new-idx="${idx + 1}" title="Move down">▼</button>` : ""}
                  ${canCancel ? `<button type="button" class="btn btn--sm queue-cancel-btn" data-queue-id="${escapeHtml(item.queue_id)}" title="Cancel this queued task">Cancel</button>` : ""}
                  ${canRemove ? `<button type="button" class="btn btn--sm queue-remove-btn" data-queue-id="${escapeHtml(item.queue_id)}" title="Remove from queue list">Remove</button>` : ""}
                </div>
              </div>
              <div class="queue-item-card__prompt">${escapeHtml(item.mission ? item.mission.title : item.prompt)}</div>
              <div class="queue-item-card__meta">
                <span><strong>${escapeHtml(projName)}</strong></span>
                ${item.mission ? `<span class="badge badge--neutral" title="${escapeHtml(item.mission.summary)}">Mission step ${item.mission.step}/${item.mission.total}</span>` : ""}
                ${item.task_id ? `<span class="mono" style="font-size:0.72rem;">${escapeHtml(item.task_id)}</span>` : ""}
              </div>
              ${item.error ? `<div class="banner banner--error" style="padding:0.4rem 0.6rem; font-size:0.75rem; margin-top:0.25rem;">${escapeHtml(item.error)}</div>` : ""}
              ${item.status === "waiting_approval" && item.task_id ? `
                <div style="margin-top:0.25rem;">
                  <button type="button" class="btn btn--sm btn--primary queue-view-task-btn" data-task-id="${escapeHtml(item.task_id)}" style="width:100%;">
                    Review ${item.pending_cards_count} Pending Card(s) →
                  </button>
                </div>
              ` : ""}
              ${item.status === "failed" && item.task_id ? `
                <div style="margin-top:0.25rem;">
                  <button type="button" class="btn btn--sm btn--warn queue-view-task-btn" data-task-id="${escapeHtml(item.task_id)}" style="width:100%;">
                    View Task / Choice Card →
                  </button>
                </div>
              ` : ""}
              ${item.status === "completed" && item.task_id ? `
                <div style="margin-top:0.25rem;">
                  <button type="button" class="btn btn--sm queue-view-task-btn" data-task-id="${escapeHtml(item.task_id)}" style="width:100%;">
                    View Completed Task →
                  </button>
                </div>
              ` : ""}
            </div>
          `;
        }).join("");

    bodyContent = `
      <div style="padding:0.6rem 1.25rem; background:var(--wiki-surface); border-bottom:1px solid var(--wiki-border); font-size:0.82rem; display:flex; align-items:center; justify-content:space-between;">
        <label class="row-inline" style="gap:0.4rem; cursor:pointer; user-select:none;">
          <input type="checkbox" id="queue-wait-approval-toggle" ${state.queueWaitForApproval ? "checked" : ""} />
          <span>Wait for previous task approval in same repository</span>
        </label>
      </div>
      <div class="queue-drawer__body">
        ${itemsHtml}
      </div>
    `;
  } else {
    // UNIFIED INBOX TAB (§2.2 Slice 2)
    const allInboxItems = inbox?.items ?? [];
    const filteredItems = allInboxItems.filter((it) => {
      if (state.inboxFilter === "conflicts") return it.has_conflict;
      if (state.inboxFilter === "safe") return !it.has_conflict;
      return true;
    });

    const safeCount = allInboxItems.filter((i) => !i.has_conflict).length;
    const conflictCount = allInboxItems.filter((i) => i.has_conflict).length;
    const selectedCount = state.selectedInboxCardIds.length;

    // Test Hook Result Notification
    let testHookBanner = "";
    if (state.lastBatchApprovalResult && state.lastBatchApprovalResult.test_hook_results.length > 0) {
      testHookBanner = state.lastBatchApprovalResult.test_hook_results.map((hook) => `
        <div class="inbox-test-hook-panel">
          <div class="row-between" style="align-items:center;">
            <div class="row-inline" style="gap:0.4rem; align-items:center;">
              <span class="badge ${hook.success ? 'badge--ok' : 'badge--bad'}">${hook.success ? 'Tests Passed' : 'Tests Failed'}</span>
              <strong style="font-size:0.8rem;">${escapeHtml(hook.command)}</strong>
            </div>
            <div class="row-inline" style="gap:0.4rem; align-items:center;">
              <span class="mono" style="font-size:0.72rem; color:var(--md-default-fg-color--light);">${escapeHtml(hook.project_dir.split('/').pop() || hook.project_dir)}</span>
              ${
                !hook.success && state.lastBatchApprovedTaskIds.length > 0
                  ? `<button type="button" class="btn btn--sm btn--primary inbox-fix-test-btn" data-task-id="${escapeHtml(state.lastBatchApprovedTaskIds[0])}" data-hook-cmd="${escapeHtml(hook.command)}" data-hook-summary="${escapeHtml(hook.digested_summary || hook.raw_output.slice(0, 1200))}">Fix Test Errors</button>`
                  : ""
              }
            </div>
          </div>
          ${hook.digested_summary ? `
            <div class="inbox-digest-box">
              <div style="font-weight:600; font-size:0.72rem; margin-bottom:0.25rem; text-transform:uppercase; letter-spacing:0.04em;">Local llama3.2:3b Compiler Digest:</div>
              <div style="white-space:pre-wrap; font-size:0.75rem; line-height:1.4;">${escapeHtml(hook.digested_summary)}</div>
            </div>
          ` : ""}
          <details style="font-size:0.73rem; margin-top:0.2rem;">
            <summary style="cursor:pointer; color:var(--md-default-fg-color--light);">View Raw Output (${hook.raw_output.length} bytes)</summary>
            <pre class="inbox-diff-preview" style="margin-top:0.3rem;">${escapeHtml(hook.raw_output)}</pre>
          </details>
        </div>
      `).join("");
    }

    // Toolbar
    const toolbarHtml = `
      <div class="inbox-toolbar">
        <div class="inbox-toolbar__row">
          <div class="inbox-filter-group">
            <button type="button" class="inbox-filter-btn ${state.inboxFilter === 'all' ? 'is-active' : ''}" data-inbox-filter="all">All (${allInboxItems.length})</button>
            <button type="button" class="inbox-filter-btn ${state.inboxFilter === 'safe' ? 'is-active' : ''}" data-inbox-filter="safe">Safe (${safeCount})</button>
            <button type="button" class="inbox-filter-btn ${state.inboxFilter === 'conflicts' ? 'is-active' : ''}" data-inbox-filter="conflicts">Conflicts (${conflictCount})</button>
          </div>
          <div class="row-inline" style="gap:0.35rem;">
            <button type="button" id="inbox-select-safe-btn" class="btn btn--sm" title="Select all safe, non-conflicting cards">Select Safe</button>
            <button type="button" id="inbox-select-all-btn" class="btn btn--sm" title="Select all visible cards">All</button>
            <button type="button" id="inbox-deselect-all-btn" class="btn btn--sm" title="Clear selection">Clear</button>
          </div>
        </div>
        <div class="inbox-toolbar__row" style="border-top:1px solid rgba(255,255,255,0.06); padding-top:0.5rem;">
          <label class="row-inline" style="gap:0.4rem; cursor:pointer; user-select:none; font-size:0.78rem;">
            <input type="checkbox" id="inbox-test-hook-checkbox" ${state.inboxRunTestHook ? "checked" : ""} />
            <span>Run local test hook (e.g. <code>cargo check</code>) after apply</span>
          </label>
          <div class="inbox-batch-actions">
            ${state.inboxRejectOpen
              ? `<div class="inbox-reject-form">
                  <div class="inbox-reject-presets" role="group" aria-label="Reason presets">
                    <button type="button" class="btn btn--sm inbox-reject-preset" data-reason="Needs a test first">Needs a test first</button>
                    <button type="button" class="btn btn--sm inbox-reject-preset" data-reason="Wrong file">Wrong file</button>
                    <button type="button" class="btn btn--sm inbox-reject-preset" data-reason="Too risky">Too risky</button>
                  </div>
                  <input class="inbox-reject-input" type="text" maxlength="160" placeholder="Short reason (optional)" aria-label="Reason for rejecting the selected cards" />
                  <button type="button" id="inbox-batch-reject-confirm-btn" class="btn btn--sm btn--bad" ${state.batchApproving ? 'disabled' : ''}>Reject with reason</button>
                  <button type="button" id="inbox-batch-reject-cancel-btn" class="btn btn--sm">Cancel</button>
                </div>`
              : `<button type="button" id="inbox-batch-reject-btn" class="btn btn--sm" ${selectedCount === 0 || state.batchApproving ? 'disabled' : ''} title="Reject selected cards with a reason">Reject (${selectedCount})</button>`}
            <button type="button" id="inbox-batch-approve-btn" class="btn btn--sm btn--primary" ${selectedCount === 0 || state.batchApproving ? 'disabled' : ''} title="Approve and execute selected cards sequentially">
              ${state.batchApproving ? "Applying..." : `Approve (${selectedCount})`}
            </button>
          </div>
        </div>
      </div>
    `;

    // Group items by project
    const projectGroups: Record<string, UnifiedInboxItem[]> = {};
    for (const item of filteredItems) {
      if (!projectGroups[item.project_dir]) {
        projectGroups[item.project_dir] = [];
      }
      projectGroups[item.project_dir].push(item);
    }

    const itemsHtml = filteredItems.length === 0
      ? `<div style="text-align:center; padding:3rem 1rem; color:var(--md-default-fg-color--light);">
           
           <strong>No cards match this filter</strong>
           <p style="font-size:0.85rem; margin-top:0.35rem;">All tasks are clear or pending cards are filtered out.</p>
         </div>`
      : Object.entries(projectGroups).map(([projDir, pItems]) => {
          const projName = projDir.split("/").pop() || projDir;
          const cardsHtml = pItems.map((item) => {
            const cardKey = `${item.task_id}:${item.card.card_id}`;
            const isSelected = state.selectedInboxCardIds.includes(cardKey);

            let rangesBadge = "";
            if (item.line_ranges.length > 0) {
              const rangesStr = item.line_ranges.map(([s, e]) => s === e ? `L${s}` : `L${s}-${e}`).join(", ");
              rangesBadge = `<span class="badge badge--neutral" style="font-size:0.7rem;">${rangesStr}</span>`;
            } else if (item.card.target_path) {
              rangesBadge = `<span class="badge badge--neutral" style="font-size:0.7rem;">Whole file</span>`;
            }

            return `
              <div class="inbox-card ${item.has_conflict ? 'has-conflict' : ''} ${isSelected ? 'is-selected' : ''}">
                <div class="row-between" style="align-items:flex-start;">
                  <label class="row-inline" style="gap:0.5rem; cursor:pointer; align-items:flex-start;">
                    <input type="checkbox" class="inbox-card-checkbox" data-card-key="${escapeHtml(cardKey)}" ${isSelected ? 'checked' : ''} style="margin-top:0.25rem;" />
                    <div>
                      <div class="row-inline" style="gap:0.35rem; align-items:center; flex-wrap:wrap;">
                        <span class="badge badge--warn" style="font-size:0.68rem; text-transform:uppercase;">${escapeHtml(item.card.action_class)}</span>
                        ${rangesBadge}
                        <code style="font-size:0.76rem; word-break:break-all;">${escapeHtml(item.card.target_path || item.card.title)}</code>
                      </div>
                      <div style="font-size:0.82rem; font-weight:500; margin-top:0.25rem;">${escapeHtml(item.card.title)}</div>
                    </div>
                  </label>
                  <button type="button" class="btn btn--sm inbox-jump-task-btn" data-task-id="${escapeHtml(item.task_id)}" title="Open task in workbench">View Task →</button>
                </div>

                ${item.has_conflict ? `
                  <div class="inbox-conflict-banner">
                    <div style="font-weight:600; display:flex; align-items:center; gap:0.3rem;">
                      <span>Diff Conflict Collision Detected</span>
                    </div>
                    <div style="font-size:0.75rem;">${escapeHtml(item.conflict_description || "Overlaps with another queued task")}</div>
                    <div style="font-size:0.72rem; opacity:0.85;">Conflicting task: ${escapeHtml(item.conflicting_tasks.join(", "))}</div>
                  </div>
                ` : ""}

                ${item.card.diff_or_command ? `
                  <pre class="inbox-diff-preview">${escapeHtml(item.card.diff_or_command.slice(0, 600))}${item.card.diff_or_command.length > 600 ? '\n... (truncated)' : ''}</pre>
                ` : ""}

                <div class="row-between" style="font-size:0.73rem; color:var(--md-default-fg-color--light); align-items:center;">
                  <span>Task: <strong>${escapeHtml(item.task_title || item.task_id)}</strong></span>
                  <span class="mono">${escapeHtml(item.card.card_id)}</span>
                </div>
              </div>
            `;
          }).join("");

          return `
            <div class="inbox-group">
              <div class="inbox-group__title">
                <span>${escapeHtml(projName)}</span>
                <span class="mono" style="font-size:0.68rem; font-weight:normal; text-transform:none;">${escapeHtml(projDir)}</span>
              </div>
              ${cardsHtml}
            </div>
          `;
        }).join("");

    bodyContent = `
      <div class="inbox-scope-hint">
        <span>Safe bulk approval happens in <strong>Approvals</strong> in the top bar, which holds the only pending count. This list is for picking cards by hand and running the test hook.</span>
        <button type="button" class="btn btn--sm" id="open-project-approvals-from-inbox">Open project approvals</button>
      </div>
      ${toolbarHtml}
      <div class="queue-drawer__body">
        ${testHookBanner}
        ${itemsHtml}
      </div>
    `;
  }

  return `
    <div class="queue-drawer-backdrop" id="queue-drawer-backdrop">
      <div class="queue-drawer" onclick="event.stopPropagation();">
        <div class="queue-drawer__header">
          <div class="row-inline" style="gap:0.5rem; align-items:center;">
            <h2 class="panel-title" style="margin:0;">Task Queue & Card Review</h2>
          </div>
          <div class="row-inline" style="gap:0.5rem; align-items:center;">
            ${state.queueDrawerTab === "queue"
              ? `<button type="button" id="clear-completed-queue-btn" class="btn btn--sm" title="Clear completed, failed, and cancelled tasks">Clear Finished</button>`
              : `<button type="button" id="refresh-inbox-btn" class="btn btn--sm" title="Refresh Unified Inbox and scan diffs">Refresh</button>`}
            <button type="button" id="close-queue-drawer-btn" class="btn btn--sm" title="Close drawer">Close</button>
          </div>
        </div>
        ${tabNavHtml}
        ${bodyContent}
      </div>
    </div>
  `;
}

/// Reads the per-file approval groups for the open task when they are not
/// loaded yet. Rust owns the safe-card rule; this only fetches the result.
async function ensureFileApprovalGroups(): Promise<void> {
  const taskId = state.currentTask?.task_id ?? null;
  if (state.fileApprovalGroupsTaskId === taskId) return;
  if (!taskId) {
    state.fileApprovalGroups = [];
    state.fileApprovalGroupsTaskId = null;
    return;
  }
  // Set the id before the call, so a render cannot start a second fetch.
  state.fileApprovalGroupsTaskId = taskId;
  try {
    state.fileApprovalGroups = await invoke<FileApprovalGroup[]>("file_approval_groups", {
      taskId,
    });
  } catch {
    state.fileApprovalGroups = [];
  }
  if (state.currentTask?.task_id === taskId) renderApp();
}

function renderApp(pinToBottom = false): void {
  const appEl = document.getElementById("app");
  if (!appEl || !state.config) return;

  if (state.tab === "wiki" && state.config.wiki_enabled === false) {
    state.tab = "workbench";
  }

  const isFullBleed = state.tab === "wiki" && state.health?.wiki_reachable;

  let tabHtml = "";
  switch (state.tab) {
    case "workbench":
      tabHtml = renderWorkbenchTab();
      break;
    case "dashboard":
      tabHtml = renderDashboardTab();
      break;
    case "wiki":
      tabHtml = renderWikiTab();
      break;
    case "settings":
      tabHtml = renderSettingsTab() + renderJournalPanel();
      break;
    case "about":
      tabHtml = renderAboutTab();
      break;
  }

  const prevMain = document.querySelector(".main-content") as HTMLElement | null;
  const prevMainScroll = prevMain ? prevMain.scrollTop : 0;
  const prevSidebar = document.querySelector(".sidebar__scroll") as HTMLElement | null;
  const prevSidebarScroll = prevSidebar ? prevSidebar.scrollTop : 0;
  const prevTicker = document.getElementById("ticker-body");
  const prevTop = prevTicker?.scrollTop ?? 0;

  const prevScrollMap = new Map<string, number>();
  document.querySelectorAll<HTMLElement>("[id]").forEach((el) => {
    if (el.id && el.scrollTop > 0 && el.id !== "ticker-body") {
      prevScrollMap.set(el.id, el.scrollTop);
    }
  });

  appEl.innerHTML = `
    ${renderSidebar()}
    <div class="app-body">
      ${renderHeader()}
      ${renderStatusLine()}
      ${
        state.tab === "workbench"
          ? `<div class="stage-progress-dock">
               <div class="stage-progress" id="stage-progress" aria-label="Pipeline stage progress">${renderStageProgress()}</div>
             </div>`
          : ""
      }
      <main class="main-content ${isFullBleed ? "is-fullbleed" : ""}">
        ${tabHtml}
      </main>
      ${renderCloudToast()}
    </div>
    ${renderRunLogModal()}
    ${renderWikiSetupWizard()}
    ${renderQueueDrawer()}
    ${renderShortcutsHelp()}
    ${renderCompareDialog()}
    ${renderProjectApprovalsDialog()}
    ${renderCommandPalette()}
  `;

  const restoreScrollPositions = () => {
    const newMain = document.querySelector(".main-content") as HTMLElement | null;
    if (newMain && prevMainScroll > 0) {
      newMain.scrollTop = prevMainScroll;
    }
    const newSidebar = document.querySelector(".sidebar__scroll") as HTMLElement | null;
    if (newSidebar && prevSidebarScroll > 0) {
      newSidebar.scrollTop = prevSidebarScroll;
    }
    for (const [id, top] of prevScrollMap.entries()) {
      const el = document.getElementById(id);
      if (el) el.scrollTop = top;
    }
    const tk = document.getElementById("ticker-body");
    if (tk) tk.scrollTop = state.tickerLocked || tickerHover ? prevTop : tk.scrollHeight;
  };

  // Immediate restore attempt
  restoreScrollPositions();
  // Double RAF to wait for browser layout reflow so scrollHeight calculation does not clamp to 0
  requestAnimationFrame(() => {
    restoreScrollPositions();
    requestAnimationFrame(() => {
      if (pinToBottom) {
        const main = document.querySelector(".main-content") as HTMLElement | null;
        if (main) main.scrollTop = main.scrollHeight;
      } else {
        restoreScrollPositions();
      }
    });
  });

  bindEvents();
  void ensureFileApprovalGroups();

  if (state.paletteOpen) {
    const input = document.getElementById("palette-input") as HTMLInputElement | null;
    if (input) {
      input.value = state.paletteQuery;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }
}

function openTaskReadOnly(taskId: string): void {
  const found = state.history.find((h) => h.task_id === taskId);
  if (!found) return;
  state.currentTask = found;
  state.readOnlyHistorical = true;
  state.tab = "workbench";
  state.uiBannerError = null;
  resetLiveRun(false);
  renderApp();
}

/// Switch tabs from a shortcut or the command palette.
function goToTab(tab: ActiveTab, scrollId?: string): void {
  state.shortcutsHelpOpen = false;
  if (tab === "wiki" && state.config?.wiki_enabled === false) {
    state.paletteOpen = false;
    state.uiBannerInfo = "BenchBear is not enabled. Turn it on in Settings.";
    renderApp();
    return;
  }
  state.tab = tab;
  state.paletteOpen = false;
  state.uiBannerError = null;
  state.uiBannerInfo = null;
  renderApp();
  if (scrollId) {
    setTimeout(() => {
      document.getElementById(scrollId)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  }
}

/// Make a project active from the palette. Mirrors the sidebar click.
async function activateProject(path: string): Promise<void> {
  if (!state.config || state.runningPipeline) return;
  if (state.config.active_project !== path) {
    state.config.active_project = path;
    state.currentTask = null;
    state.liveDraft = null;
    state.readOnlyHistorical = false;
    state.promptText = "";
    state.stages = { interpret: "idle", execute: "idle", verify: "idle", done: "idle" };
  }
  state.tab = "workbench";
  state.paletteOpen = false;
  try {
    await invoke<AppConfig>("update_config", { newConfig: state.config });
    await refreshAllState();
  } catch (err) {
    state.uiBannerError = String(err);
    renderApp();
  }
}

function openMemoryView(id: string): void {
  const found = state.memories.find((m) => m.id === id);
  if (!found) return;
  state.activeMemoryModal = found;
  state.isEditingMemory = false;
  state.paletteOpen = false;
  renderApp();
}

function openNewMemoryModal(): void {
  state.activeMemoryModal = {
    id: "",
    title: "",
    tags: [],
    scope: state.config?.active_project ? `project:${state.config.active_project}` : "global",
    cloud_share: false,
    updated: new Date().toISOString(),
    body: "",
    warning: null,
  };
  state.isEditingMemory = true;
  state.paletteOpen = false;
  renderApp();
}

function startNewTask(): void {
  state.currentTask = null;
  state.readOnlyHistorical = false;
  state.promptText = "";
  state.followupText = "";
  state.liveDraft = null;
  state.tab = "workbench";
  state.paletteOpen = false;
  state.stages = { interpret: "idle", execute: "idle", verify: "idle", done: "idle" };
  resetLiveRun(false);
  renderApp();
  requestAnimationFrame(() => {
    (document.getElementById("task-prompt-input") as HTMLTextAreaElement | null)?.focus();
  });
}

/// Focus the composer on the Workbench so the user can type the first task.
function focusPrompt(): void {
  goToTab("workbench");
  requestAnimationFrame(() => {
    (document.getElementById("task-prompt-input") as HTMLTextAreaElement | null)?.focus();
  });
}

/// The four first-run steps. This is the only place that decides each state.
function setupDone(): { bridge: boolean; models: boolean; project: boolean; task: boolean } {
  const cfg = state.config;
  const h = state.health;
  const lumoNeedsReauth = Boolean(
    state.lumoAuthStatus?.tamer_found && !state.lumoAuthStatus.authenticated
  );
  const wanted = [cfg?.fast_model, cfg?.coder_model].filter((m): m is string => Boolean(m));
  const installed = h?.ollama_models ?? [];
  return {
    bridge: Boolean(h?.bridge_reachable) && !lumoNeedsReauth,
    models: Boolean(h?.ollama_reachable) && wanted.length > 0 && wanted.every((m) => installed.includes(m)),
    project: (cfg?.whitelist.length ?? 0) > 0,
    task: state.history.length > 0,
  };
}

function setupChecklistVisible(): boolean {
  if (state.setupChecklistHidden) return false;
  const done = setupDone();
  return !done.bridge || !done.models || !done.project || !done.task;
}

function openSetupChecklist(): void {
  state.setupChecklistHidden = false;
  goToTab("workbench");
}

/// Four steps: bridge, models, first project, first task.
function renderSetupChecklist(): string {
  if (!setupChecklistVisible()) return "";
  const cfg = state.config!;
  const h = state.health;
  const done = setupDone();
  const doneCount = [done.bridge, done.models, done.project, done.task].filter(Boolean).length;
  const lumoNeedsReauth = Boolean(
    state.lumoAuthStatus?.tamer_found && !state.lumoAuthStatus.authenticated
  );
  const wanted = [cfg.fast_model, cfg.coder_model].filter((m): m is string => Boolean(m));
  const installed = h?.ollama_models ?? [];
  const missing = wanted.filter((m) => !installed.includes(m));

  const bridgeActions = done.bridge
    ? ""
    : lumoNeedsReauth
    ? `<button type="button" id="setup-reauth-btn" class="btn btn--sm btn--primary">Re-auth Lumo</button>`
    : `<button type="button" id="setup-start-bridge-btn" class="btn btn--sm btn--primary" ${
        state.startingBridge ? "disabled" : ""
      }>${state.startingBridge ? "Starting..." : "Start bridge"}</button>`;

  const modelActions = done.models
    ? ""
    : `<button type="button" class="btn btn--sm" data-copy-text="${escapeHtml(
        missing.map((m) => `ollama pull ${m}`).join("\n")
      )}" data-copy-label="Model pull commands">Copy pull commands</button>
       <button type="button" id="setup-refresh-models-btn" class="btn btn--sm">Check again</button>`;

  const projectActions = done.project
    ? ""
    : `<button type="button" id="setup-add-project-btn" class="btn btn--sm btn--primary">Add project</button>`;

  const taskActions = done.task
    ? ""
    : done.project
    ? `<button type="button" id="setup-first-task-btn" class="btn btn--sm btn--primary">Write a prompt</button>`
    : "";

  const step = (num: number, title: string, detail: string, isDone: boolean, actions: string) => `
    <li class="setup-step ${isDone ? "is-done" : ""}">
      <span class="setup-step__num">${num}</span>
      <div class="setup-step__body">
        <span class="setup-step__title">${title} ${
    isDone ? `<span class="badge badge--ok">Done</span>` : ""
  }</span>
        <span class="setup-step__detail">${detail}</span>
        ${actions ? `<div class="setup-step__actions">${actions}</div>` : ""}
      </div>
    </li>`;

  const modelDetail = !h?.ollama_reachable
    ? "Ollama is not reachable. Start Ollama, then copy the pull commands."
    : missing.length > 0
    ? `Ollama must have the configured models. Missing: <span class="mono">${missing
        .map((m) => escapeHtml(m))
        .join(", ")}</span>.`
    : "Ollama is running with the configured models.";

  return `
    <section class="setup-checklist" aria-label="First-run checklist">
      <div class="setup-checklist__head">
        <div>
          <h2 class="setup-checklist__title">Set up Kodiak</h2>
          <p class="setup-checklist__text">${doneCount} of 4 steps done. This card hides when all four are done.</p>
        </div>
        <button type="button" id="setup-checklist-hide-btn" class="btn btn--sm">Hide for now</button>
      </div>
      <ol class="setup-checklist__steps">
        ${step(1, "Start the cloud bridge", "Cloud models plan each task. Start the local bridge to Proton Lumo.", done.bridge, bridgeActions)}
        ${step(2, "Install the local models", modelDetail, done.models, modelActions)}
        ${step(3, "Add your first project", "Add a folder that Kodiak may read. You choose its permission level.", done.project, projectActions)}
        ${step(4, "Run your first task", "Describe one change and send it. Kodiak pauses for your approval.", done.task, taskActions)}
      </ol>
      ${
        !cfg.wiki_configured
          ? `<p class="setup-checklist__foot">Optional: <button type="button" class="setup-checklist__link" id="setup-benchbear-btn">set up BenchBear</button> for project docs and inventory.</p>`
          : ""
      }
    </section>`;
}

async function refreshHealth(): Promise<void> {
  try {
    state.health = await invoke<HealthStatus>("check_health");
    state.uiBannerInfo = "Health checked.";
    renderApp();
  } catch (err) {
    state.uiBannerError = String(err);
    renderApp();
  }
}

async function openRunLogForTask(taskId: string): Promise<void> {
  try {
    const res = await invoke<TaskRunLogResponse>("get_task_run_log", { taskId });
    state.activeRunLog = res;
    state.paletteOpen = false;
    renderApp();
  } catch (err) {
    state.uiBannerError = `Failed to load run log: ${err}`;
    renderApp();
  }
}

function firstPendingCard(): { taskId: string; cardId: string } | null {
  const task = state.currentTask;
  const card = task?.action_cards.find((c) => c.status === "pending_approval");
  if (!task || !card) return null;
  return { taskId: task.task_id, cardId: card.card_id };
}

async function approveFirstPending(): Promise<void> {
  const pending = firstPendingCard();
  if (!pending) {
    state.uiBannerInfo = "No change is waiting for approval in this task.";
    renderApp();
    return;
  }
  try {
    const updated = await invoke<TaskRecord>("approve_card", pending);
    state.currentTask = updated;
    await refreshAllState();
  } catch (err) {
    state.uiBannerError = String(err);
    renderApp();
  }
}

async function rejectFirstPending(): Promise<void> {
  const pending = firstPendingCard();
  if (!pending) {
    state.uiBannerInfo = "No change is waiting for approval in this task.";
    renderApp();
    return;
  }
  try {
    const updated = await invoke<TaskRecord>("reject_card", {
      ...pending,
      reason: "Rejected by keyboard shortcut",
    });
    state.currentTask = updated;
    await refreshAllState();
  } catch (err) {
    state.uiBannerError = String(err);
    renderApp();
  }
}

/// Every item the command palette can show.
function paletteItems(): PaletteItem[] {
  const items: PaletteItem[] = [];
  const cfg = state.config;
  const query = state.paletteQuery.trim().toLowerCase();

  for (const entry of cfg?.whitelist ?? []) {
    const name = entry.path.split("/").filter(Boolean).pop() ?? entry.path;
    items.push({
      kind: "project",
      label: name,
      detail: `${entry.path} · ${entry.level}`,
      run: () => void activateProject(entry.path),
    });
  }

  // Show the newest 40 by default. A typed query searches the whole history.
  const sortedTasks = [...state.history].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  const tasks = query ? sortedTasks : sortedTasks.slice(0, 40);
  for (const task of tasks) {
    const projectName = task.project_dir.split("/").filter(Boolean).pop() ?? task.project_dir;
    items.push({
      kind: "task",
      label: taskTitle(task),
      detail: `${projectName} · ${task.timestamp.slice(0, 10)} · ${truncate(task.prompt, 60)}`,
      search: [
        task.title ?? "",
        task.prompt,
        ...(task.followup_notes ?? []),
        task.plan?.goal ?? "",
      ].join(" "),
      run: () => openTaskReadOnly(task.task_id),
    });
  }

  for (const memory of state.memories) {
    if (isRecipeMemory(memory)) continue;
    const tags = memory.tags?.length ? ` · ${memory.tags.join(", ")}` : "";
    items.push({
      kind: "memory",
      label: memory.title,
      detail: `${memory.scope}${tags}`,
      search: [memory.title, memory.body, memory.scope, ...(memory.tags ?? [])].join(" "),
      run: () => openMemoryView(memory.id),
    });
  }

  // Journal entries join the search only after two typed characters, so the
  // default palette stays short.
  if (query.length >= 2) {
    const terms = query.split(/\s+/).filter(Boolean);
    let added = 0;
    for (const entry of [...state.journal].reverse().slice(0, 200)) {
      const sentence = htmlToText(journalSentenceHtml(entry));
      const haystack = `${sentence} ${entry.reason ?? ""} ${entry.target_path ?? ""} ${
        entry.decision ?? ""
      }`.toLowerCase();
      if (!terms.every((term) => haystack.includes(term))) continue;
      const task = state.history.find((h) => h.task_id === entry.task_id);
      items.push({
        kind: "journal",
        label: truncate(sentence, 120),
        detail: task ? `Journal · ${taskTitle(task)}` : "Journal · system",
        search: `${entry.reason ?? ""} ${entry.target_path ?? ""} ${entry.decision ?? ""}`,
        run: () => {
          if (task) {
            void openTaskReadOnly(entry.task_id);
            return;
          }
          state.journalCollapsed = false;
          goToTab("settings", "audit-trail-panel");
        },
      });
      added++;
      if (added >= 25) break;
    }
  }

  items.push(
    {
      kind: "setting",
      label: "Open Settings",
      detail: "Projects, providers, permissions and updates",
      run: () => goToTab("settings"),
    },
    {
      kind: "setting",
      label: "Appearance",
      detail: "Theme and custom CSS",
      run: () => goToTab("settings", "appearance-settings-section"),
    },
    {
      kind: "setting",
      label: "Software Updates",
      detail: "Check for a new Kodiak release",
      run: () => goToTab("settings", "updates-settings-section"),
    },
    {
      kind: "setting",
      label: "Dashboard",
      detail: "Projects, Git state and telemetry",
      run: () => goToTab("dashboard"),
    },
    {
      kind: "setting",
      label: "About Kodiak",
      detail: "Version, charter and credits",
      run: () => goToTab("about"),
    }
  );
  if (cfg?.wiki_enabled !== false) {
    items.push({
      kind: "setting",
      label: "BenchBear",
      detail: "Project wiki and inventory",
      run: () => goToTab("wiki"),
    });
  }

  items.push(
    {
      kind: "action",
      label: "New task",
      detail: "Clear the workbench and focus the prompt",
      run: startNewTask,
    },
    {
      kind: "action",
      label: "New memory",
      detail: "Save a note for this project or all projects",
      run: openNewMemoryModal,
    },
    {
      kind: "action",
      label: "Project recipes",
      detail: "Save short prompts for the active project",
      run: openRecipesDialog,
    },
    {
      kind: "action",
      label: "Project approvals",
      detail: "Every pending card in the project, by task and file",
      run: () => void openProjectApprovals(),
    },
    {
      kind: "action",
      label: "Refresh health",
      detail: "Check the bridge, Ollama and BenchBear",
      run: refreshHealth,
    },
    {
      kind: "action",
      label: "Keyboard shortcuts",
      detail: "See every key in one place",
      run: openShortcutsHelp,
    },
    {
      kind: "action",
      label: "Setup checklist",
      detail: "Bridge, models, first project and first task",
      run: openSetupChecklist,
    }
  );
  if (state.currentTask) {
    items.push({
      kind: "action",
      label: "Open run log",
      detail: "Diagnostic log for the open task",
      run: () => openRunLogForTask(state.currentTask!.task_id),
    });
  }
  if (firstPendingCard()) {
    items.push(
      {
        kind: "action",
        label: "Approve first pending change",
        detail: "Run the first change that waits for you",
        run: approveFirstPending,
      },
      {
        kind: "action",
        label: "Reject first pending change",
        detail: "Discard the first change that waits for you",
        run: rejectFirstPending,
      }
    );
  }
  return items;
}

function filteredPaletteItems(): PaletteItem[] {
  const query = state.paletteQuery.trim().toLowerCase();
  const items = paletteItems();
  if (!query) return items;
  const terms = query.split(/\s+/);
  return items
    .filter((item) =>
      terms.every((term) =>
        `${item.kind} ${item.label} ${item.detail} ${item.search ?? ""}`.toLowerCase().includes(term)
      )
    )
    .sort((a, b) => {
      const aStart = a.label.toLowerCase().startsWith(query) ? 0 : 1;
      const bStart = b.label.toLowerCase().startsWith(query) ? 0 : 1;
      return aStart - bStart;
    });
}

function renderPaletteList(): string {
  const items = filteredPaletteItems();
  if (items.length === 0) {
    return `<div class="palette-empty">No matches for "${escapeHtml(state.paletteQuery)}".</div>`;
  }
  if (state.paletteIndex >= items.length) state.paletteIndex = items.length - 1;
  return items
    .map(
      (item, index) => `
      <button type="button" class="palette-item ${index === state.paletteIndex ? "is-active" : ""}" data-palette-index="${index}">
        <span class="palette-kind">${escapeHtml(item.kind)}</span>
        <span class="palette-text">
          <span class="palette-label">${escapeHtml(item.label)}</span>
          <span class="palette-detail">${escapeHtml(item.detail)}</span>
        </span>
      </button>`
    )
    .join("");
}

/// Small in-app list of every keyboard shortcut. Keep it equal to the README table.
/// One task attempt as a column: plan, files, and check result.
function renderCompareColumn(task: TaskRecord): string {
  const cards = storyCards(task);
  const files = new Map<string, string>();
  for (const card of cards) {
    if (
      card.action_class === "create" ||
      card.action_class === "overwrite" ||
      card.action_class === "mkdir"
    ) {
      files.set(card.target_path.trim(), card.status);
    }
  }
  const steps = task.plan?.steps ?? [];
  const verdict = task.verification?.verdict ?? "no check";
  const title =
    [(task.title ?? "").trim(), task.plan?.goal?.trim() ?? "", task.prompt.trim()].find(
      (text) => text.length > 0
    ) ?? "Untitled task";
  const fileRows = [...files.entries()]
    .map(
      ([path, status]) =>
        `<li><span class="mono">${escapeHtml(path)}</span> <span class="muted">${escapeHtml(
          status.replace(/_/g, " ")
        )}</span></li>`
    )
    .join("");

  return `<div class="compare-column">
      <h3 class="compare-column__title">${escapeHtml(truncate(title, 90))}</h3>
      <p class="muted compare-column__meta">${escapeHtml(
        task.timestamp.slice(0, 10)
      )} · ${escapeHtml(task.task_id)}</p>
      <h4>Plan</h4>
      ${
        task.plan
          ? `<p style="margin:0 0 0.3rem;">${escapeHtml(task.plan.goal)}</p>
             ${
               steps.length > 0
                 ? `<ol class="compare-column__list">${steps
                     .map((step) => `<li>${escapeHtml(step.title)}</li>`)
                     .join("")}</ol>`
                 : `<p class="muted" style="margin:0; font-size:0.82rem;">The plan has no steps.</p>`
             }`
          : `<p class="muted" style="margin:0; font-size:0.82rem;">The task has no plan.</p>`
      }
      <h4>Files</h4>
      ${
        files.size > 0
          ? `<ul class="compare-column__list">${fileRows}</ul>`
          : `<p class="muted" style="margin:0; font-size:0.82rem;">No files changed.</p>`
      }
      <h4>Check</h4>
      <p style="margin:0 0 0.25rem;"><span class="${verdictBadgeClass(verdict)}">${escapeHtml(
        verdict.toUpperCase()
      )}</span></p>
      ${
        task.verification?.rationale
          ? `<p class="muted" style="margin:0; font-size:0.82rem;">${escapeHtml(
              truncate(task.verification.rationale, 260)
            )}</p>`
          : ""
      }
    </div>`;
}

/// Side-by-side view of the open task and another task in the same project.
/// Everything comes from the loaded history, so nothing leaves the machine.
function renderCompareDialog(): string {
  if (!state.compareOpen) return "";
  const base = state.currentTask;
  if (!base) return "";
  const others = state.history
    .filter((task) => task.project_dir === base.project_dir && task.task_id !== base.task_id)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, 20);
  const picked = state.compareWithTaskId
    ? others.find((task) => task.task_id === state.compareWithTaskId) ?? null
    : null;

  const picker = `<div class="compare-pick-list">
      ${
        others.length > 0
          ? others
              .map((task) => {
                const title =
                  [(task.title ?? "").trim(), task.prompt.trim()].find((text) => text.length > 0) ??
                  "Untitled task";
                const verdict = task.verification?.verdict ?? "no check";
                return `<button type="button" class="compare-pick-btn" data-task-id="${escapeHtml(
                  task.task_id
                )}">
                    <span class="compare-pick-btn__title">${escapeHtml(truncate(title, 90))}</span>
                    <span class="muted">${escapeHtml(task.timestamp.slice(0, 10))} · ${escapeHtml(
                  verdict
                )}</span>
                  </button>`;
              })
              .join("")
          : `<p class="muted">This project has no other task to compare yet.</p>`
      }
    </div>`;

  return `
    <div class="modal-backdrop" id="compare-backdrop">
      <div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="compare-title" style="max-inline-size: 900px; width: 100%;">
        <div class="row-between" style="border-block-end: 1px solid var(--wiki-border); padding-block-end: 0.5rem; margin-block-end: 0.75rem;">
          <h2 id="compare-title" class="panel-title">Compare two attempts</h2>
          <div class="row-inline">
            ${
              picked
                ? `<button type="button" class="btn btn--sm" id="compare-back-btn">Pick another</button>`
                : ""
            }
            <button type="button" class="btn btn--sm" id="compare-close-btn">Close</button>
          </div>
        </div>
        ${
          picked
            ? `<p class="muted" style="font-size:0.82rem; margin-block-end:0.6rem;">Same project: <span class="mono">${escapeHtml(
                base.project_dir
              )}</span></p>
               <div class="compare-grid">${renderCompareColumn(base)}${renderCompareColumn(
                picked
              )}</div>`
            : `<p class="muted" style="font-size:0.84rem; margin-block-end:0.5rem;">Pick the other attempt in <span class="mono">${escapeHtml(
                base.project_dir
              )}</span>.</p>${picker}`
        }
      </div>
    </div>`;
}

/// Pending cards in the active project, for the header button.
function activeProjectPendingCount(): number {
  const project = state.config?.active_project ?? "";
  return (state.unifiedInbox?.items ?? []).filter(
    (item) => !project || item.project_dir === project
  ).length;
}

/// Reads the project-wide approval groups and the pending cards again. Both use
/// loaded records only, so no model runs and the project folder is not touched.
async function refreshProjectApprovals(): Promise<void> {
  const projectDir = state.config?.active_project ?? "";
  try {
    const [inbox, groups] = await Promise.all([
      invoke<UnifiedInboxResponse>("get_unified_inbox"),
      invoke<FileApprovalGroup[]>("project_file_approval_groups", { projectDir }),
    ]);
    state.unifiedInbox = inbox;
    state.projectApprovalGroups = groups;
  } catch (err) {
    state.projectApprovalsNote = {
      text: `Could not load approvals: ${String(err)}`,
      tone: "error",
    };
  }
  state.projectApprovalsBusy = false;
  if (state.projectApprovalsOpen) renderApp();
}

async function openProjectApprovals(): Promise<void> {
  state.paletteOpen = false;
  state.projectApprovalsOpen = true;
  state.projectApprovalsNote = null;
  state.projectApprovalsReject = null;
  state.projectApprovalsBusy = true;
  renderApp();
  await refreshProjectApprovals();
}

/// Every pending card in one project, grouped by task and then by file. Each
/// file row offers the same safe-file button as the task view, and each card
/// has a reject choice. The per-task cards are not changed by this panel.
function renderProjectApprovalsDialog(): string {
  if (!state.projectApprovalsOpen) return "";
  const project = state.config?.active_project ?? "";
  const items = (state.unifiedInbox?.items ?? []).filter(
    (item) => !project || item.project_dir === project
  );

  const safeByFile = new Map<string, number>();
  let totalSafe = 0;
  for (const group of state.projectApprovalGroups) {
    safeByFile.set(`${group.task_id}::${group.target_path}`, group.safe_card_ids.length);
    totalSafe += group.safe_card_ids.length;
  }

  const byTask = new Map<string, UnifiedInboxItem[]>();
  for (const item of items) {
    const list = byTask.get(item.task_id) ?? [];
    list.push(item);
    byTask.set(item.task_id, list);
  }
  const orderedIds = state.history
    .filter((task) => byTask.has(task.task_id))
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .map((task) => task.task_id);
  for (const id of byTask.keys()) {
    if (!orderedIds.includes(id)) orderedIds.push(id);
  }

  const cardRow = (item: UnifiedInboxItem) => {
    const cardKey = `${item.task_id}::${item.card.card_id}`;
    const rejecting = state.projectApprovalsReject?.cardKey === cardKey;
    // Reject asks for a short reason, and the backend writes it into the
    // journal entry, so the audit trail says why the card was rejected.
    const rejectHtml = rejecting
      ? `<div class="pa-reject-form">
          <div class="inbox-reject-presets" role="group" aria-label="Reason presets">
            <button type="button" class="btn btn--sm pa-reject-preset" data-reason="Needs a test first">Needs a test first</button>
            <button type="button" class="btn btn--sm pa-reject-preset" data-reason="Wrong file">Wrong file</button>
            <button type="button" class="btn btn--sm pa-reject-preset" data-reason="Too risky">Too risky</button>
          </div>
          <input class="pa-reject-input" type="text" maxlength="160" placeholder="Short reason" aria-label="Reason for rejection" />
          <button type="button" class="btn btn--sm btn--bad pa-reject-confirm-btn" data-task-id="${escapeHtml(
            item.task_id
          )}" data-card-id="${escapeHtml(item.card.card_id)}" ${
          state.projectApprovalsBusy ? "disabled" : ""
        }>Reject with reason</button>
          <button type="button" class="btn btn--sm pa-reject-cancel-btn">Cancel</button>
        </div>`
      : `<button type="button" class="btn btn--sm pa-reject-btn" data-task-id="${escapeHtml(
          item.task_id
        )}" data-card-id="${escapeHtml(item.card.card_id)}" ${
          state.projectApprovalsBusy ? "disabled" : ""
        }>Reject</button>`;

    return `<div class="pa-card">
      <span class="badge badge--neutral">${escapeHtml(item.card.action_class)}</span>
      <span class="pa-card__title">${escapeHtml(item.card.title)}</span>
      ${
        item.has_conflict
          ? `<span class="badge badge--bad" title="${escapeHtml(
              item.conflict_description || "Another task changes the same lines"
            )}">conflict</span>`
          : ""
      }
      ${
        item.card.warning_chip
          ? `<span class="chip-warning">${escapeHtml(item.card.warning_chip)}</span>`
          : ""
      }
      ${rejectHtml}
    </div>`;
  };

  const taskHtml = orderedIds
    .map((taskId) => {
      const task = state.history.find((t) => t.task_id === taskId);
      const list = byTask.get(taskId) ?? [];
      const writes = new Map<string, UnifiedInboxItem[]>();
      const others: UnifiedInboxItem[] = [];
      for (const item of list) {
        const path = (item.card.target_path ?? "").trim();
        const isWrite =
          (item.card.action_class === "create" ||
            item.card.action_class === "overwrite" ||
            item.card.action_class === "mkdir") &&
          path.length > 0 &&
          path !== ".";
        if (isWrite) {
          writes.set(path, [...(writes.get(path) ?? []), item]);
        } else {
          others.push(item);
        }
      }

      const fileHtml = [...writes.entries()]
        .map(([path, fileItems]) => {
          const safeCount = safeByFile.get(`${taskId}::${path}`) ?? 0;
          return `<section class="pa-file">
              <div class="pa-file__head">
                <span class="mono">${escapeHtml(path)}</span>
                <span class="badge badge--neutral">${fileItems.length} awaiting</span>
                <button type="button" class="btn btn--sm btn--ok pa-approve-file-btn" data-task-id="${escapeHtml(
                  taskId
                )}" data-file-path="${escapeHtml(path)}" ${
            safeCount === 0 || state.projectApprovalsBusy ? "disabled" : ""
          }>Approve all safe changes in this file (${safeCount})</button>
              </div>
              ${fileItems.map(cardRow).join("")}
            </section>`;
        })
        .join("");

      const otherHtml =
        others.length > 0
          ? `<section class="pa-file">
              <div class="pa-file__head">
                <span class="mono">Commands and requests</span>
                <span class="badge badge--neutral">${others.length} awaiting</span>
              </div>
              ${others.map(cardRow).join("")}
            </section>`
          : "";

      return `<section class="pa-task">
          <div class="pa-task__head">
            <strong>${escapeHtml(task?.title || task?.prompt.slice(0, 70) || "Task")}</strong>
            <span class="muted" style="font-size:0.76rem;">${escapeHtml(
              (task?.timestamp || "").slice(0, 16).replace("T", " ")
            )}</span>
            <span class="badge badge--warn">${list.length} pending</span>
          </div>
          ${fileHtml}${otherHtml}
        </section>`;
    })
    .join("");

  const note = state.projectApprovalsNote
    ? `<p class="task-action-note ${state.projectApprovalsNote.tone === "error" ? "is-error" : ""}" role="status">${escapeHtml(
        state.projectApprovalsNote.text
      )}</p>`
    : "";

  const projectName = project ? project.split("/").filter(Boolean).pop() || project : "All projects";

  return `
    <div class="modal-backdrop" id="project-approvals-backdrop">
      <div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="project-approvals-title" style="max-inline-size: 980px; width: 100%; max-block-size: 85vh; overflow-y: auto;">
        <div class="row-between" style="border-block-end: 1px solid var(--wiki-border); padding-block-end: 0.5rem; margin-block-end: 0.6rem;">
          <div>
            <h2 id="project-approvals-title" class="panel-title">Project approvals</h2>
            <p class="muted" style="font-size:0.8rem; margin:0.2rem 0 0;">${escapeHtml(
              projectName
            )} · ${items.length} pending card(s)</p>
          </div>
          <div class="row-inline">
            <button type="button" class="btn btn--sm" id="project-approvals-refresh-btn" ${
              state.projectApprovalsBusy ? "disabled" : ""
            }>Refresh</button>
            <button type="button" class="btn btn--sm" id="project-approvals-close-btn">Close</button>
          </div>
        </div>
        ${note}
        ${
          items.length === 0
            ? ""
            : `<div class="pa-toolbar">
                <span class="muted">${totalSafe} safe change(s) can be applied in this project.</span>
                <button type="button" class="btn btn--sm btn--ok" id="project-approvals-approve-all-btn" ${
                  totalSafe === 0 || state.projectApprovalsBusy ? "disabled" : ""
                }>Approve all safe changes in the project (${totalSafe})</button>
              </div>`
        }
        ${
          state.projectApprovalsBusy && items.length === 0
            ? `<p class="muted" style="font-size:0.86rem;">Reading the pending cards...</p>`
            : items.length === 0
            ? `<p class="muted" style="font-size:0.86rem;">No pending cards in this project.</p>`
            : taskHtml
        }
      </div>
    </div>`;
}

function renderShortcutsHelp(): string {
  if (!state.shortcutsHelpOpen) return "";
  const rows: Array<[string, string]> = [
    ["Ctrl + K", "Open or close the command palette"],
    ["Ctrl + Enter", "Send the current prompt"],
    ["Ctrl + Shift + A", "Approve the first pending change in the open task"],
    ["Ctrl + Shift + D", "Reject the first pending change in the open task"],
    ["Ctrl + 1 to 5", "Workbench, Dashboard, BenchBear, Settings, About"],
    ["Ctrl + L", "Open the run log of the current task"],
    ["Ctrl + ,", "Open Settings"],
    ["Ctrl + W", "Open BenchBear (when installed)"],
    ["Esc", "Close the command palette, context menu, dialog, wizard, or queue drawer"],
  ];

  return `
    <div class="modal-backdrop" id="shortcuts-help-backdrop">
      <div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="shortcuts-help-title" style="max-inline-size: 580px; width: 100%;">
        <div class="row-between" style="border-block-end: 1px solid var(--wiki-border); padding-block-end: 0.5rem; margin-block-end: 0.75rem;">
          <h2 id="shortcuts-help-title" class="panel-title">Keyboard shortcuts</h2>
          <button type="button" class="btn btn--sm" id="shortcuts-help-close-btn">Close</button>
        </div>
        <table class="shortcuts-help__table">
          <tbody>
            ${rows
              .map(
                ([keys, action]) => `<tr><td><span class="kbd">${escapeHtml(
                  keys
                )}</span></td><td>${escapeHtml(action)}</td></tr>`
              )
              .join(" ")}
          </tbody>
        </table>
        <p class="muted" style="font-size:0.78rem; margin-block-start:0.75rem;">Use Cmd in place of Ctrl on macOS. This list also lives in the README.</p>
      </div>
    </div>`;
}

function openShortcutsHelp(): void {
  state.paletteOpen = false;
  state.shortcutsHelpOpen = true;
  renderApp();
}

function renderCommandPalette(): string {
  if (!state.paletteOpen) return "";
  return `
    <div class="palette-overlay" id="palette-overlay">
      <div class="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div class="palette-search">
          <input id="palette-input" class="palette-input" type="text" placeholder="Search prompts, task titles, memories and journal" autocomplete="off" spellcheck="false" />
          <span class="palette-hint">Esc to close</span>
        </div>
        <div class="palette-list" id="palette-list">${renderPaletteList()}</div>
        <div class="palette-footer"><span>Up and Down to move</span><span>Enter to run</span></div>
      </div>
    </div>`;
}

function openPalette(): void {
  state.shortcutsHelpOpen = false;
  state.paletteOpen = true;
  state.paletteQuery = "";
  state.paletteIndex = 0;
  renderApp();
}

function closePalette(): void {
  if (!state.paletteOpen) return;
  state.paletteOpen = false;
  renderApp();
}

function runPaletteItem(index: number): void {
  const item = filteredPaletteItems()[index];
  if (!item) return;
  state.paletteOpen = false;
  renderApp();
  void item.run();
}

function updatePaletteSelection(): void {
  document.querySelectorAll<HTMLElement>("[data-palette-index]").forEach((el) => {
    el.classList.toggle("is-active", Number(el.getAttribute("data-palette-index")) === state.paletteIndex);
  });
  document.querySelector<HTMLElement>(".palette-item.is-active")?.scrollIntoView({ block: "nearest" });
}

function movePalette(delta: number): void {
  const count = filteredPaletteItems().length;
  if (count === 0) return;
  state.paletteIndex = (state.paletteIndex + delta + count) % count;
  updatePaletteSelection();
}

/// Close the topmost open overlay. Returns true when something closed.
function closeTopOverlay(): boolean {
  const contextMenu = document.getElementById("kodiak-context-menu");
  if (contextMenu) {
    contextMenu.remove();
    return true;
  }

  if (state.shortcutsHelpOpen) {
    state.shortcutsHelpOpen = false;
    renderApp();
    return true;
  }

  if (state.projectApprovalsOpen) {
    state.projectApprovalsOpen = false;
    renderApp();
    return true;
  }

  if (state.compareOpen) {
    state.compareOpen = false;
    state.compareWithTaskId = null;
    renderApp();
    return true;
  }

  const projectDialog = document.getElementById("create-project-dialog") as HTMLDialogElement | null;
  if (projectDialog?.open) {
    projectDialog.close("cancel");
    return true;
  }

  if (state.wikiAiModalOpen) {
    state.wikiAiModalOpen = false;
    renderApp();
    return true;
  }
  if (state.activeRunLog) {
    state.activeRunLog = null;
    renderApp();
    return true;
  }
  if (state.activeMemoryModal) {
    state.activeMemoryModal = null;
    renderApp();
    return true;
  }
  if (state.pendingDeleteMemoryId) {
    state.pendingDeleteMemoryId = null;
    renderApp();
    return true;
  }
  if (state.recipesOpen) {
    state.recipesOpen = false;
    state.recipeDraft = null;
    renderApp();
    return true;
  }
  if (state.pendingDeleteId) {
    state.pendingDeleteId = null;
    renderApp();
    return true;
  }
  if (state.wikiWizardOpen) {
    state.wikiWizardOpen = false;
    renderApp();
    return true;
  }
  if (state.queueDrawerOpen) {
    state.queueDrawerOpen = false;
    renderApp();
    return true;
  }
  return false;
}

function handleGlobalKeydown(e: KeyboardEvent): void {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();

  if (mod && !e.shiftKey && !e.altKey && key === "k") {
    e.preventDefault();
    if (state.paletteOpen) closePalette();
    else openPalette();
    return;
  }

  if (state.paletteOpen) {
    if (e.key === "Escape") {
      e.preventDefault();
      closePalette();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      movePalette(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      movePalette(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      runPaletteItem(state.paletteIndex);
    }
    return;
  }

  if (!mod) {
    if (e.key === "Escape") {
      if (closeTopOverlay()) e.preventDefault();
    }
    return;
  }

  if (e.altKey) return;
  if (e.shiftKey) {
    if (key === "a") {
      e.preventDefault();
      void approveFirstPending();
    } else if (key === "d") {
      e.preventDefault();
      void rejectFirstPending();
    }
    return;
  }
  switch (key) {
    case "1":
      e.preventDefault();
      goToTab("workbench");
      break;
    case "2":
      e.preventDefault();
      goToTab("dashboard");
      break;
    case "3":
      e.preventDefault();
      goToTab("wiki");
      break;
    case "4":
      e.preventDefault();
      goToTab("settings");
      break;
    case "5":
      e.preventDefault();
      goToTab("about");
      break;
    case "l":
      e.preventDefault();
      if (state.currentTask) void openRunLogForTask(state.currentTask.task_id);
      break;
    case ",":
      e.preventDefault();
      goToTab("settings");
      break;
    case "w":
      e.preventDefault();
      goToTab("wiki");
      break;
  }
}

async function openWikiWizard(): Promise<void> {
  try {
    const info = await invoke<WikiSetupInfo>("get_wiki_setup_info");
    state.wikiWizardInfo = info;
    if (info.projects_dir) {
      state.wikiWizardProjectsDir = info.projects_dir;
    }
    state.wikiWizardDetected = info.detected_projects || [];
    state.wikiWizardEnableService = info.service_enabled ?? true;
  } catch (err) {
    console.warn("Failed to get wiki setup info:", err);
    if (!state.wikiWizardProjectsDir) {
      state.wikiWizardProjectsDir = state.config?.projects_dir || "~/Projects";
    }
  }
  state.wikiWizardStep = 1;
  state.wikiWizardOpen = true;
  renderApp();
}

async function skipWikiSetup(): Promise<void> {
  try {
    const updated = await invoke<AppConfig>("set_wiki_enabled", { enabled: false });
    state.config = updated;
    state.wikiWizardOpen = false;
    if (state.tab === "wiki") {
      state.tab = "workbench";
    }
    state.uiBannerInfo = "BenchBear skipped. The navigation tab has been hidden. You can enable it anytime in Settings.";
    await refreshAllState();
  } catch (err) {
    state.uiBannerError = `Failed to skip wiki: ${String(err)}`;
    renderApp();
  }
}

async function scanWizardProjectsDir(dirPath: string): Promise<void> {
  state.wikiWizardScanning = true;
  renderApp();
  try {
    const detected = await invoke<string[]>("detect_projects_in_dir", { dirPath });
    state.wikiWizardDetected = detected;
  } catch (err) {
    state.uiBannerError = `Failed to scan directory: ${String(err)}`;
  } finally {
    state.wikiWizardScanning = false;
    renderApp();
  }
}

async function completeWikiWizard(): Promise<void> {
  state.wikiWizardSaving = true;
  renderApp();
  try {
    const payload: WikiSetupPayload = {
      enable_wiki: true,
      projects_dir: state.wikiWizardProjectsDir,
      add_to_whitelist: state.wikiWizardAddToWhitelist,
      enable_service: state.wikiWizardEnableService,
      start_now: state.wikiWizardStartNow,
    };
    const updated = await invoke<AppConfig>("complete_wiki_setup", { payload });
    state.config = updated;
    state.wikiWizardOpen = false;
    state.tab = "wiki";
    state.uiBannerInfo = "BenchBear setup complete! Repositories cataloged and wiki started.";
    await refreshAllState();
  } catch (err) {
    state.uiBannerError = `Wiki setup error: ${String(err)}`;
  } finally {
    state.wikiWizardSaving = false;
    renderApp();
  }
}

async function toggleWikiFeature(): Promise<void> {
  if (!state.config) return;
  const target = !(state.config.wiki_enabled !== false);
  try {
    const updated = await invoke<AppConfig>("set_wiki_enabled", { enabled: target });
    state.config = updated;
    if (!target && state.tab === "wiki") {
      state.tab = "workbench";
    }
    state.uiBannerInfo = target
      ? "BenchBear enabled. The navigation tab is now restored."
      : "BenchBear disabled. The navigation tab has been hidden.";
    await refreshAllState();
  } catch (err) {
    state.uiBannerError = `Failed to toggle wiki: ${String(err)}`;
    renderApp();
  }
}

function bindCascadeButtons(): void {
  document.querySelectorAll<HTMLButtonElement>(".btn-cascade-up").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!state.config) return;
      const idx = Number(btn.getAttribute("data-idx"));
      if (Number.isNaN(idx) || idx <= 0) return;

      const order = getCanonicalCascadeOrder(state.config);
      if (idx >= order.length) return;

      const tmp = order[idx - 1];
      order[idx - 1] = order[idx];
      order[idx] = tmp;

      if (!state.config.cascade) {
        state.config.cascade = { enabled: false, consent: false, order: [] };
      }
      state.config.cascade.order = order;

      const listEl = document.getElementById("cascade-order-list");
      if (listEl) {
        listEl.innerHTML = renderCascadeOrderList(state.config);
        bindCascadeButtons();
      } else {
        renderApp();
      }

      try {
        state.config = await invoke<AppConfig>("update_config", { newConfig: state.config });
      } catch (err) {
        console.error("Failed to persist cascade order:", err);
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>(".btn-cascade-down").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!state.config) return;
      const idx = Number(btn.getAttribute("data-idx"));
      const order = getCanonicalCascadeOrder(state.config);
      if (Number.isNaN(idx) || idx < 0 || idx >= order.length - 1) return;

      const tmp = order[idx + 1];
      order[idx + 1] = order[idx];
      order[idx] = tmp;

      if (!state.config.cascade) {
        state.config.cascade = { enabled: false, consent: false, order: [] };
      }
      state.config.cascade.order = order;

      const listEl = document.getElementById("cascade-order-list");
      if (listEl) {
        listEl.innerHTML = renderCascadeOrderList(state.config);
        bindCascadeButtons();
      } else {
        renderApp();
      }

      try {
        state.config = await invoke<AppConfig>("update_config", { newConfig: state.config });
      } catch (err) {
        console.error("Failed to persist cascade order:", err);
      }
    });
  });
}

function bindEvents(): void {
  // Command palette
  document.getElementById("command-palette-btn")?.addEventListener("click", () => openPalette());
  document.getElementById("palette-overlay")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closePalette();
  });
  const paletteInput = document.getElementById("palette-input") as HTMLInputElement | null;
  paletteInput?.addEventListener("input", () => {
    state.paletteQuery = paletteInput.value;
    state.paletteIndex = 0;
    const list = document.getElementById("palette-list");
    if (list) list.innerHTML = renderPaletteList();
  });
  const paletteList = document.getElementById("palette-list");
  paletteList?.addEventListener("click", (ev) => {
    const target = (ev.target as HTMLElement).closest<HTMLElement>("[data-palette-index]");
    if (target) runPaletteItem(Number(target.getAttribute("data-palette-index")));
  });
  paletteList?.addEventListener("mousemove", (ev) => {
    const target = (ev.target as HTMLElement).closest<HTMLElement>("[data-palette-index]");
    if (!target) return;
    const index = Number(target.getAttribute("data-palette-index"));
    if (index !== state.paletteIndex) {
      state.paletteIndex = index;
      updatePaletteSelection();
    }
  });

  // Global Clipboard copy click handler
  document.querySelectorAll<HTMLElement>("[data-copy-text]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const txt = btn.getAttribute("data-copy-text") ?? "";
      const lbl = btn.getAttribute("data-copy-label") ?? "Content";
      await copyToClipboard(txt, lbl);
    });
  });

  // Copy full task transcript button
  document.getElementById("copy-task-transcript-btn")?.addEventListener("click", async () => {
    if (state.currentTask) {
      await copyToClipboard(taskAsMarkdown(state.currentTask), "Full task transcript");
    }
  });

  // Copy all ticker lines
  document.getElementById("ticker-copy-all-btn")?.addEventListener("click", async () => {
    const lines = state.ticker.map((t) => `[${t.timestamp.slice(11, 19)}] [${t.level}] ${t.message}`).join("\n");
    await copyToClipboard(lines, "All ticker lines");
  });

  // Mark as user-authored button handler (§2.4 Slice 2.2)
  document.querySelectorAll<HTMLButtonElement>(".btn-user-authored").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const projectDir = btn.getAttribute("data-project") ?? "";
      const targetPath = btn.getAttribute("data-target") ?? "";
      if (!projectDir || !targetPath) return;

      const confirmed = confirm(
        `Mark "${targetPath}" as a user-authored grounding source?\n\nThis records an override in the audit journal so future AI plans treat this file as an authoritative source rather than unverified output.`
      );
      if (!confirmed) return;

      try {
        await invoke("mark_file_user_authored", { projectDir, targetPath });
        state.uiBannerInfo = `Marked "${targetPath}" as user-authored in journal.`;
        if (btn.parentElement) {
          btn.parentElement.innerHTML = `<span class="chip-user-authored">USER-AUTHORED (OVERRIDE)</span>`;
        }
      } catch (err) {
        state.uiBannerError = `Failed to mark file as user-authored: ${err}`;
        renderApp();
      }
    });
  });

  // Refresh memories from disk
  document.getElementById("refresh-memories-btn")?.addEventListener("click", async () => {
    try {
      state.memories = await invoke<MemoryEntry[]>("get_memories");
      state.uiBannerInfo = "Rescanned memories from ~/.local/share/kodiak/memory/.";
      renderApp();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });

  // Open New Memory modal
  const handleOpenNewMemory = openNewMemoryModal;
  document.getElementById("add-memory-btn")?.addEventListener("click", handleOpenNewMemory);
  document.getElementById("quick-new-memory-btn")?.addEventListener("click", handleOpenNewMemory);

  // View memory modal
  document.querySelectorAll<HTMLElement>("[data-view-memory]").forEach((el) => {
    el.addEventListener("click", () => {
      const id = el.getAttribute("data-view-memory");
      const found = state.memories.find((m) => m.id === id);
      if (found) {
        state.activeMemoryModal = found;
        state.isEditingMemory = false;
        renderApp();
      }
    });
  });

  // Close / Edit from view memory modal
  document.getElementById("view-mem-close-btn")?.addEventListener("click", () => {
    state.activeMemoryModal = null;
    renderApp();
  });
  document.getElementById("view-mem-edit-btn")?.addEventListener("click", () => {
    state.isEditingMemory = true;
    renderApp();
  });

  // Edit memory modal actions
  document.querySelectorAll<HTMLElement>("[data-edit-memory]").forEach((el) => {
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const id = el.getAttribute("data-edit-memory");
      const found = state.memories.find((m) => m.id === id);
      if (found) {
        state.activeMemoryModal = { ...found };
        state.isEditingMemory = true;
        renderApp();
      }
    });
  });
  document.getElementById("edit-mem-close-btn")?.addEventListener("click", () => {
    state.activeMemoryModal = null;
    state.isEditingMemory = false;
    renderApp();
  });
  document.getElementById("edit-mem-cancel-btn")?.addEventListener("click", () => {
    state.activeMemoryModal = null;
    state.isEditingMemory = false;
    renderApp();
  });

  // Save memory
  document.getElementById("edit-mem-save-btn")?.addEventListener("click", async () => {
    const title = (document.getElementById("mem-edit-title") as HTMLInputElement)?.value.trim() ?? "";
    const id = (document.getElementById("mem-edit-id") as HTMLInputElement)?.value.trim() ?? "";
    const tagsRaw = (document.getElementById("mem-edit-tags") as HTMLInputElement)?.value.trim() ?? "";
    const scope = (document.getElementById("mem-edit-scope") as HTMLSelectElement)?.value ?? "global";
    const cloudShare = (document.getElementById("mem-edit-cloudshare") as HTMLInputElement)?.checked ?? false;
    const body = (document.getElementById("mem-edit-body") as HTMLTextAreaElement)?.value ?? "";

    if (!title) {
      state.uiBannerError = "Please enter a memory title.";
      renderApp();
      return;
    }

    const tags = tagsRaw
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    const slug = id || title.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");

    const entryToSave: MemoryEntry = {
      id: slug,
      title,
      tags,
      scope,
      cloud_share: cloudShare,
      updated: new Date().toISOString(),
      body,
      warning: null,
    };

    try {
      await invoke<MemoryEntry>("save_memory", { entry: entryToSave });
      state.memories = await invoke<MemoryEntry[]>("get_memories");
      state.activeMemoryModal = null;
      state.isEditingMemory = false;
      state.uiBannerInfo = `Saved memory @${slug}.`;
      renderApp();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });

  // Catch me up: five-line recap from the local model
  document.querySelectorAll<HTMLElement>(".compare-open-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.compareOpen = true;
      state.compareWithTaskId = null;
      renderApp();
    });
  });
  document.getElementById("compare-close-btn")?.addEventListener("click", () => {
    state.compareOpen = false;
    state.compareWithTaskId = null;
    renderApp();
  });
  document.getElementById("compare-back-btn")?.addEventListener("click", () => {
    state.compareWithTaskId = null;
    renderApp();
  });
  document.getElementById("compare-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      state.compareOpen = false;
      state.compareWithTaskId = null;
      renderApp();
    }
  });

  // Project-wide approval panel
  document.getElementById("project-approvals-btn")?.addEventListener("click", () => {
    void openProjectApprovals();
  });
  document.getElementById("project-approvals-close-btn")?.addEventListener("click", () => {
    state.projectApprovalsOpen = false;
    renderApp();
  });
  document.getElementById("project-approvals-refresh-btn")?.addEventListener("click", () => {
    state.projectApprovalsBusy = true;
    renderApp();
    void refreshProjectApprovals();
  });
  document.getElementById("project-approvals-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      state.projectApprovalsOpen = false;
      renderApp();
    }
  });
  document.getElementById("project-approvals-approve-all-btn")?.addEventListener("click", async () => {
    if (state.projectApprovalsBusy) return;
    state.projectApprovalsBusy = true;
    renderApp();
    try {
      const res = await invoke<TaskApprovalResult>("approve_project_safe_cards", {
        projectDir: state.config?.active_project ?? "",
      });
      const parts = [`${res.approved_count} safe change(s) approved across the project`];
      if (res.skipped_count > 0) parts.push(`${res.skipped_count} left for review`);
      if (res.failed_count > 0) parts.push(`${res.failed_count} failed`);
      state.projectApprovalsNote = { text: `${parts.join(", ")}.`, tone: "info" };
      await refreshAllState();
      await refreshProjectApprovals();
    } catch (err) {
      state.projectApprovalsBusy = false;
      state.projectApprovalsNote = { text: `Approve failed: ${String(err)}`, tone: "error" };
      renderApp();
    }
  });
  document.querySelectorAll<HTMLElement>(".pa-approve-file-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      const targetPath = btn.getAttribute("data-file-path");
      if (!taskId || !targetPath || state.projectApprovalsBusy) return;
      state.projectApprovalsBusy = true;
      renderApp();
      try {
        const res = await invoke<FileApprovalResult>("approve_file_cards", { taskId, targetPath });
        const parts = [`${res.approved_count} safe change(s) approved in ${targetPath}`];
        if (res.skipped_count > 0) parts.push(`${res.skipped_count} left for review`);
        if (res.failed_count > 0) parts.push(`${res.failed_count} failed`);
        state.projectApprovalsNote = { text: `${parts.join(", ")}.`, tone: "info" };
        await refreshAllState();
        await refreshProjectApprovals();
      } catch (err) {
        state.projectApprovalsBusy = false;
        state.projectApprovalsNote = { text: `Approve failed: ${String(err)}`, tone: "error" };
        renderApp();
      }
    });
  });
  const rejectCard = async (btn: HTMLElement) => {
    const taskId = btn.getAttribute("data-task-id");
    const cardId = btn.getAttribute("data-card-id");
    if (!taskId || !cardId || state.projectApprovalsBusy) return;
    const input = btn.parentElement?.querySelector<HTMLInputElement>(".pa-reject-input");
    const reason = (input?.value ?? "").trim().slice(0, 160);
    state.projectApprovalsBusy = true;
    state.projectApprovalsReject = null;
    renderApp();
    try {
      const rejected = await invoke<number>("batch_reject_cards", {
        targets: [{ task_id: taskId, card_id: cardId }],
        reason,
      });
      state.projectApprovalsNote = {
        text:
          rejected > 0
            ? `Rejected 1 card. ${reason ? `Reason: ${reason}.` : "No reason given."}`
            : "The card was not rejected.",
        tone: "info",
      };
      await refreshAllState();
      await refreshProjectApprovals();
    } catch (err) {
      state.projectApprovalsBusy = false;
      state.projectApprovalsNote = { text: `Reject failed: ${String(err)}`, tone: "error" };
      renderApp();
    }
  };

  document.querySelectorAll<HTMLElement>(".pa-reject-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const taskId = btn.getAttribute("data-task-id");
      const cardId = btn.getAttribute("data-card-id");
      if (!taskId || !cardId) return;
      state.projectApprovalsReject = {
        cardKey: `${taskId}::${cardId}`,
        taskId,
        cardId,
      };
      renderApp();
      requestAnimationFrame(() => {
        document
          .querySelector<HTMLInputElement>("#project-approvals-backdrop .pa-reject-input")
          ?.focus();
      });
    });
  });
  document.querySelectorAll<HTMLElement>(".pa-reject-confirm-btn").forEach((btn) => {
    btn.addEventListener("click", () => void rejectCard(btn));
  });
  document.querySelectorAll<HTMLElement>(".pa-reject-cancel-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.projectApprovalsReject = null;
      renderApp();
    });
  });
  // The same presets as the Queue form. A click fills the field, and the user
  // still confirms the reject.
  document.querySelectorAll<HTMLElement>(".pa-reject-preset").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = document.querySelector<HTMLInputElement>(".pa-reject-input");
      if (!input) return;
      input.value = btn.getAttribute("data-reason") ?? "";
      input.focus();
    });
  });
  document.querySelectorAll<HTMLInputElement>(".pa-reject-input").forEach((input) => {
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const confirmBtn = input.parentElement?.querySelector<HTMLElement>(".pa-reject-confirm-btn");
        if (confirmBtn) void rejectCard(confirmBtn);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        state.projectApprovalsReject = null;
        renderApp();
      }
    });
  });
  document.querySelectorAll<HTMLElement>(".compare-pick-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.compareWithTaskId = btn.getAttribute("data-task-id");
      renderApp();
    });
  });

  document.querySelectorAll<HTMLElement>(".export-report-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      if (!taskId) return;
      (btn as HTMLButtonElement).disabled = true;
      try {
        const path = await invoke<string>("export_task_report", { taskId });
        const message = `Report saved to ${path} and opened.`;
        state.uiBannerInfo = message;
        state.uiBannerError = null;
        state.taskActionNote = { taskId, text: message, tone: "info" };
      } catch (err) {
        const message = `Could not save the report: ${String(err)}`;
        state.uiBannerError = message;
        state.taskActionNote = { taskId, text: message, tone: "error" };
      }
      renderApp();
    });
  });

  document.querySelectorAll<HTMLElement>("[data-catch-up-task]").forEach((el) => {
    el.addEventListener("click", () => {
      void startCatchUp(el.getAttribute("data-catch-up-task"));
    });
  });
  document.getElementById("catch-up-session-btn")?.addEventListener("click", () => {
    void startCatchUp(null);
  });
  document.getElementById("catch-up-close-btn")?.addEventListener("click", () => {
    state.catchUp = null;
    renderApp();
  });

  // Suggested next step from the project planning files
  document.querySelectorAll<HTMLElement>("[data-use-next-step]").forEach((el) => {
    el.addEventListener("click", () => {
      if (!state.nextStep) return;
      state.promptText = state.nextStep.prompt;
      state.mentionQuery = null;
      renderApp();
      requestAnimationFrame(() => {
        const input = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
        input?.focus();
        input?.setSelectionRange(input.value.length, input.value.length);
      });
    });
  });
  document.getElementById("next-step-rescan-btn")?.addEventListener("click", () => {
    void refreshNextStepSuggestion(true);
  });

  // Project recipes
  document.querySelectorAll<HTMLElement>("[data-use-recipe]").forEach((el) => {
    el.addEventListener("click", () => {
      const id = el.getAttribute("data-use-recipe");
      const recipe = state.memories.find((m) => m.id === id);
      if (!recipe) return;
      state.promptText = recipe.body;
      state.mentionQuery = null;
      renderApp();
      requestAnimationFrame(() => {
        const input = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
        input?.focus();
        input?.setSelectionRange(input.value.length, input.value.length);
      });
    });
  });
  document.getElementById("recipe-manage-btn")?.addEventListener("click", openRecipesDialog);
  document.getElementById("recipe-close-btn")?.addEventListener("click", () => {
    state.recipesOpen = false;
    state.recipeDraft = null;
    renderApp();
  });
  document.getElementById("recipe-clear-btn")?.addEventListener("click", () => {
    state.recipeDraft = null;
    renderApp();
  });
  document.querySelectorAll<HTMLElement>("[data-edit-recipe]").forEach((el) => {
    el.addEventListener("click", () => {
      const id = el.getAttribute("data-edit-recipe");
      const recipe = state.memories.find((m) => m.id === id);
      if (!recipe) return;
      state.recipeDraft = { id: recipe.id, name: recipe.title, prompt: recipe.body };
      renderApp();
    });
  });
  document.querySelectorAll<HTMLElement>("[data-remove-recipe]").forEach((el) => {
    el.addEventListener("click", () => {
      const id = el.getAttribute("data-remove-recipe");
      if (id) state.pendingDeleteMemoryId = id;
      renderApp();
    });
  });
  document.getElementById("recipe-save-btn")?.addEventListener("click", async () => {
    const name = (document.getElementById("recipe-name-input") as HTMLInputElement)?.value.trim() ?? "";
    const prompt =
      (document.getElementById("recipe-prompt-input") as HTMLTextAreaElement)?.value.trim() ?? "";
    if (!name || !prompt) {
      state.uiBannerError = "Please enter a recipe name and a prompt.";
      renderApp();
      return;
    }
    const editingId = state.recipeDraft?.id ?? "";
    const existing = editingId ? state.memories.find((m) => m.id === editingId) : undefined;
    const slug =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || "recipe";
    const entry: MemoryEntry = {
      id: editingId || `recipe-${slug}-${Date.now().toString(36)}`,
      title: name,
      tags: Array.from(new Set([...(existing?.tags ?? []), "recipe"])),
      scope: `project:${state.config!.active_project}`,
      cloud_share: existing?.cloud_share ?? false,
      updated: new Date().toISOString(),
      body: prompt,
      warning: null,
    };
    try {
      await invoke<MemoryEntry>("save_memory", { entry });
      state.memories = await invoke<MemoryEntry[]>("get_memories");
      state.recipesOpen = false;
      state.recipeDraft = null;
      state.uiBannerInfo = editingId ? `Recipe updated: ${name}.` : `Recipe saved: ${name}.`;
      renderApp();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });

  // Delete memory confirmation
  document.querySelectorAll<HTMLElement>("[data-delete-memory]").forEach((el) => {
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      state.pendingDeleteMemoryId = el.getAttribute("data-delete-memory");
      renderApp();
    });
  });
  document.getElementById("delete-mem-cancel-btn")?.addEventListener("click", () => {
    state.pendingDeleteMemoryId = null;
    renderApp();
  });
  document.getElementById("delete-mem-confirm-btn")?.addEventListener("click", async () => {
    const id = state.pendingDeleteMemoryId;
    state.pendingDeleteMemoryId = null;
    if (!id) return;
    try {
      state.memories = await invoke<MemoryEntry[]>("delete_memory", { id });
      if (state.recipeDraft?.id === id) state.recipeDraft = null;
      if (state.activeMemoryModal?.id === id) {
        state.activeMemoryModal = null;
        state.isEditingMemory = false;
      }
      state.uiBannerInfo = `Deleted memory @${id}.`;
      renderApp();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });

  // Prompt Mention picking and autocomplete
  document.querySelectorAll<HTMLElement>("[data-pick-mention]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-pick-mention");
      if (!id) return;
      const promptEl = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
      if (!promptEl) return;
      const text = promptEl.value;
      const atIdx = text.lastIndexOf("@");
      if (atIdx >= 0) {
        state.promptText = text.slice(0, atIdx) + `@${id} `;
      } else {
        state.promptText = text + `@${id} `;
      }
      state.mentionQuery = null;
      renderApp();
      const newPromptEl = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
      newPromptEl?.focus();
    });
  });

  // Sidebar
  document.getElementById("sidebar-toggle-btn")?.addEventListener("click", () => {
    state.sidebarCollapsed = !state.sidebarCollapsed;
    saveCollapsedState({ sidebarCollapsed: state.sidebarCollapsed });
    renderApp();
  });
  document.getElementById("sidebar-projects-toggle")?.addEventListener("click", () => {
    state.sidebarProjectsCollapsed = !state.sidebarProjectsCollapsed;
    saveCollapsedState({ sidebarProjectsCollapsed: state.sidebarProjectsCollapsed });
    renderApp();
  });
  document.getElementById("rescan-projects-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    handleRescanProjects(true);
  });
  document.getElementById("new-project-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    void openCreateProjectModal("project");
  });
  const searchInput = document.getElementById("sidebar-project-search") as HTMLInputElement | null;
  searchInput?.addEventListener("input", (e) => {
    const target = e.target as HTMLInputElement;
    const pos = target.selectionStart ?? 0;
    state.projectSearchQuery = target.value;
    renderApp();
    const nextInput = document.getElementById("sidebar-project-search") as HTMLInputElement | null;
    if (nextInput) {
      nextInput.focus();
      try {
        nextInput.setSelectionRange(pos, pos);
      } catch {}
    }
  });
  searchInput?.addEventListener("keydown", async (e) => {
    if (e.key === "Escape") {
      state.projectSearchQuery = "";
      renderApp();
      const nextInput = document.getElementById("sidebar-project-search") as HTMLInputElement | null;
      nextInput?.focus();
    } else if (e.key === "Enter") {
      const q = (state.projectSearchQuery || "").trim().toLowerCase();
      const exclusion = new Set(state.config?.exclusion_list ?? []);
      const matching = (state.config?.whitelist ?? []).filter((w) => {
        const name = w.path.split("/").filter(Boolean).pop() ?? w.path;
        if (exclusion.has(w.path) || exclusion.has(name)) return false;
        return name.toLowerCase().includes(q) || w.path.toLowerCase().includes(q);
      });
      if (matching.length > 0) {
        const first = matching[0];
        if (state.config && state.config.active_project !== first.path) {
          state.config.active_project = first.path;
          state.tab = "workbench";
          await invoke<AppConfig>("update_config", { newConfig: state.config });
          await refreshAllState();
        }
      }
    }
  });
  document.getElementById("sidebar-project-search-clear")?.addEventListener("click", () => {
    state.projectSearchQuery = "";
    renderApp();
    const nextInput = document.getElementById("sidebar-project-search") as HTMLInputElement | null;
    nextInput?.focus();
  });
  document.getElementById("sidebar-memories-toggle")?.addEventListener("click", () => {
    state.sidebarMemoriesCollapsed = !state.sidebarMemoriesCollapsed;
    saveCollapsedState({ sidebarMemoriesCollapsed: state.sidebarMemoriesCollapsed });
    renderApp();
  });
  document.getElementById("sidebar-tasks-toggle")?.addEventListener("click", () => {
    state.sidebarTasksCollapsed = !state.sidebarTasksCollapsed;
    saveCollapsedState({ sidebarTasksCollapsed: state.sidebarTasksCollapsed });
    renderApp();
  });
  document.querySelectorAll<HTMLElement>("[data-select-project]").forEach((el) => {
    el.addEventListener("click", async () => {
      if (!state.config || state.runningPipeline) return;
      const targetProj = el.getAttribute("data-select-project");
      if (state.config.active_project !== targetProj) {
        state.config.active_project = targetProj;
        state.currentTask = null;
        state.liveDraft = null;
        state.readOnlyHistorical = false;
        state.promptText = "";
        state.stages = { interpret: "idle", execute: "idle", verify: "idle", done: "idle" };
      }
      state.tab = "workbench";
      await invoke<AppConfig>("update_config", { newConfig: state.config });
      await refreshAllState();
    });
    el.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      const p = el.getAttribute("data-select-project");
      if (p) {
        showProjectContextMenu(ev.clientX, ev.clientY, p);
      }
    });
  });
  document.querySelectorAll<HTMLElement>("[data-open-task]").forEach((el) => {
    el.addEventListener("click", () => openTaskReadOnly(el.getAttribute("data-open-task") ?? ""));
  });
  document.querySelectorAll<HTMLElement>("[data-star-task]").forEach((el) => {
    el.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      try {
        await invoke<TaskRecord>("toggle_task_star", { taskId: el.getAttribute("data-star-task") });
        await refreshAllState();
      } catch (err) {
        state.uiBannerError = String(err);
        renderApp();
      }
    });
  });
  document.querySelectorAll<HTMLElement>("[data-delete-task]").forEach((el) => {
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      state.pendingDeleteId = el.getAttribute("data-delete-task");
      renderApp();
    });
  });
  document.getElementById("delete-cancel-btn")?.addEventListener("click", () => {
    state.pendingDeleteId = null;
    renderApp();
  });
  document.getElementById("delete-confirm-btn")?.addEventListener("click", async () => {
    const id = state.pendingDeleteId;
    state.pendingDeleteId = null;
    if (!id) return;
    try {
      await invoke<TaskRecord[]>("delete_task_record", { taskId: id });
      if (state.currentTask?.task_id === id) {
        state.currentTask = null;
        state.readOnlyHistorical = false;
      }
      await refreshAllState();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });

  // Load into Workbench: prefill prompt + active project, stay editable, leave read-only mode (do not run)
  document.getElementById("load-to-workbench-btn")?.addEventListener("click", async () => {
    const t = state.currentTask;
    if (!t) return;
    state.promptText = t.prompt;
    if (state.config && state.config.whitelist.some((w) => w.path === t.project_dir)) {
      state.config.active_project = t.project_dir;
      await invoke<AppConfig>("update_config", { newConfig: state.config });
    }
    state.readOnlyHistorical = false;
    state.currentTask = null;
    state.stages = { interpret: "idle", execute: "idle", verify: "idle", done: "idle" };
    resetLiveRun(false);
    await refreshAllState();
  });

  // Re-run in same project: prefill prompt + target, leave read-only mode, and execute immediately
  document.getElementById("rerun-btn")?.addEventListener("click", async () => {
    const t = state.currentTask;
    if (!t || !state.config) return;
    state.promptText = t.prompt;
    if (state.config.whitelist.some((w) => w.path === t.project_dir)) {
      state.config.active_project = t.project_dir;
      await invoke<AppConfig>("update_config", { newConfig: state.config });
    }
    state.readOnlyHistorical = false;
    state.currentTask = null;
    state.stages = { interpret: "idle", execute: "idle", verify: "idle", done: "idle" };
    resetLiveRun(false);
    await refreshAllState();
    document.getElementById("run-pipeline-btn")?.click();
  });

  // Ticker scroll lock + collapse + hover pause
  document.getElementById("ticker-lock-btn")?.addEventListener("click", () => {
    state.tickerLocked = !state.tickerLocked;
    renderApp();
  });
  document.getElementById("ticker-collapse-btn")?.addEventListener("click", () => {
    state.tickerCollapsed = !state.tickerCollapsed;
    renderApp();
  });
  const tickerEl = document.getElementById("ticker-body");
  tickerEl?.addEventListener("mouseenter", () => (tickerHover = true));
  tickerEl?.addEventListener("mouseleave", () => {
    tickerHover = false;
    if (!state.tickerLocked && tickerEl) tickerEl.scrollTop = tickerEl.scrollHeight;
  });

  // Navigation tabs (exiting historical mode if clicking Workbench)
  document.querySelectorAll<HTMLElement>("[data-suggest]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const text = btn.getAttribute("data-suggest") ?? "";
      state.promptText = text;
      const input = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
      if (input) {
        input.value = text;
        input.focus();
      } else {
        renderApp();
        const next = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
        next?.focus();
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-nav") as ActiveTab;
      if (target) {
        state.tab = target;
        if (target === "workbench" && state.readOnlyHistorical) {
          state.readOnlyHistorical = false;
          state.currentTask = null;
        }
        state.uiBannerError = null;
        state.uiBannerInfo = null;
        renderApp();
      }
    });
  });

  // Dismiss banners
  document.getElementById("dismiss-error-btn")?.addEventListener("click", () => {
    state.uiBannerError = null;
    renderApp();
  });
  document.getElementById("dismiss-info-btn")?.addEventListener("click", () => {
    state.uiBannerInfo = null;
    renderApp();
  });

  // Update banner & Software Updates handlers
  document.getElementById("banner-view-update-btn")?.addEventListener("click", () => {
    state.tab = "settings";
    renderApp();
    requestAnimationFrame(() => {
      document.getElementById("updates-settings-section")?.scrollIntoView({ behavior: "smooth" });
    });
  });
  document.getElementById("banner-dismiss-update-btn")?.addEventListener("click", () => {
    state.updateBannerDismissed = true;
    renderApp();
  });
  const handleSkipLatestUpdate = async () => {
    const ver = state.updateCheck?.latest_version;
    if (!ver) return;
    try {
      state.config = await invoke<AppConfig>("skip_update_version", { version: ver });
      state.updateBannerDismissed = true;
      state.uiBannerInfo = `Skipped update notice for Kodiak v${ver}.`;
      renderApp();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  };
  document.getElementById("banner-skip-update-btn")?.addEventListener("click", handleSkipLatestUpdate);
  document.getElementById("skip-update-btn")?.addEventListener("click", handleSkipLatestUpdate);
  document.getElementById("clear-skipped-update-btn")?.addEventListener("click", async () => {
    try {
      state.config = await invoke<AppConfig>("skip_update_version", { version: null });
      state.updateBannerDismissed = false;
      state.uiBannerInfo = "Cleared skipped update version.";
      renderApp();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });
  document.getElementById("cfg-check-for-updates")?.addEventListener("change", async (e) => {
    if (!state.config) return;
    const checked = (e.target as HTMLInputElement).checked;
    state.config.check_for_updates = checked;
    try {
      state.config = await invoke<AppConfig>("update_config", { newConfig: state.config });
      state.uiBannerInfo = checked
        ? "Enabled opt-in startup update checks."
        : "Disabled startup update checks.";
      renderApp();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });
  document.getElementById("check-updates-now-btn")?.addEventListener("click", () => {
    void runUpdateCheck(false);
  });
  document.getElementById("about-check-updates-btn")?.addEventListener("click", () => {
    void runUpdateCheck(false);
  });
  document.getElementById("about-view-update-btn")?.addEventListener("click", () => {
    state.tab = "settings";
    renderApp();
    requestAnimationFrame(() => {
      document.getElementById("updates-settings-section")?.scrollIntoView({ behavior: "smooth" });
    });
  });
  document.getElementById("update-include-wiki-toggle")?.addEventListener("change", (e) => {
    state.updateIncludeWiki = (e.target as HTMLInputElement).checked;
    renderApp();
  });
  document.getElementById("download-update-btn")?.addEventListener("click", async () => {
    const u = state.updateCheck;
    if (!u || state.updateDownloading) return;
    const assets = getSelectedUpdateAssets(u, state.updateIncludeWiki);
    if (assets.length === 0) return;
    state.updateDownloading = true;
    state.updateError = null;
    renderApp();
    try {
      state.updateDownloadResult = await invoke<UpdateDownloadResult>("download_kodiak_update", {
        version: u.latest_version,
        assets,
        platformKind: u.platform_kind,
      });
      state.uiBannerInfo = `Downloaded and verified Kodiak v${u.latest_version} update assets.`;
    } catch (err) {
      state.updateError = String(err);
    } finally {
      state.updateDownloading = false;
      renderApp();
    }
  });
  document.getElementById("open-update-dir-btn")?.addEventListener("click", async () => {
    const dir = state.updateDownloadResult?.download_dir;
    if (!dir) return;
    try {
      await invoke("open_update_download_dir", { dirPath: dir });
    } catch (err) {
      state.updateError = String(err);
      renderApp();
    }
  });
  document.getElementById("copy-update-cmd-btn")?.addEventListener("click", async () => {
    const cmd = state.updateDownloadResult?.install_command;
    if (!cmd) return;
    await copyToClipboard(cmd, "Copied install command");
  });
  document.getElementById("launch-update-installer-btn")?.addEventListener("click", async () => {
    const file = state.updateDownloadResult?.primary_installer_path;
    if (!file) return;
    try {
      await invoke("launch_downloaded_installer", { filePath: file });
    } catch (err) {
      state.updateError = String(err);
      renderApp();
    }
  });

  // Status line details
  document.getElementById("status-details-btn")?.addEventListener("click", () => {
    state.statusDetailsOpen = !state.statusDetailsOpen;
    renderApp();
  });
  document.getElementById("status-notice-btn")?.addEventListener("click", () => {
    state.statusDetailsOpen = true;
    renderApp();
  });

  // Cruise Control toggle
  document.getElementById("cruise-toggle-btn")?.addEventListener("click", async () => {
    try {
      const next = !state.cruiseControl;
      state.cruiseControl = await invoke<boolean>("set_cruise_control", { enabled: next });
      renderApp();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });

  // Refresh health
  document.getElementById("refresh-health-btn")?.addEventListener("click", async () => {
    await refreshAllState();
  });

  // Start Lumo Bridge button (in health strip or workbench banner)
  const handleStartBridge = async () => {
    state.startingBridge = true;
    state.uiBannerError = null;
    renderApp();
    try {
      state.health = await invoke<HealthStatus>("start_lumo_bridge");
      state.uiBannerInfo = "Lumo Bridge started and verified healthy via GET /v1/models.";
    } catch (err) {
      state.uiBannerError = String(err);
    } finally {
      state.startingBridge = false;
      renderApp();
    }
  };
  document.getElementById("start-bridge-btn")?.addEventListener("click", handleStartBridge);
  document.getElementById("start-bridge-inline-btn")?.addEventListener("click", handleStartBridge);

  document.getElementById("stop-bridge-btn")?.addEventListener("click", async () => {
    state.stoppingBridge = true;
    state.uiBannerError = null;
    renderApp();
    try {
      state.health = await invoke<HealthStatus>("stop_lumo_bridge");
      state.uiBannerInfo = "Lumo Bridge (lumo-tamer) stopped.";
    } catch (err) {
      state.uiBannerError = String(err);
    } finally {
      state.stoppingBridge = false;
      renderApp();
    }
  });

  // Theme preference buttons
  document.querySelectorAll<HTMLElement>("[data-theme-pref]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pref = btn.getAttribute("data-theme-pref") as ThemePreference | null;
      if (!pref) return;
      applyThemePreference(pref);
      renderApp();
    });
  });

  // Lumo Auth: jump from banner/health strip to Settings -> Lumo Auth
  const openLumoAuthSettings = async () => {
    state.tab = "settings";
    renderApp();
    try {
      state.lumoAuthStatus = await invoke<LumoAuthStatus>("check_lumo_auth");
      renderApp();
    } catch {
      // ignore
    }
    document.getElementById("lumo-auth-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  document.getElementById("stage-reauth-lumo-btn")?.addEventListener("click", openLumoAuthSettings);
  document.getElementById("health-reauth-lumo-btn")?.addEventListener("click", openLumoAuthSettings);
  document.getElementById("banner-reauth-lumo-btn")?.addEventListener("click", openLumoAuthSettings);

  // First-run checklist actions
  document.getElementById("setup-checklist-hide-btn")?.addEventListener("click", () => {
    state.setupChecklistHidden = true;
    renderApp();
  });
  document.getElementById("setup-start-bridge-btn")?.addEventListener("click", () => {
    void handleStartBridge();
  });
  document.getElementById("setup-reauth-btn")?.addEventListener("click", () => {
    void openLumoAuthSettings();
  });
  document.getElementById("setup-refresh-models-btn")?.addEventListener("click", () => {
    void refreshAllState();
  });
  document.getElementById("setup-add-project-btn")?.addEventListener("click", () => {
    void openCreateProjectModal("project");
  });
  document.getElementById("setup-first-task-btn")?.addEventListener("click", focusPrompt);
  document.getElementById("setup-benchbear-btn")?.addEventListener("click", () => {
    void openWikiWizard();
  });

  // Diff viewer: per-file view tabs and Open in editor
  document.querySelectorAll<HTMLButtonElement>(".file-diff__tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.diffKey ?? "";
      const view = (btn.dataset.diffView ?? "diff") as "diff" | "before" | "after";
      state.diffViews[key] = view;
      const root = [...document.querySelectorAll<HTMLElement>(".file-diff")].find(
        (el) => el.dataset.diffKey === key
      );
      if (!root) return;
      root
        .querySelectorAll<HTMLButtonElement>(".file-diff__tab")
        .forEach((b) => b.classList.toggle("is-on", b.dataset.diffView === view));
      root
        .querySelectorAll<HTMLElement>("[data-diff-pane]")
        .forEach((p) => p.classList.toggle("is-hidden", p.dataset.diffPane !== view));
      if (view === "before") void loadDiffBefore(key, btn.dataset.targetPath ?? "");
    });
  });
  document.querySelectorAll<HTMLElement>(".file-diff").forEach((root) => {
    const key = root.dataset.diffKey ?? "";
    if (key && !(key in state.diffChanges)) void loadTaskDiff(key);
  });
  // Open the task behind one history line.
  document.querySelectorAll<HTMLButtonElement>(".file-history__link").forEach((btn) => {
    btn.addEventListener("click", () => {
      const taskId = btn.dataset.taskId ?? "";
      if (taskId) openTaskReadOnly(taskId);
    });
  });

  // Read the journal for one file: which task changed it and when.
  document.querySelectorAll<HTMLButtonElement>(".file-history-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const key = btn.dataset.historyKey ?? "";
      const projectDir = btn.dataset.project ?? "";
      const targetPath = btn.dataset.targetPath ?? "";
      if (!key || !projectDir || !targetPath) return;
      state.fileHistory[key] = "loading";
      renderApp();
      try {
        state.fileHistory[key] = await invoke<JournalEntry[]>("file_change_history", {
          projectDir,
          targetPath,
          limit: 10,
        });
      } catch (err) {
        delete state.fileHistory[key];
        state.uiBannerError = `Could not read the file history: ${String(err)}`;
      }
      renderApp();
    });
  });

  document.querySelectorAll<HTMLButtonElement>(".file-diff__open").forEach((btn) => {
    btn.addEventListener("click", () => {
      void invoke("open_project_file", {
        projectDir: btn.dataset.project ?? "",
        targetPath: btn.dataset.target ?? "",
      }).catch((err) => {
        state.uiBannerError = `Could not open the file: ${String(err)}`;
        renderApp();
      });
    });
  });

  // Shortcut help dialog
  document.getElementById("shortcuts-help-close-btn")?.addEventListener("click", () => {
    state.shortcutsHelpOpen = false;
    renderApp();
  });
  document.getElementById("shortcuts-help-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      state.shortcutsHelpOpen = false;
      renderApp();
    }
  });

  
  document.getElementById("dismiss-lumo-auth-banner-btn")?.addEventListener("click", () => {
    state.lumoAuthBannerDismissed = true;
    renderApp();
  });

  document.getElementById("cfg-stop-lumo-on-exit")?.addEventListener("change", async (e) => {
    if (!state.config) return;
    const checked = (e.target as HTMLInputElement).checked;
    state.config.stop_lumo_on_exit = checked;
    try {
      state.config = await invoke<AppConfig>("update_config", { newConfig: state.config });
      state.uiBannerInfo = checked
        ? "Enabled automatic lumo-tamer shutdown when Kodiak closes."
        : "Disabled automatic lumo-tamer shutdown when Kodiak closes.";
      renderApp();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });

  // Lumo Auth: Check status
  document.getElementById("lumo-check-auth-btn")?.addEventListener("click", async () => {
    state.lumoAuthBusy = true;
    state.uiBannerError = null;
    renderApp();
    try {
      state.lumoAuthStatus = await invoke<LumoAuthStatus>("check_lumo_auth");
    } catch (err) {
      state.uiBannerError = String(err);
    } finally {
      state.lumoAuthBusy = false;
      renderApp();
    }
  });

  // Lumo Auth: Step 1 - Launch browser with CDP
  document.getElementById("lumo-launch-browser-btn")?.addEventListener("click", async () => {
    state.lumoAuthBusy = true;
    state.uiBannerError = null;
    state.uiBannerInfo = null;
    renderApp();
    try {
      const msg = await invoke<string>("launch_lumo_login_browser");
      state.uiBannerInfo = msg;
      state.lumoAuthStatus = await invoke<LumoAuthStatus>("check_lumo_auth");
    } catch (err) {
      state.uiBannerError = String(err);
    } finally {
      state.lumoAuthBusy = false;
      renderApp();
    }
  });

  // Lumo Auth: Step 2 - Extract tokens & restart lumo-tamer
  document.getElementById("lumo-complete-auth-btn")?.addEventListener("click", async () => {
    state.lumoAuthBusy = true;
    state.uiBannerError = null;
    state.uiBannerInfo = null;
    renderApp();
    try {
      state.health = await invoke<HealthStatus>("complete_lumo_auth");
      state.lumoAuthStatus = await invoke<LumoAuthStatus>("check_lumo_auth");
      state.lumoAuthBannerDismissed = false;
      state.uiBannerInfo = "Lumo tokens extracted and lumo-tamer restarted cleanly.";
    } catch (err) {
      state.uiBannerError = String(err);
    } finally {
      state.lumoAuthBusy = false;
      renderApp();
    }
  });

  // Prompt input sync & @ mention detection
  const promptEl = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
  promptEl?.addEventListener("input", () => {
    state.promptText = promptEl.value;
    const val = promptEl.value;
    const selStart = promptEl.selectionStart ?? val.length;
    const textBeforeCursor = val.slice(0, selStart);
    const lastAt = textBeforeCursor.lastIndexOf("@");
    if (lastAt >= 0) {
      const query = textBeforeCursor.slice(lastAt + 1);
      if (!query.includes(" ")) {
        state.mentionQuery = query;
        const picker = document.getElementById("mention-picker");
        if (!picker) {
          renderApp();
          const p = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
          p?.focus();
          p?.setSelectionRange(selStart, selStart);
        } else {
          picker.outerHTML = renderMentionPicker();
          bindMentionPickerItems();
        }
        return;
      }
    }
    if (state.mentionQuery !== null) {
      state.mentionQuery = null;
      const picker = document.getElementById("mention-picker");
      if (picker) picker.remove();
    }
  });

  promptEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      document.getElementById("run-pipeline-btn")?.click();
    }
  });

  function bindMentionPickerItems() {
    document.querySelectorAll<HTMLElement>("[data-pick-mention]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-pick-mention");
        if (!id) return;
        const pEl = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
        if (!pEl) return;
        const text = pEl.value;
        const atIdx = text.lastIndexOf("@");
        if (atIdx >= 0) {
          state.promptText = text.slice(0, atIdx) + `@${id} `;
        } else {
          state.promptText = text + `@${id} `;
        }
        state.mentionQuery = null;
        renderApp();
        const newEl = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
        newEl?.focus();
      });
    });
  }

  // Quick project selector in Workbench
  const quickProjEl = document.getElementById("active-project-QuickSelect") as HTMLSelectElement | null;
  quickProjEl?.addEventListener("change", async () => {
    if (!state.config) return;
    const newPath = quickProjEl.value || null;
    if (state.config.active_project !== newPath) {
      state.config.active_project = newPath;
      state.currentTask = null;
      state.liveDraft = null;
      state.readOnlyHistorical = false;
      state.promptText = "";
      state.stages = { interpret: "idle", execute: "idle", verify: "idle", done: "idle" };
    }
    await invoke<AppConfig>("update_config", { newConfig: state.config });
    await refreshAllState();
  });
  document.getElementById("wb-new-project-btn")?.addEventListener("click", () => {
    void openCreateProjectModal("project");
  });
  document.getElementById("wb-empty-new-project-btn")?.addEventListener("click", () => {
    void openCreateProjectModal("project");
  });

  // Top Workbench Context Header Actions
  document.getElementById("wb-new-task-btn")?.addEventListener("click", () => {
    state.currentTask = null;
    state.liveDraft = null;
    state.readOnlyHistorical = false;
    state.promptText = "";
    state.followupText = "";
    state.expandedRounds = {};
    state.planReviseText = "";
    state.uncheckedPlanSteps = {};
    state.uiBannerError = null;
    state.stages = { interpret: "idle", execute: "idle", verify: "idle", done: "idle" };
    renderApp();
    const promptInput = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
    promptInput?.focus();
  });

  document.getElementById("wb-pause-after-plan-toggle")?.addEventListener("change", async (ev) => {
    if (!state.config) return;
    const checked = (ev.currentTarget as HTMLInputElement).checked;
    state.config.pause_after_plan = checked;
    try {
      state.config = await invoke<AppConfig>("update_config", { newConfig: state.config });
      state.uiBannerInfo = checked
        ? "Plan Review Gate enabled — tasks will pause after Stage 1 for your approval."
        : "Plan Review Gate disabled — tasks will execute automatically after planning.";
      renderApp();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });

  document.getElementById("wb-auto-repair-toggle")?.addEventListener("change", async (ev) => {
    if (!state.config) return;
    const checked = (ev.currentTarget as HTMLInputElement).checked;
    state.config.auto_repair_enabled = checked;
    try {
      state.config = await invoke<AppConfig>("update_config", { newConfig: state.config });
      state.uiBannerInfo = checked
        ? `Auto-repair loop enabled (max ${state.config.max_auto_repair_rounds ?? 2} rounds).`
        : "Auto-repair loop disabled.";
      renderApp();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });

  document.getElementById("wb-dismiss-error-btn")?.addEventListener("click", () => {
    state.currentTask = null;
    state.liveDraft = null;
    state.uiBannerError = null;
    state.stages = { interpret: "idle", execute: "idle", verify: "idle", done: "idle" };
    renderApp();
  });

  // Exit read-only historical mode
  const exitReadOnly = () => {
    state.readOnlyHistorical = false;
    state.currentTask = null;
    renderApp();
  };
  document.getElementById("exit-readonly-btn")?.addEventListener("click", exitReadOnly);
  document.getElementById("return-workbench-btn")?.addEventListener("click", exitReadOnly);

  // Run pipeline / enqueue task asynchronously without blocking prompt input (§2.1 Slice 2)
  document.getElementById("wb-mission-toggle")?.addEventListener("change", (ev) => {
    const draft = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
    if (draft) state.promptText = draft.value;
    state.missionMode = (ev.currentTarget as HTMLInputElement).checked;
    renderApp();
    const next = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
    if (next) {
      next.focus();
      next.setSelectionRange(next.value.length, next.value.length);
    }
  });

  document.getElementById("wb-mission-steps")?.addEventListener("change", (ev) => {
    const draft = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
    if (draft) state.promptText = draft.value;
    const raw = Number((ev.currentTarget as HTMLInputElement).value);
    state.missionMaxSteps = Number.isFinite(raw)
      ? Math.min(20, Math.max(1, Math.round(raw)))
      : 8;
    renderApp();
  });

  document.getElementById("mission-stop-btn")?.addEventListener("click", async () => {
    if (!state.missionId) return;
    try {
      const changed = await invoke<number>("cancel_mission", { missionId: state.missionId });
      state.uiBannerInfo = `Mission stopped (${changed} step${changed === 1 ? "" : "s"} cancelled).`;
      state.queueItems = await invoke<QueueItem[]>("get_queue_items");
      state.missions = await invoke<MissionRecord[]>("list_missions").catch(() => state.missions);
      renderApp();
    } catch (err) {
      state.uiBannerError = `Could not stop the mission: ${String(err)}`;
      renderApp();
    }
  });

  document.getElementById("mission-dismiss-btn")?.addEventListener("click", () => {
    state.missionId = null;
    renderApp();
  });

  document.querySelectorAll<HTMLElement>(".mission-step__open").forEach((btn) => {
    btn.addEventListener("click", () => {
      const taskId = btn.getAttribute("data-task-id");
      if (taskId) openTaskReadOnly(taskId);
    });
  });

  document.getElementById("run-pipeline-btn")?.addEventListener("click", async () => {
    const draftInput = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
    const prompt = (draftInput?.value ?? state.promptText).trim();
    if (!prompt) {
      state.uiBannerError = "Please enter a task prompt before submitting.";
      renderApp();
      return;
    }
    state.readOnlyHistorical = false;
    state.uiBannerError = null;
    state.uiBannerInfo = null;

    if (state.missionMode) {
      state.uiBannerInfo = "Reading the project documents to plan the first step...";
      renderApp();
      try {
        const res = await invoke<MissionStartResult>("start_mission", {
          prompt,
          projectRoot: state.config?.active_project ?? null,
          docPaths: null,
          maxSteps: state.missionMaxSteps,
        });
        state.promptText = "";
        state.missionId = res.mission_id;
        state.missions = await invoke<MissionRecord[]>("list_missions").catch(() => state.missions);
        const docsUsed = res.doc_paths.length ? ` using ${res.doc_paths.join(", ")}` : "";
        const noteText = res.note ? ` ${res.note.trim()}` : "";
        state.uiBannerInfo = `Mission started. Kodiak plans one step at a time${docsUsed}.${noteText}`;
        resetLiveRun(false);
        STAGE_ORDER.forEach((s) => (state.stages[s] = "idle"));
        state.queueItems = await invoke<QueueItem[]>("get_queue_items");
        renderApp(true);
      } catch (err) {
        state.uiBannerError = `Could not plan the mission: ${String(err)}`;
        renderApp();
      }
      return;
    }

    try {
      const item = await invoke<QueueItem>("enqueue_task", {
        prompt,
        projectRoot: state.config?.active_project ?? null,
        waitForPreviousApproval: state.queueWaitForApproval ?? true,
      });
      state.promptText = "";
      state.uiBannerInfo = `Task queued (#${item.queue_id}) — running asynchronously via multi-task queue.`;
      resetLiveRun(false);
      STAGE_ORDER.forEach((s) => (state.stages[s] = "idle"));
      const qItems = await invoke<QueueItem[]>("get_queue_items");
      state.queueItems = qItems;
      renderApp(true);
    } catch (err) {
      state.uiBannerError = `Failed to queue task: ${String(err)}`;
      renderApp();
    }
  });

  // Stop / Cancel active task on demand
  const handleStopActiveTask = async () => {
    try {
      await invoke("cancel_active_iteration").catch(() => {});
      const activeItem = state.queueItems.find(
        (i) => i.status === "interpreting" || i.status === "local_working" || i.status === "verifying" || i.status === "queued"
      );
      if (activeItem) {
        await invoke<QueueItem>("cancel_queue_item", { queueId: activeItem.queue_id });
      }
      state.runningPipeline = false;
      state.uiBannerInfo = "Task stopped by user.";
      STAGE_ORDER.forEach((s) => {
        if (state.stages[s] === "active") state.stages[s] = "failed";
      });
      state.ticker.push({
        level: "warn",
        message: "Task execution stopped by user.",
        timestamp: new Date().toLocaleTimeString(),
      });
      await refreshAllState();
      renderApp();
    } catch (err) {
      state.uiBannerError = `Cannot stop task: ${String(err)}`;
      renderApp();
    }
  };
  document.getElementById("stop-active-task-btn")?.addEventListener("click", handleStopActiveTask);
  document.getElementById("ticker-stop-btn")?.addEventListener("click", handleStopActiveTask);

  // Retry failed stage only (§7)
  document.getElementById("retry-stage-btn")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget as HTMLElement;
    const taskId = btn.getAttribute("data-task-id");
    if (!taskId) return;
    // Seed progress from the persisted task so the bar re-enters at the retried stage
    const seeded = stagesFromTask(state.currentTask);
    const failed = state.currentTask?.failed_stage as StageName | undefined;
    if (failed) {
      const idx = STAGE_ORDER.indexOf(failed);
      STAGE_ORDER.forEach((s, i) => {
        if (i >= idx) seeded[s] = "idle";
      });
    }
    state.stages = seeded;
    resetLiveRun(true);
    state.runningPipeline = true;
    state.uiBannerError = null;
    renderApp();
    try {
      const updated = await invoke<TaskRecord>("retry_task_stage", { taskId });
      state.currentTask = updated;
      state.liveDraft = updated.failed_stage === "execute" ? state.liveDraft : null;
      await refreshAllState();
    } catch (err) {
      state.uiBannerError = String(err);
    } finally {
      state.runningPipeline = false;
      renderApp();
    }
  });

  // Approve card
  document.querySelectorAll<HTMLElement>(".approve-card-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      const cardId = btn.getAttribute("data-card-id");
      if (!taskId || !cardId) return;
      try {
        const updated = await invoke<TaskRecord>("approve_card", { taskId, cardId });
        state.currentTask = updated;
        await refreshAllState();
      } catch (err) {
        state.uiBannerError = String(err);
        renderApp();
      }
    });
  });

  // Approve all safe changes in one file
  document.querySelectorAll<HTMLElement>(".approve-file-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      const targetPath = btn.getAttribute("data-file-path");
      if (!taskId || !targetPath) return;
      (btn as HTMLButtonElement).disabled = true;
      try {
        const res = await invoke<FileApprovalResult>("approve_file_cards", {
          taskId,
          targetPath,
        });
        const parts = [`${res.approved_count} safe change(s) approved in ${targetPath}`];
        if (res.skipped_count > 0) parts.push(`${res.skipped_count} left for review`);
        if (res.failed_count > 0) parts.push(`${res.failed_count} failed`);
        const message = `${parts.join(", ")}.`;
        state.uiBannerInfo = message;
        state.uiBannerError = null;
        state.taskActionNote = { taskId, text: message, tone: "info" };
        await refreshAllState();
        const fresh = state.history.find((h) => h.task_id === state.currentTask?.task_id);
        if (fresh) state.currentTask = fresh;
      } catch (err) {
        const message = `Approve by file failed: ${String(err)}`;
        state.uiBannerError = message;
        state.taskActionNote = { taskId, text: message, tone: "error" };
      }
      renderApp();
    });
  });

  // Approve all safe changes in the task, using the same rule as the file button
  document.querySelectorAll<HTMLElement>(".approve-task-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      if (!taskId) return;
      (btn as HTMLButtonElement).disabled = true;
      try {
        const res = await invoke<TaskApprovalResult>("approve_task_safe_cards", { taskId });
        const parts = [`${res.approved_count} safe change(s) approved in the task`];
        if (res.skipped_count > 0) parts.push(`${res.skipped_count} left for review`);
        if (res.failed_count > 0) parts.push(`${res.failed_count} failed`);
        const message = `${parts.join(", ")}.`;
        state.uiBannerInfo = message;
        state.uiBannerError = null;
        state.taskActionNote = { taskId, text: message, tone: "info" };
        await refreshAllState();
        const fresh = state.history.find((h) => h.task_id === state.currentTask?.task_id);
        if (fresh) state.currentTask = fresh;
      } catch (err) {
        const message = `Approve in task failed: ${String(err)}`;
        state.uiBannerError = message;
        state.taskActionNote = { taskId, text: message, tone: "error" };
      }
      renderApp();
    });
  });

  // Undo every file change from a task. A file that changed after the task
  // stops the undo until the user confirms the overwrite.
  const runUndo = async (taskId: string, force: boolean) => {
    try {
      const report = await invoke<UndoReport>("undo_task", { taskId, force });
      if (report.conflicts.length > 0 && !force) {
        state.undoConflicts = { taskId, files: report.conflicts };
        state.uiBannerInfo = null;
        state.uiBannerError = null;
        renderApp();
        return;
      }
      state.undoConflicts = null;
      // Undo changes the final content and archives the saved copies.
      state.diffChanges = {};
      state.diffBefore = {};
      const parts = [`${report.restored.length} file(s) restored`];
      if (report.removed.length) parts.push(`${report.removed.length} file(s) removed`);
      if (report.overwritten.length)
        parts.push(`${report.overwritten.length} newer file(s) overwritten`);
      if (report.skipped.length) parts.push(`${report.skipped.length} file(s) skipped`);
      state.uiBannerInfo = `Undo complete: ${parts.join(", ")}.`;
      state.uiBannerError = null;
      await refreshAllState();
      const fresh = state.history.find((h) => h.task_id === taskId);
      if (fresh) state.currentTask = fresh;
      renderApp();
    } catch (err) {
      state.uiBannerError = `Undo failed: ${String(err)}`;
      renderApp();
    }
  };

  // Revert one file. The other files from the task keep their content.
  const runUndoFile = async (taskId: string, targetPath: string, force: boolean) => {
    try {
      const report = await invoke<UndoReport>("undo_file", { taskId, targetPath, force });
      if (report.conflicts.length > 0 && !force) {
        state.undoConflicts = { taskId, files: report.conflicts, targetPath };
        state.uiBannerInfo = null;
        state.uiBannerError = null;
        renderApp();
        return;
      }
      state.undoConflicts = null;
      state.diffChanges = {};
      state.diffBefore = {};
      const parts = [`Reverted ${targetPath}`];
      if (report.removed.length) parts.push("the created file was removed");
      if (report.overwritten.length) parts.push("newer content was overwritten");
      const message = `${parts.join(", ")}. The other files from this task did not change.`;
      state.uiBannerInfo = message;
      state.uiBannerError = null;
      state.taskActionNote = { taskId, text: message, tone: "info" };
      await refreshAllState();
      const fresh = state.history.find((h) => h.task_id === taskId);
      if (fresh) state.currentTask = fresh;
      renderApp();
    } catch (err) {
      const message = `Revert failed: ${String(err)}`;
      state.uiBannerError = message;
      state.taskActionNote = { taskId, text: message, tone: "error" };
      renderApp();
    }
  };

  document.querySelectorAll<HTMLElement>(".revert-file-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      const targetPath = btn.getAttribute("data-file-path");
      if (!taskId || !targetPath) return;
      const confirmed = window.confirm(
        `Revert only ${targetPath}? Kodiak puts back the saved copy of this file. The other files from this task stay as they are. Commands that ran are not undone.`
      );
      if (!confirmed) return;
      await runUndoFile(taskId, targetPath, false);
    });
  });

  document.querySelectorAll<HTMLElement>(".undo-task-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      if (!taskId) return;
      const confirmed = window.confirm(
        "Undo every file change from this task? Kodiak puts back the saved copies and removes files the task created. Commands that ran are not undone."
      );
      if (!confirmed) return;
      await runUndo(taskId, false);
    });
  });

  document.querySelectorAll<HTMLElement>(".undo-anyway-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      if (!taskId) return;
      const targetPath = btn.getAttribute("data-file-path");
      if (targetPath) {
        await runUndoFile(taskId, targetPath, true);
      } else {
        await runUndo(taskId, true);
      }
    });
  });

  document.getElementById("undo-cancel-btn")?.addEventListener("click", () => {
    state.undoConflicts = null;
    renderApp();
  });

  // Reject card / Decline request
  document.querySelectorAll<HTMLElement>(".reject-card-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      const cardId = btn.getAttribute("data-card-id");
      if (!taskId || !cardId) return;
      const reasonInput = document.querySelector<HTMLInputElement>(
        `.reject-reason-input[data-card-id="${cardId}"]`
      );
      const reason = reasonInput ? reasonInput.value : "Declined by user";
      try {
        const updated = await invoke<TaskRecord>("reject_card", {
          taskId,
          cardId,
          reason,
        });
        state.currentTask = updated;
        await refreshAllState();
      } catch (err) {
        state.uiBannerError = String(err);
        renderApp();
      }
    });
  });

  // Use suggested default for information request
  document.querySelectorAll<HTMLElement>(".use-suggestion-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cardId = btn.getAttribute("data-card-id");
      const suggestion = btn.getAttribute("data-suggestion");
      if (!cardId || suggestion === null) return;
      const textarea = document.querySelector<HTMLTextAreaElement>(
        `.request-info-textarea[data-card-id="${cardId}"]`
      );
      if (textarea) {
        textarea.value = suggestion;
        textarea.focus();
      }
    });
  });

  // Provide information request
  document.querySelectorAll<HTMLElement>(".provide-info-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      const cardId = btn.getAttribute("data-card-id");
      if (!taskId || !cardId) return;
      const textarea = document.querySelector<HTMLTextAreaElement>(
        `.request-info-textarea[data-card-id="${cardId}"]`
      );
      const userInfo = textarea?.value?.trim() ?? "";
      if (!userInfo) {
        state.uiBannerError = "Please enter information before providing.";
        renderApp();
        return;
      }
      try {
        const updated = await invoke<TaskRecord>("provide_request_info", {
          taskId,
          cardId,
          userInfo,
        });
        state.currentTask = updated;
        await refreshAllState();
      } catch (err) {
        state.uiBannerError = String(err);
        renderApp();
      }
    });
  });

  // Skip information request
  document.querySelectorAll<HTMLElement>(".skip-info-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      const cardId = btn.getAttribute("data-card-id");
      if (!taskId || !cardId) return;
      try {
        const updated = await invoke<TaskRecord>("skip_request_info", {
          taskId,
          cardId,
        });
        state.currentTask = updated;
        await refreshAllState();
      } catch (err) {
        state.uiBannerError = String(err);
        renderApp();
      }
    });
  });

  // Helper for running iterative actions (including from historical tasks)
  const runIterativeAction = async (
    taskId: string,
    startStage: StageName,
    fn: () => Promise<TaskRecord>
  ) => {
    const target = state.history.find((h) => h.task_id === taskId) ?? state.currentTask;
    if (target) {
      state.currentTask = target;
      if (state.config && state.config.whitelist.some((w) => w.path === target.project_dir)) {
        state.config.active_project = target.project_dir;
      }
    }
    state.readOnlyHistorical = false;
    state.tab = "workbench";
    const seeded = stagesFromTask(state.currentTask);
    const idx = STAGE_ORDER.indexOf(startStage);
    STAGE_ORDER.forEach((s, i) => {
      if (i >= idx) seeded[s] = "idle";
    });
    state.stages = seeded;
    resetLiveRun(true);
    state.runningPipeline = true;
    state.uiBannerError = null;
    state.uiBannerInfo = null;
    renderApp(true);
    try {
      const updated = await fn();
      state.currentTask = updated;
      state.liveDraft = updated.failed_stage === "execute" ? state.liveDraft : null;
      await refreshAllState();
    } catch (err) {
      state.uiBannerError = String(err);
    } finally {
      state.runningPipeline = false;
      renderApp();
    }
  };

  // Re-plan / Re-execute / Re-verify from any stage
  document.querySelectorAll<HTMLElement>(".rerun-stage-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      const stage = btn.getAttribute("data-stage") as "interpret" | "execute" | "verify" | null;
      if (!taskId || !stage) return;
      await runIterativeAction(taskId, stage, () =>
        invoke<TaskRecord>("rerun_task_from_stage", {
          taskId,
          stage,
          userNote: null,
        })
      );
    });
  });

  // Resume paused task / Re-plan with provided info
  document.getElementById("resume-paused-btn")?.addEventListener("click", async (ev) => {
    const taskId = (ev.currentTarget as HTMLElement).getAttribute("data-task-id");
    if (!taskId) return;
    await runIterativeAction(taskId, "execute", () =>
      invoke<TaskRecord>("resume_paused_task", { taskId, replanWithInfo: false })
    );
  });

  document.getElementById("replan-paused-btn")?.addEventListener("click", async (ev) => {
    const taskId = (ev.currentTarget as HTMLElement).getAttribute("data-task-id");
    if (!taskId) return;
    await runIterativeAction(taskId, "interpret", () =>
      invoke<TaskRecord>("resume_paused_task", { taskId, replanWithInfo: true })
    );
  });

  // Provide information request AND immediately resume/re-plan
  document.querySelectorAll<HTMLElement>(".provide-resume-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      const cardId = btn.getAttribute("data-card-id");
      if (!taskId || !cardId) return;
      const textarea = document.querySelector<HTMLTextAreaElement>(
        `.request-info-textarea[data-card-id="${cardId}"]`
      );
      const userInfo = textarea?.value?.trim() ?? "";
      if (!userInfo) {
        state.uiBannerError = "Please enter information before providing and resuming.";
        renderApp();
        return;
      }
      await runIterativeAction(taskId, "execute", async () => {
        await invoke<TaskRecord>("provide_request_info", { taskId, cardId, userInfo });
        return invoke<TaskRecord>("resume_paused_task", { taskId, replanWithInfo: false });
      });
    });
  });

  // Grant capability request AND immediately resume
  document.querySelectorAll<HTMLElement>(".grant-resume-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      const cardId = btn.getAttribute("data-card-id");
      if (!taskId || !cardId) return;
      await runIterativeAction(taskId, "execute", async () => {
        await invoke<TaskRecord>("approve_card", { taskId, cardId });
        return invoke<TaskRecord>("resume_paused_task", { taskId, replanWithInfo: false });
      });
    });
  });

  // Per-step Retry (no feedback)
  document.querySelectorAll<HTMLElement>(".retry-step-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      const stepIdStr = btn.getAttribute("data-step-id");
      if (!taskId || !stepIdStr) return;
      const stepId = Number(stepIdStr);
      await runIterativeAction(taskId, "execute", () =>
        invoke<TaskRecord>("retry_task_step", {
          taskId,
          stepId,
          feedback: null,
          reverify: false,
        })
      );
    });
  });

  // Per-step Revise with Feedback
  document.querySelectorAll<HTMLElement>(".revise-step-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      const stepIdStr = btn.getAttribute("data-step-id");
      const cardId = btn.getAttribute("data-card-id");
      if (!taskId || !stepIdStr) return;
      const stepId = Number(stepIdStr);
      const cardInput = cardId
        ? document.querySelector<HTMLInputElement>(`.step-feedback-input[data-card-id="${cardId}"]`)
        : null;
      const stepInput = document.querySelector<HTMLInputElement>(
        `.step-feedback-input[data-step-id="${stepId}"]`
      );
      const feedback = (cardInput?.value || stepInput?.value || "").trim();
      if (!feedback) {
        state.uiBannerError = "Enter revision feedback in the input field before clicking Revise with Feedback.";
        renderApp();
        return;
      }
      await runIterativeAction(taskId, "execute", () =>
        invoke<TaskRecord>("retry_task_step", {
          taskId,
          stepId,
          feedback,
          reverify: false,
        })
      );
    });
  });

  // Fix shell/command errors from card output in next round
  document.querySelectorAll<HTMLElement>(".fix-card-errors-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      const cardId = btn.getAttribute("data-card-id");
      if (!taskId || !cardId) return;
      const card = state.currentTask?.action_cards.find((c) => c.card_id === cardId);
      const excerpt = (card?.execution_output ?? "").slice(0, 1400);
      const followupPrompt = `Fix the errors reported in Step #${card?.step_id ?? "?"} (${card?.shell_command ?? card?.title ?? "command"}):\n${excerpt}`;
      await runIterativeAction(taskId, "interpret", () =>
        invoke<TaskRecord>("continue_task_round", {
          taskId,
          followupPrompt,
          autoRepairOverride: null,
        })
      );
    });
  });

  // Verification Fix & Re-verify
  document.getElementById("verify-fix-btn")?.addEventListener("click", async (ev) => {
    const taskId = (ev.currentTarget as HTMLElement).getAttribute("data-task-id");
    if (!taskId) return;
    const guidance = (document.getElementById("verify-fix-guidance") as HTMLInputElement)?.value.trim() ?? "";
    const ver = state.currentTask?.verification;
    const followupPrompt =
      `Address verification ${ver?.verdict?.toUpperCase() ?? "issues"}: ${ver?.rationale ?? "Fix reported issues."}` +
      (guidance ? `\nUser guidance: ${guidance}` : "");
    await runIterativeAction(taskId, "interpret", () =>
      invoke<TaskRecord>("continue_task_round", {
        taskId,
        followupPrompt,
        autoRepairOverride: null,
      })
    );
  });

  // Plan Review Gate actions
  document.querySelectorAll<HTMLInputElement>(".plan-step-checkbox").forEach((chk) => {
    chk.addEventListener("change", () => {
      const stepId = Number(chk.getAttribute("data-step-id"));
      if (!Number.isFinite(stepId)) return;
      state.uncheckedPlanSteps[stepId] = !chk.checked;
    });
  });

  document.getElementById("plan-revise-input")?.addEventListener("input", (ev) => {
    state.planReviseText = (ev.target as HTMLInputElement).value;
  });

  document.getElementById("approve-plan-btn")?.addEventListener("click", async (ev) => {
    const taskId = (ev.currentTarget as HTMLElement).getAttribute("data-task-id");
    if (!taskId) return;
    const enabledStepIds = Array.from(
      document.querySelectorAll<HTMLInputElement>(".plan-step-checkbox")
    )
      .filter((chk) => chk.checked)
      .map((chk) => Number(chk.getAttribute("data-step-id")))
      .filter((n) => Number.isFinite(n));
    if (enabledStepIds.length === 0) {
      state.uiBannerError = "Select at least one step before executing the plan.";
      renderApp();
      return;
    }
    state.uncheckedPlanSteps = {};
    state.planReviseText = "";
    await runIterativeAction(taskId, "execute", () =>
      invoke<TaskRecord>("approve_plan_and_execute", {
        taskId,
        enabledStepIds,
      })
    );
  });

  document.getElementById("revise-plan-btn")?.addEventListener("click", async (ev) => {
    const taskId = (ev.currentTarget as HTMLElement).getAttribute("data-task-id");
    if (!taskId) return;
    const feedback = state.planReviseText.trim();
    if (!feedback) {
      state.uiBannerError = "Enter feedback describing how to revise the plan.";
      renderApp();
      return;
    }
    state.planReviseText = "";
    state.uncheckedPlanSteps = {};
    await runIterativeAction(taskId, "interpret", () =>
      invoke<TaskRecord>("revise_pending_plan", { taskId, feedback })
    );
  });

  document.getElementById("discard-plan-btn")?.addEventListener("click", async (ev) => {
    const taskId = (ev.currentTarget as HTMLElement).getAttribute("data-task-id");
    if (!taskId) return;
    try {
      const updated = await invoke<TaskRecord>("discard_pending_plan", { taskId });
      state.currentTask = updated;
      state.uncheckedPlanSteps = {};
      state.planReviseText = "";
      await refreshAllState();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });

  // Follow-up round prompt sync & submit
  document.getElementById("followup-prompt-input")?.addEventListener("input", (ev) => {
    state.followupText = (ev.target as HTMLTextAreaElement).value;
  });

  document.getElementById("followup-prompt-input")?.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
      ev.preventDefault();
      document.getElementById("continue-round-btn")?.click();
    }
  });

  document.getElementById("continue-round-btn")?.addEventListener("click", async (ev) => {
    const taskId = (ev.currentTarget as HTMLElement).getAttribute("data-task-id");
    if (!taskId) return;
    const followupPrompt = state.followupText.trim();
    if (!followupPrompt) {
      state.uiBannerError = "Enter a follow-up instruction before running the next round.";
      renderApp();
      return;
    }
    state.followupText = "";
    await runIterativeAction(taskId, "interpret", () =>
      invoke<TaskRecord>("continue_task_round", {
        taskId,
        followupPrompt,
        autoRepairOverride: null,
      })
    );
  });

  // Start a fresh task from the first turn's prompt
  document.querySelectorAll<HTMLElement>(".copy-prompt-to-input-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = btn.getAttribute("data-prompt") ?? "";
      state.promptText = p;
      state.followupText = "";
      state.planReviseText = "";
      state.uncheckedPlanSteps = {};
      state.expandedRounds = {};
      state.currentTask = null;
      state.liveDraft = null;
      state.readOnlyHistorical = false;
      state.uiBannerError = null;
      state.stages = { interpret: "idle", execute: "idle", verify: "idle", done: "idle" };
      renderApp();
      const input = document.getElementById("task-prompt-input") as HTMLTextAreaElement | null;
      if (input) {
        input.value = p;
        input.focus();
      }
    });
  });

  // Expand / collapse previous round snapshots
  document.querySelectorAll<HTMLElement>(".round-toggle-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const num = Number(btn.getAttribute("data-round-num"));
      if (!Number.isFinite(num)) return;
      const wasExpanded = btn.getAttribute("data-expanded") === "1";
      state.expandedRounds[num] = !wasExpanded;
      renderApp();
    });
  });

  // History: open task as read-only
  document.querySelectorAll<HTMLElement>(".open-history-btn").forEach((btn) => {
    btn.addEventListener("click", () => openTaskReadOnly(btn.getAttribute("data-task-id") ?? ""));
  });

  // Wiki tab controls & Service operations
  const handleStartWiki = async () => {
    state.startingWiki = true;
    state.uiBannerError = null;
    renderApp();
    try {
      state.health = await invoke<HealthStatus>("start_wiki_server");
      await refreshAllState();
    } catch (err) {
      state.uiBannerError = String(err);
    } finally {
      state.startingWiki = false;
      renderApp();
    }
  };
  document.getElementById("start-wiki-btn")?.addEventListener("click", handleStartWiki);
  document.getElementById("settings-start-wiki-btn")?.addEventListener("click", handleStartWiki);

  const handleStopWiki = async () => {
    state.stoppingWiki = true;
    state.uiBannerError = null;
    renderApp();
    try {
      state.health = await invoke<HealthStatus>("stop_wiki_server");
      await refreshAllState();
    } catch (err) {
      state.uiBannerError = String(err);
    } finally {
      state.stoppingWiki = false;
      renderApp();
    }
  };
  document.getElementById("stop-wiki-btn")?.addEventListener("click", handleStopWiki);
  document.getElementById("settings-stop-wiki-btn")?.addEventListener("click", handleStopWiki);

  const handleSyncWiki = async () => {
    state.syncingWiki = true;
    state.uiBannerError = null;
    renderApp();
    try {
      const msg = await invoke<string>("sync_wiki_catalog");
      state.uiBannerInfo = msg || "BenchBear catalog synced.";
      await refreshAllState();
      const iframe = document.getElementById("benchbear-iframe") as HTMLIFrameElement | null;
      if (iframe && state.health?.wiki_url) {
        iframe.src = state.health.wiki_url;
      }
    } catch (err) {
      state.uiBannerError = String(err);
    } finally {
      state.syncingWiki = false;
      renderApp();
    }
  };
  document.getElementById("sync-wiki-btn")?.addEventListener("click", handleSyncWiki);
  document.getElementById("settings-sync-wiki-btn")?.addEventListener("click", handleSyncWiki);

  const handleRebuildWikiAssets = async () => {
    state.rebuildingWikiAssets = true;
    state.uiBannerError = null;
    renderApp();
    try {
      const msg = await invoke<string>("rebuild_wiki_assets");
      state.uiBannerInfo = msg || "Assets indexed and catalog synced.";
      await refreshAllState();
      const iframe = document.getElementById("benchbear-iframe") as HTMLIFrameElement | null;
      if (iframe && state.health?.wiki_url) {
        iframe.src = state.health.wiki_url;
      }
    } catch (err) {
      state.uiBannerError = String(err);
    } finally {
      state.rebuildingWikiAssets = false;
      renderApp();
    }
  };
  document.getElementById("rebuild-wiki-assets-btn")?.addEventListener("click", handleRebuildWikiAssets);
  document.getElementById("settings-rebuild-assets-btn")?.addEventListener("click", handleRebuildWikiAssets);

  document.getElementById("recheck-wiki-btn")?.addEventListener("click", async () => {
    await refreshAllState();
  });

  document.getElementById("reload-wiki-iframe-btn")?.addEventListener("click", () => {
    const iframe = document.getElementById("benchbear-iframe") as HTMLIFrameElement | null;
    if (iframe && state.health?.wiki_url) {
      iframe.src = state.health.wiki_url;
    }
  });

  document.getElementById("open-wiki-inventory-btn")?.addEventListener("click", () => {
    const iframe = document.getElementById("benchbear-iframe") as HTMLIFrameElement | null;
    if (iframe && state.health?.wiki_url) {
      iframe.src = `${state.health.wiki_url.replace(/\/$/, "")}/inventory-hub/`;
    }
  });

  // Wiki Setup Wizard & Feature Toggle Listeners
  document.getElementById("banner-open-wizard-btn")?.addEventListener("click", openWikiWizard);
  document.getElementById("settings-open-wizard-btn")?.addEventListener("click", openWikiWizard);
  document.getElementById("banner-skip-wizard-btn")?.addEventListener("click", skipWikiSetup);
  document.getElementById("toggle-wiki-feature-btn")?.addEventListener("click", toggleWikiFeature);

  document.getElementById("wizard-close-x-btn")?.addEventListener("click", () => {
    state.wikiWizardOpen = false;
    renderApp();
  });

  document.getElementById("wizard-skip-step1-btn")?.addEventListener("click", () => {
    skipWikiSetup();
  });

  document.getElementById("wizard-next-step1-btn")?.addEventListener("click", () => {
    state.wikiWizardStep = 2;
    if (state.wikiWizardDetected.length === 0 && state.wikiWizardProjectsDir) {
      scanWizardProjectsDir(state.wikiWizardProjectsDir);
    } else {
      renderApp();
    }
  });

  document.getElementById("wizard-back-step2-btn")?.addEventListener("click", () => {
    state.wikiWizardStep = 1;
    renderApp();
  });

  document.getElementById("wizard-scan-dir-btn")?.addEventListener("click", () => {
    const input = (document.getElementById("wizard-projects-dir-input") as HTMLInputElement)?.value.trim();
    if (input) {
      state.wikiWizardProjectsDir = input;
      scanWizardProjectsDir(input);
    }
  });

  document.getElementById("wizard-next-step2-btn")?.addEventListener("click", () => {
    const input = (document.getElementById("wizard-projects-dir-input") as HTMLInputElement)?.value.trim();
    if (input) {
      state.wikiWizardProjectsDir = input;
    }
    const addWhitelist = (document.getElementById("wizard-add-to-whitelist-cb") as HTMLInputElement)?.checked ?? true;
    state.wikiWizardAddToWhitelist = addWhitelist;
    state.wikiWizardStep = 3;
    renderApp();
  });

  document.getElementById("wizard-back-step3-btn")?.addEventListener("click", () => {
    state.wikiWizardStep = 2;
    renderApp();
  });

  document.getElementById("wizard-next-step3-btn")?.addEventListener("click", () => {
    const enableSvc = (document.getElementById("wizard-enable-service-cb") as HTMLInputElement)?.checked ?? true;
    const startNow = (document.getElementById("wizard-start-now-cb") as HTMLInputElement)?.checked ?? true;
    state.wikiWizardEnableService = enableSvc;
    state.wikiWizardStartNow = startNow;
    state.wikiWizardStep = 4;
    renderApp();
  });

  document.getElementById("wizard-back-step4-btn")?.addEventListener("click", () => {
    state.wikiWizardStep = 3;
    renderApp();
  });

  document.getElementById("wizard-finish-btn")?.addEventListener("click", () => {
    completeWikiWizard();
  });

  // AI Documentation Generator Modal
  const handleOpenAiModal = () => {
    state.wikiAiModalOpen = true;
    state.wikiAiStatusMessage = null;
    state.wikiAiOutput = null;
    if (!state.wikiAiSelectedProject && state.config?.active_project) {
      state.wikiAiSelectedProject = state.config.active_project.split("/").pop() || "";
    }
    renderApp();
  };
  document.querySelectorAll<HTMLElement>("#open-wiki-ai-modal-btn").forEach((btn) => {
    btn.addEventListener("click", handleOpenAiModal);
  });
  document.getElementById("settings-open-ai-modal-btn")?.addEventListener("click", handleOpenAiModal);

  document.getElementById("close-wiki-ai-modal-btn")?.addEventListener("click", () => {
    state.wikiAiModalOpen = false;
    renderApp();
  });

  document.getElementById("close-wiki-ai-modal-cancel-btn")?.addEventListener("click", () => {
    state.wikiAiModalOpen = false;
    renderApp();
  });

  document.getElementById("run-wiki-ai-build-btn")?.addEventListener("click", async () => {
    const projSel = (document.getElementById("wiki-ai-project-select") as HTMLSelectElement)?.value;
    const modelSel = (document.getElementById("wiki-ai-model-select") as HTMLSelectElement)?.value;
    const overwrite = (document.getElementById("wiki-ai-overwrite-checkbox") as HTMLInputElement)?.checked ?? true;

    if (!projSel) {
      state.wikiAiStatusMessage = "Please select a target project.";
      renderApp();
      return;
    }

    state.buildingWikiAi = true;
    state.wikiAiSelectedProject = projSel;
    state.wikiAiSelectedModel = modelSel || "qwen2.5-coder:7b";
    state.wikiAiOverwrite = overwrite;
    state.wikiAiStatusMessage = `Analyzing ${projSel} and synthesizing documentation with local model ${state.wikiAiSelectedModel}...`;
    renderApp();

    try {
      const res = await invoke<string>("ai_build_project_wiki", {
        projectName: projSel,
        model: state.wikiAiSelectedModel,
        overwrite,
      });
      state.wikiAiOutput = res;
      state.wikiAiStatusMessage = `Documentation generated and catalog updated for ${projSel}!`;
      await refreshAllState();
      const iframe = document.getElementById("benchbear-iframe") as HTMLIFrameElement | null;
      if (iframe && state.health?.wiki_url) {
        const cleanSlug = projSel.replace(/ /g, "_");
        iframe.src = `${state.health.wiki_url}/${cleanSlug}/`;
      }
    } catch (err) {
      state.wikiAiStatusMessage = `Error building documentation: ${String(err)}`;
    } finally {
      state.buildingWikiAi = false;
      renderApp();
    }
  });

  // Workbench Quick Wiki link
  document.querySelectorAll<HTMLElement>(".quick-wiki-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tab = "wiki";
      renderApp();
      if (state.config?.active_project && state.health?.wiki_url) {
        const clean = state.config.active_project.split("/").pop()?.replace(/ /g, "_");
        const iframe = document.getElementById("benchbear-iframe") as HTMLIFrameElement | null;
        if (iframe && clean) {
          iframe.src = `${state.health.wiki_url}/${clean}/`;
        }
      }
    });
  });

  // Settings: Projects whitelist toggle collapse/expand
  document.getElementById("settings-projects-toggle")?.addEventListener("click", () => {
    state.settingsProjectsCollapsed = !state.settingsProjectsCollapsed;
    saveCollapsedState({ settingsProjectsCollapsed: state.settingsProjectsCollapsed });
    renderApp();
  });

  // Settings: Local Decision Journal toggle collapse/expand
  document.getElementById("journal-toggle-btn")?.addEventListener("click", () => {
    state.journalCollapsed = !state.journalCollapsed;
    saveCollapsedState({ journalCollapsed: state.journalCollapsed });
    renderApp();
  });

  // Settings: Rescan Directory
  document.getElementById("settings-rescan-projects-btn")?.addEventListener("click", () => {
    handleRescanProjects(true);
  });
  document.getElementById("settings-new-project-btn")?.addEventListener("click", () => {
    void openCreateProjectModal("project");
  });

  // Settings: Add whitelist entry
  document.getElementById("add-whitelist-btn")?.addEventListener("click", async () => {
    if (!state.config) return;
    const pathEl = document.getElementById("new-whitelist-path") as HTMLInputElement | null;
    const levelEl = document.getElementById("new-whitelist-level") as HTMLSelectElement | null;
    const rawPath = pathEl?.value.trim() ?? "";
    const level = (levelEl?.value as GrantLevel) ?? "READ";

    if (!rawPath) {
      state.uiBannerError = "Please enter a directory path to whitelist.";
      renderApp();
      return;
    }

    if (!state.config.whitelist.some((w) => w.path === rawPath)) {
      state.config.whitelist.push({ path: rawPath, level });
    }
    if (!state.config.active_project) {
      state.config.active_project = rawPath;
    }
    try {
      state.config = await invoke<AppConfig>("update_config", { newConfig: state.config });
      state.uiBannerInfo = `Added '${rawPath}' [${level}] to Project Whitelist.`;
      await refreshAllState();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });

  // Settings: Change whitelist entry level
  document.querySelectorAll<HTMLSelectElement>(".whitelist-level-select").forEach((sel) => {
    sel.addEventListener("change", async () => {
      if (!state.config) return;
      const idx = Number(sel.getAttribute("data-idx"));
      if (!Number.isNaN(idx) && state.config.whitelist[idx]) {
        state.config.whitelist[idx].level = sel.value as GrantLevel;
        state.config = await invoke<AppConfig>("update_config", { newConfig: state.config });
        state.uiBannerInfo = `Updated grant level for '${state.config.whitelist[idx].path}' to ${sel.value}.`;
        await refreshAllState();
      }
    });
  });

  // Settings: Set active project
  document.querySelectorAll<HTMLElement>(".set-active-proj-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!state.config) return;
      const p = btn.getAttribute("data-path");
      if (p) {
        state.config.active_project = p;
        state.config = await invoke<AppConfig>("update_config", { newConfig: state.config });
        await refreshAllState();
      }
    });
  });

  // Settings: Remove whitelist entry
  document.querySelectorAll<HTMLElement>(".remove-whitelist-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!state.config) return;
      const idx = Number(btn.getAttribute("data-idx"));
      if (!Number.isNaN(idx) && state.config.whitelist[idx]) {
        const removed = state.config.whitelist.splice(idx, 1)[0];
        if (state.config.active_project === removed.path) {
          state.config.active_project = state.config.whitelist[0]?.path ?? null;
        }
        state.config = await invoke<AppConfig>("update_config", { newConfig: state.config });
        await refreshAllState();
      }
    });
  });

  // Settings: Cloud model two-level picker update
  const cloudProvEl = document.getElementById("cfg-cloud-provider") as HTMLSelectElement | null;
  const cloudTierEl = document.getElementById("cfg-cloud-tier") as HTMLSelectElement | null;
  const cloudModelInput = document.getElementById("cfg-cloud-model") as HTMLInputElement | null;

  const updateResolvedCloudModel = () => {
    if (!cloudProvEl || !cloudTierEl || !cloudModelInput) return;
    const provider = cloudProvEl.value;
    const tier = cloudTierEl.value;

    if (provider === "primary") {
      if (tier === "low") cloudModelInput.value = "lumo-lite";
      else if (tier === "high") cloudModelInput.value = "lumo-max";
      else cloudModelInput.value = "lumo";
    } else {
      const found = state.config?.alt_provider?.find((p) => p.name === provider);
      if (found) {
        const isGemini = /gemini/i.test(found.name) || /generativelanguage/i.test(found.base_url);
        if (isGemini) {
          cloudModelInput.value = tier === "high" ? (found.model.includes("pro") ? found.model : "gemini-2.5-pro") : "gemini-3.0-flash";
        } else {
          cloudModelInput.value = found.model;
        }
      }
    }
  };

  cloudProvEl?.addEventListener("change", updateResolvedCloudModel);
  cloudTierEl?.addEventListener("change", updateResolvedCloudModel);

  // Settings: Failover cascade toggles
  document.getElementById("cfg-cascade-enabled")?.addEventListener("change", (e) => {
    if (!state.config) return;
    const enabled = (e.target as HTMLInputElement).checked;
    if (!state.config.cascade) {
      state.config.cascade = { enabled: false, consent: false, order: [] };
    }
    if (enabled && !state.config.cascade.consent) {
      const consentBox = document.getElementById("cfg-cascade-consent") as HTMLInputElement | null;
      if (consentBox) consentBox.focus();
      state.uiBannerError = "Enabling failover cascade requires explicit consent (see Charter, Tenet 1).";
      (e.target as HTMLInputElement).checked = false;
      renderApp();
      return;
    }
    state.config.cascade.enabled = enabled;
  });

  document.getElementById("cfg-cascade-consent")?.addEventListener("change", (e) => {
    if (!state.config) return;
    const consent = (e.target as HTMLInputElement).checked;
    if (!state.config.cascade) {
      state.config.cascade = { enabled: false, consent: false, order: [] };
    }
    state.config.cascade.consent = consent;
    if (!consent && state.config.cascade.enabled) {
      state.config.cascade.enabled = false;
      const enableBox = document.getElementById("cfg-cascade-enabled") as HTMLInputElement | null;
      if (enableBox) enableBox.checked = false;
    }
  });

  // Cascade Move Up / Move Down
  bindCascadeButtons();

  // Settings: Save general settings
  document.getElementById("save-settings-btn")?.addEventListener("click", async () => {
    if (!state.config) return;
    const cloudModel = (document.getElementById("cfg-cloud-model") as HTMLInputElement)?.value.trim();
    const cloudTier = (document.getElementById("cfg-cloud-tier") as HTMLSelectElement)?.value;
    const lumoUrl = (document.getElementById("cfg-lumo-url") as HTMLInputElement)?.value.trim();
    const ollamaUrl = (document.getElementById("cfg-ollama-url") as HTMLInputElement)?.value.trim();
    const fastModel = (document.getElementById("cfg-fast-model") as HTMLInputElement)?.value.trim();
    const coderModel = (document.getElementById("cfg-coder-model") as HTMLInputElement)?.value.trim();
    const heavyModel = (document.getElementById("cfg-heavy-model") as HTMLInputElement)?.value.trim();
    const timeoutVal = Number((document.getElementById("cfg-timeout") as HTMLInputElement)?.value);
    const wikiDir = (document.getElementById("cfg-wiki-dir") as HTMLInputElement)?.value.trim();
    const dryRun = (document.getElementById("cfg-dry-run") as HTMLInputElement)?.checked ?? false;
    const autoRepairEnabled =
      (document.getElementById("cfg-auto-repair-enabled") as HTMLInputElement)?.checked ?? false;
    const discoveryPassEnabled =
      (document.getElementById("cfg-discovery-pass-enabled") as HTMLInputElement)?.checked ?? true;
    const pauseOnRequest =
      (document.getElementById("cfg-pause-on-request") as HTMLInputElement)?.checked ?? true;
    const pauseAfterPlan =
      (document.getElementById("cfg-pause-after-plan") as HTMLInputElement)?.checked ?? true;
    const maxAutoRepairVal = Number(
      (document.getElementById("cfg-max-auto-repair-rounds") as HTMLInputElement)?.value
    );
    const memoryAutoSanitize =
      (document.getElementById("cfg-memory-auto-sanitize") as HTMLInputElement)?.checked ?? true;
    const runLogLevel = (document.getElementById("cfg-run-log-level") as HTMLSelectElement)?.value;
    const runLogMaxMb = Number((document.getElementById("cfg-run-log-max-mb") as HTMLInputElement)?.value);
    const runLogKeepRuns = Number((document.getElementById("cfg-run-log-keep-runs") as HTMLInputElement)?.value);
    const cascadeEnabled = (document.getElementById("cfg-cascade-enabled") as HTMLInputElement)?.checked ?? false;
    const cascadeConsent = (document.getElementById("cfg-cascade-consent") as HTMLInputElement)?.checked ?? false;
    const checkForUpdates = (document.getElementById("cfg-check-for-updates") as HTMLInputElement)?.checked ?? false;
    const stopLumoOnExit = (document.getElementById("cfg-stop-lumo-on-exit") as HTMLInputElement)?.checked ?? true;

    state.config.cloud_model = cloudModel || "lumo";
    state.config.tier = cloudTier || "medium";
    state.config.lumo_url = lumoUrl || "http://127.0.0.1:3003/v1";
    state.config.ollama_url = ollamaUrl || "http://127.0.0.1:11434";
    state.config.fast_model = fastModel || "llama3.2:3b";
    state.config.coder_model = coderModel || "qwen2.5-coder:7b";
    state.config.heavy_model = heavyModel || "qwen2.5-coder:14b";
    state.config.command_timeout_secs = timeoutVal > 0 ? timeoutVal : 60;
    state.config.wiki_dir = wikiDir || "./BenchBear";
    state.config.dry_run = dryRun;
    state.config.auto_repair_enabled = autoRepairEnabled;
    state.config.discovery_pass_enabled = discoveryPassEnabled;
    state.config.pause_on_request = pauseOnRequest;
    state.config.pause_after_plan = pauseAfterPlan;
    state.config.max_auto_repair_rounds =
      Number.isFinite(maxAutoRepairVal) ? Math.max(0, Math.min(5, Math.floor(maxAutoRepairVal))) : 2;
    state.config.memory_auto_sanitize = memoryAutoSanitize;
    state.config.run_log_level = runLogLevel || "info";
    state.config.run_log_max_mb = runLogMaxMb > 0 ? runLogMaxMb : 50;
    state.config.run_log_keep_runs = runLogKeepRuns > 0 ? runLogKeepRuns : 20;

    const customCssVal = (document.getElementById("cfg-custom-css") as HTMLTextAreaElement)?.value;
    state.config.custom_css = customCssVal && customCssVal.trim().length > 0 ? customCssVal : undefined;
    applyCustomCss(state.config.custom_css);

    if (!state.config.cascade) {
      state.config.cascade = {
        enabled: false,
        consent: false,
        order: [],
      };
    }
    state.config.cascade.order = getCanonicalCascadeOrder(state.config);
    state.config.cascade.enabled = cascadeEnabled && cascadeConsent;
    state.config.cascade.consent = cascadeConsent;
    state.config.check_for_updates = checkForUpdates;
    state.config.stop_lumo_on_exit = stopLumoOnExit;

    try {
      state.config = await invoke<AppConfig>("update_config", { newConfig: state.config });
      state.uiBannerInfo = "Settings saved to ~/.config/kodiak/config.toml.";
      await refreshAllState();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });

  // Settings: Restore excluded project
  document.querySelectorAll<HTMLElement>(".restore-excluded-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const p = btn.getAttribute("data-restore-path");
      if (!p || !state.config) return;
      const list = (state.config.exclusion_list ?? []).filter((item) => item !== p);
      state.config.exclusion_list = list;
      try {
        state.config = await invoke<AppConfig>("set_exclusion_list", { list });
        state.uiBannerInfo = `Restored "${p.split("/").filter(Boolean).pop() ?? p}" to sidebar project listing.`;
        await refreshAllState();
      } catch (err) {
        state.uiBannerError = `Failed to restore project: ${String(err)}`;
        renderApp();
      }
    });
  });

  // Settings: Apply hardware-recommended models
  document.getElementById("btn-apply-hardware-models")?.addEventListener("click", async () => {
    if (!state.hardwareProfile) return;
    const rec = state.hardwareProfile.recommended_models;
    const fastInput = document.getElementById("cfg-fast-model") as HTMLInputElement | null;
    const coderInput = document.getElementById("cfg-coder-model") as HTMLInputElement | null;
    const heavyInput = document.getElementById("cfg-heavy-model") as HTMLInputElement | null;
    if (fastInput) fastInput.value = rec.fast_model;
    if (coderInput) coderInput.value = rec.coder_model;
    if (heavyInput) heavyInput.value = rec.heavy_model;
    try {
      state.config = await invoke<AppConfig>("apply_hardware_recommended_models");
      state.uiBannerInfo = `Adopted hardware-recommended models (${rec.fast_model}, ${rec.coder_model}, ${rec.heavy_model}) for ${state.hardwareProfile.tier_label}.`;
      await refreshAllState();
    } catch (err) {
      state.uiBannerError = `Failed to apply recommended models: ${err}`;
      renderApp();
    }
  });

  // Settings: Preset dropdown & Tier change in Add/Edit Provider form
  const presetEl = document.getElementById("new-alt-preset") as HTMLSelectElement | null;
  const newAltNameEl = document.getElementById("new-alt-name") as HTMLInputElement | null;
  const newAltUrlEl = document.getElementById("new-alt-url") as HTMLInputElement | null;
  const newAltKeyEl = document.getElementById("new-alt-key") as HTMLInputElement | null;
  const newAltTierEl = document.getElementById("new-alt-tier") as HTMLSelectElement | null;
  const newAltModelEl = document.getElementById("new-alt-model") as HTMLInputElement | null;
  const newAltModelSelect = document.getElementById("new-alt-model-select") as HTMLSelectElement | null;
  const newAltMaxCharsEl = document.getElementById("new-alt-max-chars") as HTMLInputElement | null;

  const syncFormDraft = () => {
    const chosenModel = (newAltModelSelect?.value && newAltModelSelect.value !== "__custom__")
      ? newAltModelSelect.value
      : (newAltModelEl?.value.trim() || "");
    state.altProviderFormDraft = {
      preset: presetEl?.value || "",
      name: newAltNameEl?.value.trim() || "",
      base_url: newAltUrlEl?.value.trim() || "",
      api_key: newAltKeyEl?.value.trim() || "",
      tier: newAltTierEl?.value || "medium",
      model: chosenModel,
      max_context_chars: newAltMaxCharsEl?.value ? Number(newAltMaxCharsEl.value) : undefined,
    };
  };

  newAltNameEl?.addEventListener("input", syncFormDraft);
  newAltUrlEl?.addEventListener("input", syncFormDraft);
  newAltKeyEl?.addEventListener("input", syncFormDraft);
  newAltTierEl?.addEventListener("change", syncFormDraft);
  newAltMaxCharsEl?.addEventListener("input", syncFormDraft);

  const populateModelOptionsForPreset = (preset: string, selectedModel?: string) => {
    if (!newAltModelSelect) return;
    const live = state.fetchedModelsForPreset[preset];
    const opts = live ? live.map((m) => ({ id: m, label: m })) : (PRESET_MODELS[preset] || []);
    let html = "";
    if (opts.length > 0) {
      html = opts.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label)}</option>`).join("");
      html += `<option value="__custom__">Custom Model ID...</option>`;
    } else {
      html = `<option value="__custom__">Custom / Enter ID below...</option>`;
    }
    newAltModelSelect.innerHTML = html;
    if (selectedModel && (opts.some((m) => m.id === selectedModel) || selectedModel === "__custom__")) {
      newAltModelSelect.value = selectedModel;
    } else if (opts.length > 0) {
      newAltModelSelect.value = opts[0].id;
    } else {
      newAltModelSelect.value = "__custom__";
    }
  };

  const fetchLiveModelsForCurrentForm = async () => {
    syncFormDraft();
    const urlEl = document.getElementById("new-alt-url") as HTMLInputElement | null;
    const keyEl = document.getElementById("new-alt-key") as HTMLInputElement | null;
    const nameEl = document.getElementById("new-alt-name") as HTMLInputElement | null;
    const presetEl = document.getElementById("new-alt-preset") as HTMLSelectElement | null;
    const modelSelect = document.getElementById("new-alt-model-select") as HTMLSelectElement | null;
    const modelInput = document.getElementById("new-alt-model") as HTMLInputElement | null;
    const tierEl = document.getElementById("new-alt-tier") as HTMLSelectElement | null;
    const fetchBtn = document.getElementById("fetch-live-models-btn") as HTMLButtonElement | null;
    const statusEl = document.getElementById("fetch-models-status-msg");

    const baseUrl = urlEl?.value.trim() ?? "";
    const apiKey = keyEl?.value.trim() ?? "";
    const providerName = nameEl?.value.trim() || presetEl?.value || "";

    if (!baseUrl) {
      const msg = `<span class="badge badge--bad">Enter Base URL first</span>`;
      state.fetchModelsStatus = msg;
      if (statusEl) statusEl.innerHTML = msg;
      return;
    }

    state.fetchingLiveModels = true;
    if (fetchBtn) {
      fetchBtn.disabled = true;
      fetchBtn.textContent = "Fetching...";
    }
    const pendingMsg = `<span class="badge badge--neutral">Querying provider for live models...</span>`;
    state.fetchModelsStatus = pendingMsg;
    if (statusEl) statusEl.innerHTML = pendingMsg;

    try {
      const models = await invoke<string[]>("list_provider_models", {
        baseUrl,
        apiKey,
        providerName: providerName || null,
      });

      state.fetchingLiveModels = false;
      if (!models || models.length === 0) {
        const warnMsg = `<span class="badge badge--warn">No text generation models returned</span>`;
        state.fetchModelsStatus = warnMsg;
        if (statusEl) statusEl.innerHTML = warnMsg;
        return;
      }

      const cacheKey = presetEl?.value || baseUrl;
      state.fetchedModelsForPreset[cacheKey] = models;
      const okMsg = `<span class="badge badge--ok">Fetched ${models.length} live models from provider</span>`;
      state.fetchModelsStatus = okMsg;
      if (statusEl) statusEl.innerHTML = okMsg;

      let html = models.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join("");
      html += `<option value="__custom__">Custom Model ID...</option>`;
      if (modelSelect) {
        modelSelect.innerHTML = html;
        const current = modelInput?.value.trim() || "";
        if (models.includes(current)) {
          modelSelect.value = current;
        } else {
          const tier = tierEl?.value || "medium";
          let best = models[0];
          if (tier === "high") {
            best = models.find((m) => m.includes("pro") || m.includes("70b") || m.includes("max")) || models[0];
          } else {
            best = models.find((m) => m.includes("flash") || m.includes("8b") || m.includes("lite") || m.includes("7b")) || models[0];
          }
          modelSelect.value = best;
          if (modelInput) modelInput.value = best;
        }
      }
      syncFormDraft();
    } catch (err) {
      state.fetchingLiveModels = false;
      const errMsg = `<span class="badge badge--bad">Fetch failed: ${escapeHtml(String(err))}</span>`;
      state.fetchModelsStatus = errMsg;
      if (statusEl) statusEl.innerHTML = errMsg;
    } finally {
      if (fetchBtn) {
        fetchBtn.disabled = false;
        fetchBtn.textContent = "↻ Fetch Live Models";
      }
    }
  };

  document.getElementById("fetch-live-models-btn")?.addEventListener("click", fetchLiveModelsForCurrentForm);

  newAltModelSelect?.addEventListener("change", () => {
    if (!newAltModelEl) return;
    const val = newAltModelSelect.value;
    if (val !== "__custom__") {
      newAltModelEl.value = val;
    } else {
      newAltModelEl.focus();
    }
    syncFormDraft();
  });

  newAltModelEl?.addEventListener("input", () => {
    if (!newAltModelSelect) return;
    const val = newAltModelEl.value.trim();
    let found = false;
    for (let i = 0; i < newAltModelSelect.options.length; i++) {
      if (newAltModelSelect.options[i].value === val) {
        newAltModelSelect.selectedIndex = i;
        found = true;
        break;
      }
    }
    if (!found) {
      newAltModelSelect.value = "__custom__";
    }
    syncFormDraft();
  });

  presetEl?.addEventListener("change", () => {
    const val = presetEl.value;
    populateModelOptionsForPreset(val);
    if (val === "lumo") {
      if (newAltNameEl) newAltNameEl.value = "Lumo-Alt";
      if (newAltUrlEl) newAltUrlEl.value = "http://127.0.0.1:3003/v1";
      if (newAltKeyEl) newAltKeyEl.value = "lumo";
      if (newAltTierEl) newAltTierEl.value = "medium";
      if (newAltModelSelect) newAltModelSelect.value = "lumo";
      if (newAltModelEl) newAltModelEl.value = "lumo";
    } else if (val === "gemini") {
      if (newAltNameEl) newAltNameEl.value = "Gemini";
      if (newAltUrlEl) newAltUrlEl.value = "https://generativelanguage.googleapis.com/v1beta/openai/";
      if (newAltKeyEl && !newAltKeyEl.value) newAltKeyEl.placeholder = "Google AI Studio API key";
      if (newAltTierEl) newAltTierEl.value = "low";
      if (newAltModelSelect) newAltModelSelect.value = "gemini-3.0-flash";
      if (newAltModelEl) newAltModelEl.value = "gemini-3.0-flash";
    } else if (val === "groq") {
      if (newAltNameEl) newAltNameEl.value = "Groq";
      if (newAltUrlEl) newAltUrlEl.value = "https://api.groq.com/openai/v1";
      if (newAltKeyEl && !newAltKeyEl.value) newAltKeyEl.placeholder = "Groq API key";
      if (newAltTierEl) newAltTierEl.value = "high";
      if (newAltModelSelect) newAltModelSelect.value = "llama-3.3-70b-versatile";
      if (newAltModelEl) newAltModelEl.value = "llama-3.3-70b-versatile";
    } else if (val === "openrouter") {
      if (newAltNameEl) newAltNameEl.value = "OpenRouter";
      if (newAltUrlEl) newAltUrlEl.value = "https://openrouter.ai/api/v1";
      if (newAltKeyEl && !newAltKeyEl.value) newAltKeyEl.placeholder = "OpenRouter API key";
      if (newAltTierEl) newAltTierEl.value = "high";
      if (newAltModelSelect) newAltModelSelect.value = "anthropic/claude-3.5-sonnet";
      if (newAltModelEl) newAltModelEl.value = "anthropic/claude-3.5-sonnet";
    } else if (val === "ollama") {
      if (newAltNameEl) newAltNameEl.value = "Self-Hosted-Ollama";
      if (newAltUrlEl) newAltUrlEl.value = "http://127.0.0.1:11434/v1";
      if (newAltKeyEl) newAltKeyEl.value = "ollama";
      if (newAltTierEl) newAltTierEl.value = "medium";
      if (newAltModelSelect) newAltModelSelect.value = "qwen2.5-coder:7b";
      if (newAltModelEl) newAltModelEl.value = "qwen2.5-coder:7b";
    }
    syncFormDraft();
  });

  newAltTierEl?.addEventListener("change", () => {
    const preset = presetEl?.value;
    const tier = newAltTierEl.value;
    if (preset === "gemini") {
      const model = tier === "high" ? "gemini-2.5-pro" : "gemini-3.0-flash";
      if (newAltModelSelect) newAltModelSelect.value = model;
      if (newAltModelEl) newAltModelEl.value = model;
    } else if (preset === "lumo") {
      const model = tier === "low" ? "lumo-lite" : tier === "high" ? "lumo-max" : "lumo";
      if (newAltModelSelect) newAltModelSelect.value = model;
      if (newAltModelEl) newAltModelEl.value = model;
    }
    syncFormDraft();
  });

  // Settings: Edit alternate provider
  document.querySelectorAll<HTMLElement>(".edit-alt-provider-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.getAttribute("data-idx"));
      if (!Number.isNaN(idx)) {
        state.editingAltProviderIdx = idx;
        renderApp();
        requestAnimationFrame(() => {
          const editPanel = document.getElementById("edit-alt-provider-panel");
          if (editPanel) {
            editPanel.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        });
      }
    });
  });

  // Settings: Cancel edit alternate provider
  const cancelEditAltProvider = () => {
    state.editingAltProviderIdx = null;
    state.altProviderFormDraft = null;
    state.fetchModelsStatus = null;
    renderApp();
  };
  document.getElementById("cancel-edit-alt-provider-btn")?.addEventListener("click", cancelEditAltProvider);
  document.getElementById("cancel-edit-alt-provider-bottom-btn")?.addEventListener("click", cancelEditAltProvider);

  // Settings: Save edited alternate provider
  document.getElementById("save-alt-provider-btn")?.addEventListener("click", async () => {
    if (!state.config || !state.config.alt_provider) return;
    const editingIdx = state.editingAltProviderIdx;
    if (editingIdx === null || !state.config.alt_provider[editingIdx]) return;

    const nameEl = document.getElementById("new-alt-name") as HTMLInputElement | null;
    const urlEl = document.getElementById("new-alt-url") as HTMLInputElement | null;
    const keyEl = document.getElementById("new-alt-key") as HTMLInputElement | null;
    const tierEl = document.getElementById("new-alt-tier") as HTMLSelectElement | null;
    const modelEl = document.getElementById("new-alt-model") as HTMLInputElement | null;
    const modelSelectEl = document.getElementById("new-alt-model-select") as HTMLSelectElement | null;
    const maxCharsEl = document.getElementById("new-alt-max-chars") as HTMLInputElement | null;

    const name = nameEl?.value.trim() || state.altProviderFormDraft?.name || "";
    const base_url = urlEl?.value.trim() || state.altProviderFormDraft?.base_url || "";
    const api_key = keyEl?.value.trim() || state.altProviderFormDraft?.api_key || "";
    const tier = tierEl?.value || state.altProviderFormDraft?.tier || "medium";
    let model = modelEl?.value.trim() || "";
    if (!model && modelSelectEl?.value && modelSelectEl.value !== "__custom__") {
      model = modelSelectEl.value;
    }
    if (!model && state.altProviderFormDraft?.model) {
      model = state.altProviderFormDraft.model;
    }
    const max_chars_raw = (maxCharsEl?.value || "").trim();
    const max_context_chars = max_chars_raw ? Number(max_chars_raw) : state.altProviderFormDraft?.max_context_chars;

    if (!name || !base_url || !api_key || !model) {
      const missing: string[] = [];
      if (!name) missing.push("Name");
      if (!base_url) missing.push("Base URL");
      if (!api_key) missing.push("API Key");
      if (!model) missing.push("Model");
      state.uiBannerError = `Required fields missing: ${missing.join(", ")}.`;
      renderApp();
      return;
    }

    const oldName = state.config.alt_provider[editingIdx].name;
    state.config.alt_provider[editingIdx] = {
      name,
      base_url,
      api_key,
      tier,
      model,
      max_context_chars,
    };

    if (state.config.cascade?.order && oldName !== name) {
      state.config.cascade.order = state.config.cascade.order.map((n) => (n === oldName ? name : n));
    }

    state.editingAltProviderIdx = null;
    state.altProviderFormDraft = null;
    state.fetchModelsStatus = null;

    try {
      state.config = await invoke<AppConfig>("update_config", { newConfig: state.config });
      state.uiBannerInfo = `Updated alternate provider '${name}'.`;
      await refreshAllState();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });

  // Settings: Add alternate provider
  document.getElementById("add-alt-provider-btn")?.addEventListener("click", async () => {
    if (!state.config) return;
    const nameEl = document.getElementById("new-alt-name") as HTMLInputElement | null;
    const urlEl = document.getElementById("new-alt-url") as HTMLInputElement | null;
    const keyEl = document.getElementById("new-alt-key") as HTMLInputElement | null;
    const tierEl = document.getElementById("new-alt-tier") as HTMLSelectElement | null;
    const modelEl = document.getElementById("new-alt-model") as HTMLInputElement | null;
    const modelSelectEl = document.getElementById("new-alt-model-select") as HTMLSelectElement | null;
    const maxCharsEl = document.getElementById("new-alt-max-chars") as HTMLInputElement | null;

    const name = nameEl?.value.trim() || state.altProviderFormDraft?.name || "";
    const base_url = urlEl?.value.trim() || state.altProviderFormDraft?.base_url || "";
    const api_key = keyEl?.value.trim() || state.altProviderFormDraft?.api_key || "";
    const tier = tierEl?.value || state.altProviderFormDraft?.tier || "medium";
    let model = modelEl?.value.trim() || "";
    if (!model && modelSelectEl?.value && modelSelectEl.value !== "__custom__") {
      model = modelSelectEl.value;
    }
    if (!model && state.altProviderFormDraft?.model) {
      model = state.altProviderFormDraft.model;
    }
    const max_chars_raw = (maxCharsEl?.value || "").trim();
    const max_context_chars = max_chars_raw ? Number(max_chars_raw) : state.altProviderFormDraft?.max_context_chars;

    if (!name || !base_url || !api_key || !model) {
      const missing: string[] = [];
      if (!name) missing.push("Name");
      if (!base_url) missing.push("Base URL");
      if (!api_key) missing.push("API Key");
      if (!model) missing.push("Model");
      state.uiBannerError = `Required fields missing: ${missing.join(", ")}.`;
      renderApp();
      return;
    }

    if (!state.config.alt_provider) {
      state.config.alt_provider = [];
    }
    state.config.alt_provider.push({
      name,
      base_url,
      api_key,
      tier,
      model,
      max_context_chars,
    });

    if (state.config.cascade?.order && !state.config.cascade.order.includes(name)) {
      state.config.cascade.order.push(name);
    }

    state.altProviderFormDraft = null;
    state.fetchModelsStatus = null;

    try {
      state.config = await invoke<AppConfig>("update_config", { newConfig: state.config });
      state.uiBannerInfo = `Added alternate provider '${name}'.`;
      await refreshAllState();
    } catch (err) {
      state.uiBannerError = String(err);
      renderApp();
    }
  });

  // Settings: Remove alternate provider
  document.querySelectorAll<HTMLElement>(".remove-alt-provider-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!state.config || !state.config.alt_provider) return;
      const idx = Number(btn.getAttribute("data-idx"));
      if (!Number.isNaN(idx) && state.config.alt_provider[idx]) {
        const removed = state.config.alt_provider.splice(idx, 1)[0];
        if (state.config.cascade?.order) {
          state.config.cascade.order = state.config.cascade.order.filter((n) => n !== removed.name);
        }
        try {
          state.config = await invoke<AppConfig>("update_config", { newConfig: state.config });
          state.uiBannerInfo = `Removed alternate provider '${removed.name}'.`;
          await refreshAllState();
        } catch (err) {
          state.uiBannerError = String(err);
          renderApp();
        }
      }
    });
  });

  // Settings: Test alternate provider connection
  document.querySelectorAll<HTMLButtonElement>(".test-alt-provider-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!state.config || !state.config.alt_provider) return;
      const idx = Number(btn.getAttribute("data-idx"));
      if (Number.isNaN(idx) || !state.config.alt_provider[idx]) return;
      const provider = state.config.alt_provider[idx];
      const resultEl = document.getElementById(`test-provider-result-${idx}`);
      if (resultEl) {
        resultEl.innerHTML = `<span class="badge badge--neutral">Testing connection...</span>`;
      }
      btn.disabled = true;
      try {
        const res = await invoke<{
          success: boolean;
          status_code: number;
          latency_ms: number;
          error_message?: string;
        }>("test_alt_provider_connection", { provider });
        if (resultEl) {
          if (res.success) {
            resultEl.innerHTML = `<span class="badge badge--ok">HTTP ${res.status_code} (${res.latency_ms}ms): OK</span>`;
          } else {
            const err = res.error_message ? `: ${escapeHtml(res.error_message)}` : "";
            resultEl.innerHTML = `<span class="badge badge--bad">HTTP ${res.status_code} (${res.latency_ms}ms)${err}</span>`;
          }
        }
      } catch (err) {
        if (resultEl) {
          resultEl.innerHTML = `<span class="badge badge--bad">Error: ${escapeHtml(String(err))}</span>`;
        }
      } finally {
        btn.disabled = false;
      }
    });
  });

  // Diagnostic Run Log viewer handlers
  const handleOpenRunLog = openRunLogForTask;

  document.querySelectorAll<HTMLElement>(".btn-view-run-log").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const taskId = btn.getAttribute("data-task-id");
      if (taskId) await handleOpenRunLog(taskId);
    });
  });

  document.getElementById("view-current-run-log-btn")?.addEventListener("click", async () => {
    const taskId = state.currentTask?.task_id;
    if (taskId) await handleOpenRunLog(taskId);
  });

  document.getElementById("close-run-log-modal-btn")?.addEventListener("click", () => {
    state.activeRunLog = null;
    renderApp();
  });

  document.getElementById("run-log-modal-overlay")?.addEventListener("click", (e) => {
    if ((e.target as HTMLElement)?.id === "run-log-modal-overlay") {
      state.activeRunLog = null;
      renderApp();
    }
  });

  document.getElementById("copy-run-log-btn")?.addEventListener("click", async () => {
    if (state.activeRunLog?.content) {
      await copyToClipboard(state.activeRunLog.content, "Run Log");
    }
  });

  // Charter link chips: switch to About tab and scroll to tenet
  document.querySelectorAll<HTMLElement>(".charter-link-chip").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const tenetTarget = btn.getAttribute("data-tenet-target");
      state.tab = "about";
      renderApp();
      if (tenetTarget) {
        setTimeout(() => {
          const el = document.getElementById(`charter-${tenetTarget}`);
          if (el) {
            el.scrollIntoView({ behavior: "smooth", block: "center" });
            el.classList.add("highlight-target");
            setTimeout(() => el.classList.remove("highlight-target"), 2000);
          }
        }, 50);
      }
    });
  });

  // Choice Card: Defer task
  document.querySelectorAll<HTMLElement>(".btn-choice-defer").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      if (!taskId) return;
      try {
        const updated = await invoke<TaskRecord>("defer_task", { taskId });
        state.currentTask = updated;
        state.uiBannerInfo = "Task deferred: waiting for cloud availability.";
        await refreshAllState();
      } catch (err) {
        state.uiBannerError = String(err);
        renderApp();
      }
    });
  });

  // Choice Card: Continue with local model
  document.querySelectorAll<HTMLElement>(".btn-choice-local").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      if (!taskId) return;
      state.runningPipeline = true;
      state.uiBannerError = null;
      renderApp();
      try {
        const updated = await invoke<TaskRecord>("resolve_choice_local", { taskId });
        state.currentTask = updated;
        await refreshAllState();
      } catch (err) {
        state.uiBannerError = String(err);
      } finally {
        state.runningPipeline = false;
        renderApp();
      }
    });
  });

  // Choice Card: Consent checkbox sync
  document.getElementById("choice-alt-consent-check")?.addEventListener("change", (e) => {
    state.sessionAltConsent = (e.target as HTMLInputElement).checked;
  });

  // Choice Card: Use alternate provider
  document.querySelectorAll<HTMLElement>(".btn-choice-alt").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      if (!taskId) return;
      const sel = document.getElementById("choice-alt-provider-select") as HTMLSelectElement | null;
      const providerName = sel?.value;
      if (!providerName) {
        state.uiBannerError = "No alternate provider selected.";
        renderApp();
        return;
      }
      const chk = document.getElementById("choice-alt-consent-check") as HTMLInputElement | null;
      const consent = state.sessionAltConsent || (chk?.checked ?? false);
      if (!consent) {
        state.uiBannerError = "Explicit consent is required to route task data to an alternate provider.";
        renderApp();
        return;
      }
      state.sessionAltConsent = true;
      state.runningPipeline = true;
      state.uiBannerError = null;
      renderApp();
      try {
        const updated = await invoke<TaskRecord>("resolve_choice_alt_provider", {
          taskId,
          providerName,
          consentGiven: true,
        });
        state.currentTask = updated;
        await refreshAllState();
      } catch (err) {
        state.uiBannerError = String(err);
      } finally {
        state.runningPipeline = false;
        renderApp();
      }
    });
  });

  // Resume deferred task (from sidebar or banner)
  document.querySelectorAll<HTMLElement>(".btn-resume-deferred").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const taskId = btn.getAttribute("data-task-id");
      if (!taskId) return;
      state.runningPipeline = true;
      state.uiBannerError = null;
      renderApp();
      try {
        const updated = await invoke<TaskRecord>("resume_deferred_task", { taskId });
        state.currentTask = updated;
        state.readOnlyHistorical = false;
        state.tab = "workbench";
        await refreshAllState();
      } catch (err) {
        state.uiBannerError = `Cannot resume task: ${err}`;
      } finally {
        state.runningPipeline = false;
        renderApp();
      }
    });
  });

  // Toast actions
  document.getElementById("toast-review-btn")?.addEventListener("click", () => {
    state.cloudToast = null;
    state.tab = "workbench";
    const def = state.history.find((t) => t.deferred);
    if (def) {
      state.currentTask = def;
      state.readOnlyHistorical = true;
    }
    renderApp();
  });
  document.getElementById("toast-later-btn")?.addEventListener("click", () => {
    state.cloudToast = null;
    renderApp();
  });

  // Queue Drawer events (§2.1 Slice 2)
  document.getElementById("queue-drawer-toggle-btn")?.addEventListener("click", () => {
    state.queueDrawerOpen = !state.queueDrawerOpen;
    renderApp();
  });

  document.getElementById("close-queue-drawer-btn")?.addEventListener("click", () => {
    state.queueDrawerOpen = false;
    renderApp();
  });

  document.getElementById("queue-drawer-backdrop")?.addEventListener("click", (e) => {
    if ((e.target as HTMLElement)?.id === "queue-drawer-backdrop") {
      state.queueDrawerOpen = false;
      renderApp();
    }
  });

  document.getElementById("queue-wait-approval-toggle")?.addEventListener("change", (e) => {
    state.queueWaitForApproval = (e.target as HTMLInputElement).checked;
  });

  document.getElementById("clear-completed-queue-btn")?.addEventListener("click", async () => {
    try {
      const items = await invoke<QueueItem[]>("clear_completed_queue_items");
      state.queueItems = items;
      renderApp();
    } catch (err) {
      state.uiBannerError = `Cannot clear queue: ${err}`;
      renderApp();
    }
  });

  document.querySelectorAll<HTMLElement>(".queue-cancel-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const queueId = btn.getAttribute("data-queue-id");
      if (!queueId) return;
      try {
        await invoke<QueueItem>("cancel_queue_item", { queueId });
        state.queueItems = await invoke<QueueItem[]>("get_queue_items");
        renderApp();
      } catch (err) {
        state.uiBannerError = `Cannot cancel queue item: ${err}`;
        renderApp();
      }
    });
  });

  document.querySelectorAll<HTMLElement>(".queue-remove-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const queueId = btn.getAttribute("data-queue-id");
      if (!queueId) return;
      try {
        await invoke<QueueItem>("remove_queue_item", { queueId });
        state.queueItems = await invoke<QueueItem[]>("get_queue_items");
        renderApp();
      } catch (err) {
        state.uiBannerError = `Cannot remove queue item: ${err}`;
        renderApp();
      }
    });
  });

  document.querySelectorAll<HTMLElement>(".queue-move-up-btn, .queue-move-down-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const queueId = btn.getAttribute("data-queue-id");
      const newIndexStr = btn.getAttribute("data-new-idx");
      if (!queueId || newIndexStr === null) return;
      const newIndex = parseInt(newIndexStr, 10);
      try {
        const updated = await invoke<QueueItem[]>("reorder_queue_item", { queueId, newIndex });
        state.queueItems = updated;
        renderApp();
      } catch (err) {
        state.uiBannerError = `Cannot reorder queue item: ${err}`;
        renderApp();
      }
    });
  });

  document.querySelectorAll<HTMLElement>(".queue-view-task-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const taskId = btn.getAttribute("data-task-id");
      if (!taskId) return;
      const found = state.history.find((t) => t.task_id === taskId);
      if (found) {
        state.currentTask = found;
        state.readOnlyHistorical = false;
        state.tab = "workbench";
        state.queueDrawerOpen = false;
        renderApp();
      }
    });
  });

  // Dashboard events (§2.3 Slice 2 Phase C)
  document.getElementById("refresh-dashboard-btn")?.addEventListener("click", async () => {
    try {
      state.dashboardData = await invoke<MultiProjectDashboardResponse>("get_project_dashboard");
      renderApp();
    } catch (err) {
      state.uiBannerError = `Cannot refresh dashboard: ${err}`;
      renderApp();
    }
  });

  document.getElementById("dash-go-settings-btn")?.addEventListener("click", () => {
    state.tab = "settings";
    renderApp();
  });
  document.getElementById("dash-new-project-btn")?.addEventListener("click", () => {
    void openCreateProjectModal("project");
  });
  document.getElementById("dash-empty-new-project-btn")?.addEventListener("click", () => {
    void openCreateProjectModal("project");
  });

  document.querySelectorAll<HTMLElement>(".set-active-project-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const path = btn.getAttribute("data-project-path");
      if (!path) return;
      try {
        state.config = await invoke<AppConfig>("set_active_project", { path });
        state.dashboardData = await invoke<MultiProjectDashboardResponse>("get_project_dashboard");
        renderApp();
      } catch (err) {
        state.uiBannerError = `Cannot set active project: ${err}`;
        renderApp();
      }
    });
  });

  document.querySelectorAll<HTMLElement>(".open-workbench-project-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const path = btn.getAttribute("data-project-path");
      if (path && state.config?.active_project !== path) {
        try {
          state.config = await invoke<AppConfig>("set_active_project", { path });
          state.currentTask = null;
          state.liveDraft = null;
          state.promptText = "";
          state.stages = { interpret: "idle", execute: "idle", verify: "idle", done: "idle" };
        } catch {
          // ignore
        }
      }
      state.tab = "workbench";
      state.readOnlyHistorical = false;
      renderApp();
    });
  });

  document.querySelectorAll<HTMLElement>(".open-wiki-project-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const projName = btn.getAttribute("data-project-name");
      if (projName) {
        state.wikiAiSelectedProject = projName;
      }
      state.tab = "wiki";
      renderApp();
    });
  });

  document.querySelectorAll<HTMLElement>(".open-inbox-project-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.queueDrawerOpen = true;
      state.queueDrawerTab = "inbox";
      renderApp();
    });
  });

  // Unified Inbox events (§2.2 Slice 2 Phase B)
  document.getElementById("queue-tab-btn-tasks")?.addEventListener("click", () => {
    state.queueDrawerTab = "queue";
    renderApp();
  });

  document.getElementById("queue-tab-btn-inbox")?.addEventListener("click", () => {
    state.queueDrawerTab = "inbox";
    renderApp();
  });
  document.getElementById("open-project-approvals-from-inbox")?.addEventListener("click", () => {
    state.queueDrawerOpen = false;
    void openProjectApprovals();
  });

  document.getElementById("refresh-inbox-btn")?.addEventListener("click", async () => {
    try {
      state.unifiedInbox = await invoke<UnifiedInboxResponse>("get_unified_inbox");
      renderApp();
    } catch (err) {
      state.uiBannerError = `Cannot refresh inbox: ${err}`;
      renderApp();
    }
  });

  document.querySelectorAll<HTMLElement>(".inbox-filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const filter = btn.getAttribute("data-inbox-filter") as "all" | "conflicts" | "safe" | null;
      if (filter) {
        state.inboxFilter = filter;
        renderApp();
      }
    });
  });

  document.querySelectorAll<HTMLInputElement>(".inbox-card-checkbox").forEach((chk) => {
    chk.addEventListener("change", () => {
      const cardKey = chk.getAttribute("data-card-key");
      if (!cardKey) return;
      if (chk.checked) {
        if (!state.selectedInboxCardIds.includes(cardKey)) {
          state.selectedInboxCardIds.push(cardKey);
        }
      } else {
        state.selectedInboxCardIds = state.selectedInboxCardIds.filter((k) => k !== cardKey);
      }
      renderApp();
    });
  });

  document.getElementById("inbox-select-safe-btn")?.addEventListener("click", () => {
    if (!state.unifiedInbox) return;
    const safeKeys = state.unifiedInbox.items
      .filter((i) => !i.has_conflict)
      .map((i) => `${i.task_id}:${i.card.card_id}`);
    state.selectedInboxCardIds = safeKeys;
    renderApp();
  });

  document.getElementById("inbox-select-all-btn")?.addEventListener("click", () => {
    if (!state.unifiedInbox) return;
    const allKeys = state.unifiedInbox.items
      .filter((it) => {
        if (state.inboxFilter === "conflicts") return it.has_conflict;
        if (state.inboxFilter === "safe") return !it.has_conflict;
        return true;
      })
      .map((i) => `${i.task_id}:${i.card.card_id}`);
    state.selectedInboxCardIds = allKeys;
    renderApp();
  });

  document.getElementById("inbox-deselect-all-btn")?.addEventListener("click", () => {
    state.selectedInboxCardIds = [];
    renderApp();
  });

  document.getElementById("inbox-test-hook-checkbox")?.addEventListener("change", (e) => {
    state.inboxRunTestHook = (e.target as HTMLInputElement).checked;
  });

  document.getElementById("inbox-batch-approve-btn")?.addEventListener("click", async () => {
    if (state.selectedInboxCardIds.length === 0 || state.batchApproving) return;
    const targets: BatchCardTarget[] = state.selectedInboxCardIds.map((k) => {
      const idx = k.indexOf(":");
      return {
        task_id: k.slice(0, idx),
        card_id: k.slice(idx + 1),
      };
    });

    state.batchApproving = true;
    state.uiBannerError = null;
    renderApp();

    try {
      const res = await invoke<BatchApprovalResult>("batch_approve_cards", {
        targets,
        runTestHook: state.inboxRunTestHook,
      });
      state.lastBatchApprovedTaskIds = Array.from(new Set(targets.map((t) => t.task_id)));
      state.lastBatchApprovalResult = res;
      state.selectedInboxCardIds = [];
      state.uiBannerInfo = `Batch approved ${res.approved_count} card(s) across ${res.affected_projects.length} project(s).`;
      await refreshAllState();
    } catch (err) {
      state.uiBannerError = `Batch approval error: ${err}`;
      renderApp();
    } finally {
      state.batchApproving = false;
      renderApp();
    }
  });

  // Reject asks for a short reason in the drawer. The Tauri webview may not
  // implement window.prompt, so an inline form is used instead.
  const rejectSelectedInboxCards = async (): Promise<void> => {
    if (state.selectedInboxCardIds.length === 0 || state.batchApproving) return;
    const input = document.querySelector<HTMLInputElement>(".inbox-reject-input");
    const cleanReason = (input?.value ?? "").trim().slice(0, 160);
    const targets: BatchCardTarget[] = state.selectedInboxCardIds.map((k) => {
      const idx = k.indexOf(":");
      return {
        task_id: k.slice(0, idx),
        card_id: k.slice(idx + 1),
      };
    });

    state.batchApproving = true;
    state.inboxRejectOpen = false;
    renderApp();

    try {
      const rejectedCount = await invoke<number>("batch_reject_cards", {
        targets,
        reason: cleanReason,
      });
      state.selectedInboxCardIds = [];
      state.uiBannerInfo = cleanReason
        ? `Batch rejected ${rejectedCount} card(s). Reason: ${cleanReason}.`
        : `Batch rejected ${rejectedCount} card(s). No reason given.`;
      await refreshAllState();
    } catch (err) {
      state.uiBannerError = `Batch rejection error: ${err}`;
      renderApp();
    } finally {
      state.batchApproving = false;
      renderApp();
    }
  };

  document.getElementById("inbox-batch-reject-btn")?.addEventListener("click", () => {
    if (state.selectedInboxCardIds.length === 0 || state.batchApproving) return;
    state.inboxRejectOpen = true;
    renderApp();
    requestAnimationFrame(() => {
      document.querySelector<HTMLInputElement>(".inbox-reject-input")?.focus();
    });
  });
  document.getElementById("inbox-batch-reject-confirm-btn")?.addEventListener("click", () => {
    void rejectSelectedInboxCards();
  });
  document.getElementById("inbox-batch-reject-cancel-btn")?.addEventListener("click", () => {
    state.inboxRejectOpen = false;
    renderApp();
  });
  // Presets fill the field. The user still confirms, so a misclick cannot
  // reject work.
  document.querySelectorAll<HTMLElement>(".inbox-reject-preset").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = document.querySelector<HTMLInputElement>(".inbox-reject-input");
      if (!input) return;
      input.value = btn.getAttribute("data-reason") ?? "";
      input.focus();
    });
  });
  document.querySelector<HTMLInputElement>(".inbox-reject-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void rejectSelectedInboxCards();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      state.inboxRejectOpen = false;
      renderApp();
    }
  });

  document.querySelectorAll<HTMLElement>(".inbox-jump-task-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const taskId = btn.getAttribute("data-task-id");
      if (!taskId) return;
      const found = state.history.find((t) => t.task_id === taskId);
      if (found) {
        state.currentTask = found;
        state.readOnlyHistorical = false;
        state.tab = "workbench";
        state.queueDrawerOpen = false;
        renderApp();
      }
    });
  });

  document.querySelectorAll<HTMLElement>(".inbox-fix-test-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const taskId = btn.getAttribute("data-task-id");
      const cmd = btn.getAttribute("data-hook-cmd") ?? "test hook";
      const summary = btn.getAttribute("data-hook-summary") ?? "Tests failed";
      if (!taskId) return;
      const found = state.history.find((t) => t.task_id === taskId);
      if (found) {
        state.currentTask = found;
      }
      state.queueDrawerOpen = false;
      state.readOnlyHistorical = false;
      state.tab = "workbench";
      const followupPrompt = `Post-approval test hook (${cmd}) failed. Fix the errors below:\n${summary}`;
      state.stages = { interpret: "active", execute: "idle", verify: "idle", done: "idle" };
      resetLiveRun(true);
      state.runningPipeline = true;
      renderApp();
      try {
        const updated = await invoke<TaskRecord>("continue_task_round", {
          taskId,
          followupPrompt,
          autoRepairOverride: null,
        });
        state.currentTask = updated;
        await refreshAllState();
      } catch (err) {
        state.uiBannerError = String(err);
      } finally {
        state.runningPipeline = false;
        renderApp();
      }
    });
  });

}

async function checkCloudStatusToast(force = false): Promise<void> {
  try {
    const res = await invoke<{ available: boolean; deferred_count: number; detail: string; throttled: boolean }>(
      "probe_cloud_status",
      { force }
    );
    if (res.available && res.deferred_count > 0) {
      state.cloudToast = { show: true, count: res.deferred_count };
      renderApp();
    }
  } catch (err) {
    console.debug("Cloud probe check error:", err);
  }
}

listen<PipelineEvent>("kodiak://pipeline-event", (e) => handlePipelineEvent(e.payload));
listen<QueueEvent>("kodiak://queue-event", (e) => {
  if (e.payload.kind === "queue_updated" && e.payload.items) {
    state.queueItems = e.payload.items;
    // Follow the mission: show the task of the newest mission step that has one,
    // so the conversation moves forward on its own while the steps run.
    if (state.missionId && !state.readOnlyHistorical) {
      const mine = e.payload.items.filter((i) => i.mission?.mission_id === state.missionId);
      const newest = [...mine].reverse().find((i) => i.task_id);
      if (newest?.task_id) {
        const known = state.history.find((h) => h.task_id === newest.task_id);
        if (known) state.currentTask = known;
        else void refreshAllState();
      }
    }
    renderApp();
  }
});

listen<MissionRecord[]>("kodiak://mission-event", (e) => {
  state.missions = e.payload ?? [];
  // Follow a mission that is still running after a restart or a new start.
  if (!state.missionId) {
    const runningMission = state.missions.find((m) => m.status === "active");
    if (runningMission) state.missionId = runningMission.mission_id;
  }
  renderApp();
});

window.addEventListener("contextmenu", (e) => {
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
    return;
  }
  if (target?.closest("[data-select-project]")) {
    return;
  }
  e.preventDefault();
});

document.addEventListener("keydown", handleGlobalKeydown);

window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (getThemePreference() === "system") {
    renderApp();
  }
});

window.addEventListener("storage", (e) => {
  if (e.key === THEME_STORAGE_KEY) {
    applyThemePreference(getThemePreference());
    renderApp();
  }
});

refreshAllState();
