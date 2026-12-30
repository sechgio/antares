import { _invoke, AntaresAPIError } from './core';
import type { PrintDuplex, PrintMode, PrintOrientation, PrintPaper, PrintQuality } from './toolsApi';
import { createConcurrencyLimiter } from '../utils/concurrency';
import type { AgentDelegation, AgentRole, AgentRoom } from './agentDelegation';
import type { AgentPlanStatus } from './agentPlan';
import type { AgentHandoff, AgentHandoffAction } from './agentHandoff';
import type { CanvasDocument } from '../components/canvas/types';

export type { AgentPlanStatus } from './agentPlan';

export type { AgentDelegation, AgentRole, AgentRoom, AgentRoomMember } from './agentDelegation';

export type CanvasLayersResult = Required<Pick<CanvasDocument, 'id' | 'updatedAt' | 'layers' | 'fields'>> & {
  createdLayers: { id: string; name: string }[];
};

export type ToolPermissionLevel = 'always_allow' | 'auto_review' | 'needs_approval' | 'blocked';
export type AgentToolRule = { scope: 'tool' | 'module'; target: string; level: ToolPermissionLevel };
export type AgentPermissionMode = 'ask' | 'auto' | 'full';
export type AgentCredentialPass = {
  id: string;
  secret_name: string;
  host: string;
  scope: string;
  expires_at: number;
};
export type AgentChannel = keyof typeof import('../../../shared/agent-channels.json').channels;
export type AgentChannelRule = 'ask' | 'allow' | 'deny';
export type AgentDecisionRule = Extract<AgentChannelRule, 'allow' | 'deny'>;
export type AgentFileRule = Extract<AgentChannelRule, 'allow' | 'ask'>;
export type AgentApprovalRules = Partial<Record<AgentChannel, AgentChannelRule>>;
export type AgentApprovalSource = 'temporary' | 'manual' | 'rule' | 'full' | 'web' | 'cancel' | 'scoped' | 'smart' | 'reviewer';
export type AgentScopedRuleScope = 'path' | 'command' | 'domain' | 'app' | 'mcp';

export interface AgentScopedRule {
  scope: AgentScopedRuleScope;
  value: string;
  decision: AgentChannelRule;
}

export type AgentRunState = 'queued' | 'running' | 'waiting_approval' | 'blocked' | 'done' | 'failed' | 'cancelled' | 'uncertain';

export type AgentDecisionTarget =
  | { kind: 'question'; ref: string }
  | { kind: 'file'; resource: string; page: number };

export interface AgentInboxItem {
  id: string;
  number: number;
  title: string;
  ask: string;
  options?: string[];
  recommended?: string;
  owner_name?: string;
  session_id?: string;
  target?: AgentDecisionTarget;
  summary?: string;
}

export interface AgentPendingItem {
  id: string;
  session_id: string;
  label: string;
  detail: string;
  task_id?: string;
  question?: string;
  can_resume?: boolean;
  method?: string;
  target?: AgentDecisionTarget;
}

export interface AgentInboxSuggestion {
  id: string;
  title: string;
  why: string;
  ask?: string;
  session_id?: string;
}

export interface AgentRunNode {
  id: string;
  kind: 'session' | 'delegation';
  title: string;
  state: AgentRunState;
  parent_id: string | null;
  depth: number;
  children: string[];
  created_at?: number | null;
  updated_at?: number | null;
  started_at?: number | null;
  error?: string | null;
  agent?: { id: string; name: string } | null;
  role?: string | null;
  round?: number;
  task?: string;
  task_status?: 'needs_input' | 'failed' | 'delivered';
  delivery?: { state: string | null; attempts: number };
  root_parent_request_id?: string | null;
}

export interface AgentUndo {
  available: boolean;
  kind?: 'restore' | 'delete';
  reason?: string;
  undone_at?: number | null;
}

export interface AgentRuleAudit {
  id: string;
  at: number;
  scope: 'session' | 'global';
  session_id?: string;
  channel: AgentChannel;
  from: AgentChannelRule | null;
  to: AgentChannelRule | null;
}

export type AgentReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type AgentDeliverable = {
  id: string;
  session_id: string;
  modified_at: number;
  name: string;
} & ({ path: string; size: number; mail?: never } | { mail: { provider: string; body: string } });

export type AgentSessionMetrics = Pick<AgentSession, 'id' | 'title' | 'profile'> & {
  cost_usd: number | null;
  tasks_completed: number;
  spend_limit_usd?: number;
};

export interface AgentSession {
  id: string;
  title: string;
  provider: string;
  model: string;
  created_at: number;
  updated_at: number;
  last_error: string | null;
  permission_mode?: AgentPermissionMode;
  approval_rules?: AgentApprovalRules;
  tool_rules?: AgentToolRule[];
  scoped_rules?: AgentScopedRule[];
  reasoning_effort?: AgentReasoningEffort;
  reasoning_levels?: AgentReasoningEffort[];
  incognito?: boolean;
  memory_mode?: Exclude<ChatMemoryMode, 'default'>;
  incognito_periods?: Array<[number, number?]>;
  profile?: { id: string; name: string };
  last_reply?: { text: string; at: number };
}

export type ChatMemoryMode = 'default' | 'own' | 'read-only' | 'none';
export type AgentMemoryScope = 'shared-read' | 'own' | 'none';
export type AgentBrowserMode = 'auto' | 'ephemeral' | 'persistent';
export type AgentModelRef = { provider: string; model: string };

export interface AgentProactiveSettings {
  level: 'off' | 'light' | 'active';
  brief_at: string;
  quiet_start: string;
  quiet_end: string;
  checkin_minutes: number;
}

export interface AgentProactiveNotice {
  id: string;
  session_id: string;
  kind: 'update' | 'failure' | 'brief';
  text: string;
  at: number;
}

export interface AgentWorkflowTemplate {
  version: number;
  title: string;
  dependencies: { key: string; kind: 'file' | 'connector' | 'input'; label: string }[];
  steps: string[];
  sample: string;
  criterion: string;
}

export interface AgentProfile {
  flow_routines?: { content: string; condition?: string; every_minutes?: number; cron?: string; event?: string }[];
  start_step?: string;
  close_step?: string;
  skill_ids?: string[] | null;
  folders?: { id: string; path: string }[];
  workflow_template?: AgentWorkflowTemplate;
  routine_template?: 'field_report';
  id: string;
  name: string;
  color?: string;
  mascot?: string;
  description: string;
  role?: AgentRole;
  instructions: string;
  soul?: string;
  identity?: string;
  user?: string;
  house_rules?: string;
  onboarded_at?: number;
  starter: string;
  tools: string[] | null;
  tools_deny?: string[];
  memory_scope?: AgentMemoryScope;
  browser_mode?: AgentBrowserMode;
  daily_tokens?: number;
  daily_usd?: number;
  proactive?: AgentProactiveSettings;
  max_routines?: number;
  routine_min_minutes?: number;
  dreaming?: boolean;
  recency_half_life_days?: number;
  model?: AgentModelRef | null;
  fallback_models?: AgentModelRef[];
  internal_model?: AgentModelRef | null;
  share_chats?: boolean;
  primary?: boolean;
  created_at: number;
  updated_at: number;
}

type ProfileLimit = 'daily_tokens' | 'daily_usd' | 'max_routines' | 'routine_min_minutes';
type AgentProfileInput = Pick<AgentProfile,
  | 'flow_routines' | 'start_step' | 'close_step' | 'skill_ids' | 'routine_template' | 'name' | 'color' | 'mascot' | 'description' | 'role' | 'instructions'
  | 'soul' | 'identity' | 'user' | 'house_rules' | 'starter' | 'tools' | 'tools_deny' | 'memory_scope'
  | 'browser_mode' | 'proactive' | 'dreaming' | 'recency_half_life_days' | 'model' | 'fallback_models'
  | 'internal_model' | 'share_chats' | 'primary'
> & { [K in ProfileLimit]?: AgentProfile[K] | null } & {
  id?: AgentProfile['id'];
  proposal_id?: string;
  folder_ids?: string[];
};

export interface AgentToolCall {
  id: string;
  name: string;
  params: Record<string, unknown>;
  gated: boolean;
  status: 'queued' | 'pending' | 'running' | 'done' | 'denied' | 'failed' | 'interrupted' | 'submitted';
  result?: string | null;
  output?: string;
  started_at?: number;
  dispatch_id?: string | null;
  channel?: AgentChannel | null;
  approval_source?: AgentApprovalSource | null;
  recovered?: boolean;
  undo?: AgentUndo | null;
}

export interface AgentMessage {
  duration_ms?: number;
  missing_file?: boolean;
  response_language?: string;
  outcome?: 'exito' | 'fallo' | 'requiere_accion';
  summary?: string;
  received?: true;
  submission_id?: number;
  id?: number;
  role: 'user' | 'assistant' | 'tool_result';
  content: string;
  attachments?: AgentContext['files'];
  reasoning?: string;
  reasoning_ms?: number;
  tool_calls?: AgentToolCall[];
  tool_use_id?: string;
  name?: string;
  ts: number;
  partial?: boolean;
  notice?: boolean;
  compaction?: { tokens_before: number; tokens_after: number; duration_ms: number };
  handoff?: { task_id: string; peer_session_id: string; status?: AgentTaskStatus };
}

export type AgentMessagePage = { messages: AgentMessage[]; before: number | null };
export type CompactionThresholds = {
  warn: number;
  compact: number;
  source?: 'session' | 'workspace' | 'recommended';
  min?: number;
  max?: number;
  enabled?: boolean;
};
export type TokenBudget = { limit: number; used: number };
interface AgentPolicy {
  rules: AgentApprovalRules;
  scoped_rules?: AgentScopedRule[];
  audit: AgentRuleAudit[];
}

export type AgentTranscriptMatch = { id: number; text: string; ts: number };
export type AgentMessageStatus = {
  status: 'missing' | 'finalizing' | 'queued' | 'placed' | 'done' | 'unanswered';
  submission_id?: number;
  entry_id?: number;
  answer_id?: number;
};

interface AgentTranscript extends Pick<AgentMessagePage, 'messages'> {
  running: boolean;
  stopping?: boolean;
  delegations?: AgentDelegation[];
  handoffs?: AgentHandoff[];
  plan?: AgentPlan | null;
  resumable?: boolean;
  can_resume?: boolean;
  can_resume_summary?: boolean;
  summary_hold?: { provider: string; model: string; internal: boolean; reason: string; at: number } | null;
  pending_approvals: AgentApproval[];
  artifacts?: AgentArtifact[];
  questions?: AgentQuestion[];
  panels?: AgentPanel[];
  context?: AgentContext;
  usage?: AgentUsage | null;
  context_window?: number;
  compaction_thresholds?: CompactionThresholds | null;
  compacting?: boolean;
  token_budget?: TokenBudget;
  before?: AgentMessagePage['before'];
  revision?: number;
}
export interface AgentUsageTurn {
  input: number;
  output: number;
  cached?: number;
  cost?: number;
}

export interface AgentUsage extends AgentUsageTurn {
  context?: number;
  prompt?: number;
  turn?: AgentUsageTurn;
  window?: number;
  compactions?: number;
}

interface AgentMessageFiles {
  granted: string[];
  rejected: { path: string; reason: string }[];
}

export interface AgentAttachment {
  id: string;
  name: string;
  kind: 'files' | 'folder';
}

export type AgentFilePreviewTarget = { kind: 'attachment'; id: string; name: string } | { kind: 'resource'; resource: string };
export type AgentFileInfo = { resource: string } & ({
  exists: true; name: string; size: number; mtime_ms: number;
  file_id?: string; artifact_id?: string; history_id?: string; sha256?: string; revision?: number;
} | { exists: false });
export type AgentDocumentBlock = { kind: 'paragraph'; text: string; style: string } | { kind: 'table'; rows: string[][] };
export type AgentCellStyle = {
  b?: 1; i?: 1; u?: 1; s?: 1; num?: 1; wrap?: 1; size?: number; color?: string; bg?: string;
  align?: 'left' | 'center' | 'right'; valign?: 'top' | 'middle'; bt?: string; br?: string; bb?: string; bl?: string;
};
export type AgentSheetPage = {
  uncalculated?: [number, number][];
  sheets: string[]; sheet: number; page: number; pages: number; total_rows: number; total_columns: number;
  rows: string[][]; row_start: number; truncated: boolean; columns?: number[]; heights?: (number | null)[];
  styles?: number[][]; palette?: AgentCellStyle[];
  merges?: [topRow1Based: number, leftColumn0Based: number, bottomRow1Based: number, rightColumn0Based: number][];
};
export type AgentFilePreview = { name: string; size: number } & (
  | { kind: 'pdf'; png_base64: string; pages: number; page: number }
  | { kind: 'image'; png_base64: string; width: number; height: number }
  | ({ kind: 'spreadsheet' } & AgentSheetPage)
  | { kind: 'document'; blocks: AgentDocumentBlock[]; truncated: boolean }
  | { kind: 'text'; text: string; truncated: boolean }
);

interface AgentMessageMentions {
  modules: string[];
  unknown: string[];
  ambiguous: { mention: string; modules: string[] }[];
}

export interface AgentToolSpec {
  permission?: {
    level?: ToolPermissionLevel;
    globalRule?: 'ask' | 'deny';
    source?: 'tool' | 'module' | 'channel' | 'mode';
    group: string;
    channel: AgentChannel;
    manual: boolean;
    base: ToolPermissionLevel;
    rule?: AgentChannelRule;
  };
  name: string;
  enabled?: boolean;
  gated: boolean;
  kind: 'backend' | 'mcp' | 'native' | 'subagent';
  module?: string | null;
  providers?: string[];
  mcp_server_id?: string;
}

export type AgentApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired';

export interface MailDraftPreview {
  draft_id: string;
  provider: 'gmail' | 'outlook';
  account: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  body_type: 'text' | 'html';
  attachments: { name: string; type: string; size: number; sha256: string }[];
  sha256: string;
}

export type MessageEdit = Pick<MailDraftPreview, 'to' | 'cc' | 'bcc' | 'subject' | 'body'> | { channel: string; text: string };
export type TemporaryGrant = { method: string; scope: string; key: string; expires_at: number };

export interface AgentApproval {
  batch?: Pick<AgentApproval, 'call_id' | 'params' | 'fingerprint' | 'resources' | 'risk' | 'risk_reason' | 'undo_possible'>[];
  rule_label?: string;
  undo_possible?: boolean;
  temporary_scope?: string;
  id: string;
  session_id: string;
  call_id: string;
  method: string;
  params: Record<string, unknown>;
  fingerprint?: string;
  status: AgentApprovalStatus;
  manual_only?: boolean;
  created_at: number;
  decided_at: number | null;
  channel?: AgentChannel | null;
  source?: AgentApprovalSource | null;
  consumed_by?: string;
  risk?: 'low' | 'medium' | 'high';
  risk_reason?: string;
  security_review?: { verdict: 'ok' | 'caution' | 'block'; reason: string };
  context?: { mail_draft?: MailDraftPreview; account?: string; tool?: string; sheet_id?: string; scopes?: string[]; filename?: string;
    page_url?: string; page_time_origin?: number; domain?: string; policy_blocked?: boolean;
    computer?: { app?: string; window?: string; element?: string }; subagent?: string; subagent_role?: AgentRole;
    write_diff?: WriteDiffPreview };
  resources?: { path: string; sha256?: string }[];
  dispatch?: { status: string; finished_at?: number };
}

export type AgentTaskStatus =
  'pending' | 'delivering' | 'delivered' | 'cancelled' | 'uncertain' |
  'needs_input' | 'blocked' | 'to_verify';

export interface AgentTaskEvent {
  at: number;
  from?: AgentTaskStatus;
  to: AgentTaskStatus;
  reason?: string;
}
export type AgentTaskKind = 'schedule' | 'queue';
export type AgentQueuePauseReason = 'manual' | 'continuation' | 'failed' | 'cancelled';

export interface AgentQueueState {
  session_id: string;
  paused: boolean;
  paused_reason?: AgentQueuePauseReason;
  pending: number;
  running: number;
}

export type AgentRunEffect = 'applied' | 'none' | 'unknown';

export interface AgentTaskRun {
  id?: string;
  at: number;
  due_at: number;
  status: 'delivered' | 'failed' | 'uncertain' | 'needs_input' | 'blocked';
  silent?: boolean;
  noop?: boolean;
  requires_action?: boolean;
  output?: string;
  verified_at?: number;
  late?: boolean;
  error?: string;
  stopped?: boolean;
  effect?: AgentRunEffect;
  evidence?: { status: 'checked' | 'unverified'; outputs: unknown[] };
}

export type TriggerProvider = 'google' | 'microsoft';

export type AgentExternalTrigger =
  | { type: 'email_received'; provider: TriggerProvider; query: string }
  | { type: 'drive_file_added'; provider: TriggerProvider; folder_id: string }
  | { type: 'webhook'; path: string };

export type AgentTaskResultTrigger = { type: 'task_completed' | 'task_result_new' | 'task_result_verified'; task_id: string };

type AgentTaskTrigger =
  | { type: 'file_changed'; path: string; pattern?: string }
  | AgentTaskResultTrigger
  | { type: 'sheet_row_added'; spreadsheet_id: string; range: string; key_column: string }
  | AgentExternalTrigger;

export type AgentCalendarSchedule = { at_local_time: string; days_of_week?: number[] } | { cron: string };

export interface AgentTask {
  condition?: string;
  proactive_summary?: string;
  id: string;
  session_id: string;
  kind?: AgentTaskKind;
  seq?: number;
  content: string;
  due_at: number;
  interval_ms: number;
  calendar?: AgentCalendarSchedule;
  window_minutes?: number;
  status: AgentTaskStatus;
  paused?: boolean;
  active_run_id?: string;
  created_at: number;
  updated_at?: number;
  timezone?: string;
  silent?: boolean;
  origin_task_id?: string;
  trigger?: AgentTaskTrigger;
  target_session_id?: string;
  procedure_trial?: { id: string; version: number; title: string; field_report?: { folder: string }; routine_sample?: true };
  field_report?: { folder: string; version: number };
  trial_id?: string;
  runs?: AgentTaskRun[];
  last_run_at?: number;
  last_status?: AgentTaskRun['status'];
  last_error?: string;
  retry_at?: number;
  output?: string;
  question?: string;
  events?: AgentTaskEvent[];
  reply_count?: number;
}

export interface AgentDocumentArtifact {
  created_at?: number;
  kind?: 'document';
  id: string;
  family: string;
  template_id: string;
  template_revision: string;
  module?: string;
  sources?: { ids?: string[]; kind: string }[];
  reviewed?: Record<string, string>;
  receipt?: {
    channel?: AgentChannel | null;
    approval_source?: AgentApprovalSource | null;
    status?: string | null;
  };
  files: { name: string; sha256: string; pages: number; mime: string; size: number }[];
}

export interface AgentImageArtifact extends Omit<AgentDocumentArtifact, 'kind' | 'files' | 'template_id' | 'template_revision'> {
  kind: 'image'; family: 'image';
  files: (Omit<AgentDocumentArtifact['files'][number], 'pages'> & { title: string; width: number; height: number })[];
}
export interface AgentPageArtifact extends Omit<AgentDocumentArtifact, 'kind' | 'files'> {
  living_snapshot?: boolean;
  kind: 'page';
  title: string;
  files: Omit<AgentDocumentArtifact['files'][number], 'pages'>[];
}

export type AgentArtifact = AgentDocumentArtifact | AgentPageArtifact | AgentImageArtifact;

export type AgentQuestionOption = string | { label: string; description?: string };

export interface AgentQuestion {
  id: string;
  session_id: string;
  questions: {
    id: string; prompt: string; header?: string; multiSelect?: boolean; options?: AgentQuestionOption[];
    reason?: string; recommended?: string; assumption?: string;
    kind?: 'required' | 'format' | 'order' | 'presentation';
  }[];
}

export interface AgentPanel {
  revision?: number;
  id: string;
  session_id: string;
  call_id: string;
  type: string;
  props: Record<string, unknown>;
  status: 'open' | 'answered' | 'dismissed';
  response: AgentPanelResponse | null;
  delivery_pending?: boolean;
  created_at: number;
}
export type AgentPanelResponse = { choice: string } | { values: Record<string, string | number | boolean> } | { dismissed: true };

export interface AgentBrowserTab {
  id: string;
  role?: 'conversation' | 'agent' | 'user';
  label: string;
  open: boolean;
  url: string;
  title: string;
  loading: boolean;
  can_go_back: boolean;
  can_go_forward: boolean;
  user_control: boolean;
  busy_until?: number;
  busy_reason?: 'user_input' | 'control' | '';
  active: boolean;
}

export interface AgentBrowserState extends Pick<AgentBrowserTab,
  | 'open' | 'url' | 'title' | 'loading' | 'can_go_back' | 'can_go_forward'
  | 'user_control' | 'busy_until' | 'busy_reason'
> {
  docked: boolean;
  active_tab?: string;
  tabs?: AgentBrowserTab[];
  engine?: AgentBrowserEngine | null;
  reason?: 'page' | 'agent-open' | 'control' | 'closed' | 'busy';
}

export interface AgentBrowserEngine {
  id: string;
  label: string;
}

export interface AgentBrowserElement {
  tag: string;
  id: string;
  classes: string[];
  selector: string;
  role: string;
  label: string;
  text: string;
  href: string;
  box: AgentBrowserBounds;
}

export interface AgentBrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AgentPlan {
  goal: string;
  done_when?: string;
  constraints?: string[];
  steps: {
    id?: string;
    title: string;
    status: AgentPlanStatus;
    evidence?: string;
    evidence_ref?: { kind: 'tool_call' | 'file' | 'artifact' | 'url'; ref: string; session_id?: string };
    dependencies?: string[];
  }[];
}

export interface AgentContext {
  temporary_grants?: TemporaryGrant[];
  credential_passes?: AgentCredentialPass[];
  modules: { id: string; label: string }[];
  files: { path: string; folder: boolean }[];
  accounts: string[];
  workspace?: string | null;
}

type MemoryLayer = 'episodic' | 'semantic' | 'procedural';

export type MemoryDecision = 'save' | 'once' | 'reject' | 'undo';
export type MemoryCard = {
  id: string;
  message_id: number;
  title: string;
  content: string;
  previous?: string | null;
  status: 'proposal' | 'saved' | 'inferred' | 'review';
};

export type ConsolidationAction = {
  memory_id?: string;
  decided_at?: number;
  id?: string;
  action: string;
  state: 'pending' | 'applied' | 'accepted' | 'dismissed' | 'undone' | 'readonly' | 'stale';
  title: string;
  content?: string;
  previous?: string;
  reason?: string;
  evidence: { snippet: string; date?: string }[];
};

export type Consolidation = {
  by_user?: boolean;
  id: string;
  at: number;
  profile_id: string;
  counts: Record<string, number>;
  actions: ConsolidationAction[];
};

interface AgentMemoryBase {
  layer?: MemoryLayer;
  memory_type?: 'user_profile' | 'organization';
  origin_sessions?: string[];
  id: string;
  title: string;
  status: 'active' | 'disabled' | 'suspended' | 'superseded' | 'archived' | 'forgotten';
  reason: string | null;
  confidence?: 'inferred' | 'confirmed';
  expires_at?: number | null;
  profile_id?: string;
  shared_with_profiles?: string[];
  pending_conflict?: boolean;
  superseded_by?: string | null;
  supersedes?: string | null;
  essential?: boolean;
  version: number;
  updated_at: number;
  content?: string;
  date?: string;
  when?: string;
  steps?: { tool: string; purpose: string }[];
  last_used_at?: number | null;
  last_used_session_id?: string;
  last_used_version?: number;
  source: { kind: 'user' | 'agent'; session_id?: string; message_id?: string; op_ids?: string[]; artifact_ids?: string[]; reverted_to?: number; edited_in?: string; via?: string; journal_ids?: string[]; source_layer?: MemoryLayer; evidence_ids?: string[] };
  versions: {
    version: number; created_at: number; source: AgentMemoryBase['source']; title?: string; content?: string;
    when?: string; date?: string; steps?: AgentMemoryBase['steps']; origin_sessions?: string[];
    workstream_status?: string; next_step?: string; needs?: string; aliases?: string[];
  }[];
}

export type AgentMemoryItem = AgentMemoryBase & (
  | { kind: 'preference' | 'fact' | 'journal' | 'procedure' | 'rule' }
  | { kind: 'workstream'; workstream_status: 'activo' | 'necesita_usuario' | 'pausado' | 'hecho'; next_step: string; needs?: string }
  | { kind: 'entity'; entity_type: 'persona' | 'obra' | 'ot' | 'nis' | 'organizacion' | 'proyecto' | 'cliente' | 'lugar' | 'herramienta' | 'otro'; aliases: string[] }
);

export interface ConsultedMemory {
  id: string;
  version: number;
  confidence: 'confirmed' | 'inferred';
  via: 'context' | 'search';
  scope?: 'bot' | 'general' | 'shared';
  title?: string;
  text?: string;
  current?: AgentMemoryItem;
  session_origin?: string;
  message_origin?: { session_id: string; message_id: string };
}

export type ConsultedEdit = {
  id: string; version: number; action: 'edit' | 'disable'; content?: string; when?: string; next_step?: string; needs?: string;
};

type WorkstreamMemory = Extract<AgentMemoryItem, { kind: 'workstream' }>;
type EntityMemory = Extract<AgentMemoryItem, { kind: 'entity' }>;
type AgentMemoryEditFields = Partial<Pick<WorkstreamMemory, 'workstream_status' | 'next_step' | 'needs'>
  & Pick<EntityMemory, 'entity_type' | 'aliases'>>;

interface SkillEvidence {
  source_layer?: MemoryLayer;
  evidence_ids?: string[];
}

export interface AgentSkill extends SkillEvidence {
  author?: string;
  layer?: 'procedural';
  enabled?: boolean;
  example?: string;
  id: string;
  name: string;
  description: string;
  review_id?: string;
  review_status?: 'pending' | 'approved';
  location?: string;
  provenance?: string;
}

export interface WriteDiffPreview {
  added_lines: number;
  removed_lines: number;
  unchanged: boolean;
  preview: string;
  truncated: boolean;
}

export interface AgentSkillReviewFile extends Omit<WriteDiffPreview, 'unchanged'> {
  path: string;
  status: 'added' | 'modified' | 'removed';
  unreadable?: boolean;
}

export interface SkillSuggestion extends SkillEvidence {
  name: string;
  description: string;
  key: string;
  hash: string;
  content: string;
  diff: string;
  frequency: number;
  sessions: number;
  verified: number;
  last: number;
}

export interface SkillVersion extends SkillEvidence {
  number: number;
  hash: string;
  approved_at: number | null;
  origin: 'user' | 'repetition' | 'corrections';
  restored_from?: number;
  description?: string;
  body?: string;
  metrics?: { uses: number; successes: number; corrections: number; tokens: number; measured: number };
}

export interface AgentSkillReview {
  versions?: SkillVersion[];
  body?: string;
  editable?: boolean;
  warnings?: string[];
  portable_body?: string;
  skill: AgentSkill;
  hash: string;
  pending: boolean;
  files: AgentSkillReviewFile[];
}

export interface AgentSkillCreateParams {
  expected_revision_id?: string;
  name: string;
  description: string;
  body?: string;
}

export interface AgentDailyUsage {
  day: string;
  profile_id: string;
  routine_id: string;
  tokens: number;
  unpriced_tokens: number;
  cost_usd: number | null;
}

type AgentArtifactActionResult = { size?: number; summary?: string; markdown?: string; detail?: string; code?: { html: string; script: string }; saved_id?: string; png_base64?: string; html?: string; pages?: number; sha256?: string; reviewed?: boolean; approval?: AgentApproval; cancelled?: boolean; opened?: boolean; url?: string; design_current?: boolean;
  revisions?: { revision: number; parent_revision: number | null; at?: number; provenance?: Record<string, unknown>; files?: { index?: number; name?: string; sha256?: string; bytes?: number; available?: boolean }[] }[];
  tombstoned?: boolean; restored?: number };

const runArtifactPreviewLimited = createConcurrencyLimiter(4);

function runArtifactAction(action: string, call: () => Promise<AgentArtifactActionResult>) {
  return action === 'preview' || action === 'embed' ? runArtifactPreviewLimited(call) : call();
}

export type EmbeddingSettings = {
  enabled: boolean;
  provider: 'local' | 'remote';
  url: string;
  model: string;
};
export type EmbeddingStatus = EmbeddingSettings & { has_key: boolean; environment?: boolean };
export type EmbeddingKeyAction = 'keep' | 'replace' | 'clear';

type AgentSettings = { keep_awake: boolean; proactive_daily_turns?: number };

type ApprovalOptions = boolean | { temporary?: boolean; reason?: string; message?: MessageEdit; selected?: string[]; remember?: boolean; grantApp?: boolean; channel?: AgentChannel; rule?: AgentDecisionRule };

function approvalOptions(options?: ApprovalOptions) {
  if (!options || typeof options !== 'object') return options ? { remember: true } : {};
  return {
    ...(options.temporary ? { temporary: true } : {}),
    ...(options.message ? { message: options.message } : {}),
    ...(options.selected ? { selected: options.selected } : {}),
    ...(options.remember ? { remember: true } : {}),
    ...(options.grantApp ? { grant_app: true } : {}),
    ...(options.channel && options.rule ? { channel: options.channel, rule: options.rule } : {}),
  };
}

function denialOptions(rule?: { channel: AgentChannel; rule: AgentDecisionRule }, reason?: string) {
  return {
    ...(reason && { reason }),
    ...(rule ? { channel: rule.channel, rule: rule.rule } : {}),
  };
}

function sessionPrivacyOptions(id: string, incognito: boolean, memory_mode?: ChatMemoryMode) {
  return { id, incognito, ...(memory_mode && { memory_mode }) };
}

export const agentApi = {
  agentCredentialSave: (session_id: string, secret_name: string, hosts: string[]) =>
    _invoke<{ saved: boolean }>('agent_credentials', { action: 'save', session_id, secret_name, hosts }),
  agentCredentialRevoke: (session_id: string, id: string) =>
    _invoke<Record<string, never>>('agent_credentials', { action: 'revoke', session_id, id }),
  agentEmbeddingsGet: () => _invoke<EmbeddingStatus>('agent_embeddings_get'),
  agentEmbeddingsSet: (params: EmbeddingSettings & { key_action: EmbeddingKeyAction }) =>
    _invoke<EmbeddingStatus>('agent_embeddings_set', params),
  agentSettingsGet: () => _invoke<AgentSettings>('agent_settings_get'),
  agentSettingsSet: (keepAwake: boolean) =>
    _invoke<AgentSettings>('agent_settings_set', { keep_awake: keepAwake }),
  agentProactiveBudgetSet: (proactive_daily_turns: number) =>
    _invoke<AgentSettings>('agent_settings_set', { proactive_daily_turns }),
  agentSessionsList: (includeProfileActivity = false) =>
    _invoke<{ sessions: AgentSession[] }>('agent_sessions_list', includeProfileActivity ? { include_profile_activity: true } : undefined),

  agentSessionCreate: (p: {
    provider: string; model?: string; title?: string; profile_id?: string; memory_mode?: ChatMemoryMode; incognito?: boolean;
  }) =>
    _invoke<{ session: AgentSession }>('agent_session_create', p),

  agentSessionFork: (session_id: string, message_id: number, edit_revision?: string) =>
    _invoke<{ session: AgentSession }>('agent_session_fork', { session_id, message_id, edit_revision }),

  agentSideChat: (session_id: string, question: string) =>
    _invoke<{ answer: string; truncated: boolean }>('agent_side_chat', { session_id, question }),

  agentEditPreview: (session_id: string, message_id: number) =>
    _invoke<{
      effects: { name: string; path?: string; status: 'done' | 'submitted' | 'interrupted'; undo?: AgentUndo }[];
      revision: string;
      attachments: boolean;
    }>('agent_edit_preview', { session_id, message_id }),

  agentSessionRename: (id: string, title: string) =>
    _invoke<{ session: AgentSession }>('agent_session_rename', { id, title }),

  agentSessionModelSet: (id: string, provider: string, model: string) =>
    _invoke<{ session: AgentSession }>('agent_session_model_set', { id, provider, model }),

  agentSessionIncognitoSet: (id: string, incognito: boolean, memory_mode?: ChatMemoryMode) =>
    _invoke<{ session: AgentSession }>('agent_session_incognito_set', sessionPrivacyOptions(id, incognito, memory_mode)),

  agentSessionPermissionsSet: (id: string, permission_mode: AgentPermissionMode) =>
    _invoke<{ session: AgentSession }>('agent_session_permissions_set', { id, permission_mode }),

  agentToolRulesSet: (id: string, tool_rules: AgentToolRule[]) =>
    _invoke<{ session: AgentSession; audit: AgentRuleAudit[] }>('agent_session_rules_set', { id, tool_rules }),

  agentSessionRulesSet: (id: string, rules: AgentApprovalRules) =>
    _invoke<{ session: AgentSession; audit: AgentRuleAudit[] }>('agent_session_rules_set', { id, rules }),

  agentPolicyGet: () =>
    _invoke<AgentPolicy>('agent_policy_get'),

  agentPolicyScopedRulesSet: (scoped_rules: AgentScopedRule[]) =>
    _invoke<Required<AgentPolicy>>(
      'agent_policy_rules_set',
      { scoped_rules },
    ),

  agentRunGraph: () => _invoke<{ nodes: AgentRunNode[]; roots: string[] }>('agent_run_graph'),

  agentSessionReasoningSet: (id: string, reasoning_effort: AgentReasoningEffort) =>
    _invoke<{ session: AgentSession }>('agent_session_reasoning_set', { id, reasoning_effort }),

  agentSessionDelete: (id: string) =>
    _invoke<{ deleted: boolean; id: string }>('agent_session_delete', { id }),

  agentMessagesList: async (session_id: string) => {
    try {
      return await _invoke<AgentTranscript>('agent_messages_page', { session_id });
    } catch (error) {
      if (!(error instanceof AntaresAPIError) || error.category !== 'METHOD_NOT_FOUND') throw error;
      return _invoke<AgentTranscript>('agent_messages_list', { session_id });
    }
  },

  agentMessagesBefore: (session_id: string, before: number) =>
    _invoke<AgentMessagePage>('agent_messages_page', { session_id, before }),

  agentMessagesAround: (session_id: string, around: number) =>
    _invoke<AgentMessagePage>('agent_messages_page', { session_id, around }),

  agentMessagesSearch: (session_id: string, query: string) =>
    _invoke<{ matches: AgentTranscriptMatch[]; truncated: boolean }>('agent_messages_search', { session_id, query }),

  agentMessageOrigin: (session_id: string, kind: 'artifact' | 'task' | 'decision', ref: string) =>
    _invoke<{ id: number | null }>('agent_message_origin', { session_id, kind, ref }),

  agentRoomsList: (session_id: string) => _invoke<{ rooms: AgentRoom[] }>('agent_rooms_list', { session_id }),

  agentHandoff: (params: AgentHandoffAction) => _invoke<{ accepted: boolean }>('agent_handoff', params),

  agentInboxList: (includePending = false) => _invoke<{
    needs_you: AgentInboxItem[];
    suggestions: AgentInboxSuggestion[];
    pending?: AgentPendingItem[];
    incomplete?: boolean;
    briefs?: AgentProactiveNotice[];
  }>('agent_inbox_list', includePending ? { include_pending: true } : undefined),

  agentSuggestionDismiss: (id: string) =>
    _invoke<{ dismissed: boolean; id: string }>('agent_suggestion_dismiss', { id }),

  agentContextRemoveFile: (session_id: string, path: string) =>
    _invoke<{ removed: number }>('agent_context_remove_file', { session_id, path }),

  agentWorkspaceSet: (session_id: string, path?: string) =>
    _invoke<{ workspace: string | null }>('agent_workspace_set', { session_id, ...(path ? { path } : {}) }),

  agentWorkspaceSelect: (session_id: string) =>
    _invoke<{ workspace: string | null }>('agent_workspace_set', { session_id, select: true }),

  agentSessionThresholdSet: (id: string, threshold_tokens: number | null) =>
    _invoke<CompactionThresholds>('agent_session_threshold_set', { id, threshold_tokens }),

  agentCompact: (session_id: string) =>
    _invoke<{ status: 'applied' | 'queued' | 'not_needed' }>('agent_compact', { session_id }),

  agentSummaryResume: (session_id: string) =>
    _invoke<{ resumed: boolean } & Pick<AgentTranscript, 'summary_hold'>>(
      'agent_summary_resume',
      { session_id },
    ),

  agentMessageSend: (session_id: string, content: string, request_id: string, attachments: string[] = [], correction = false, skill_id?: string, delivery?: 'steer') =>
    _invoke<{ accepted: boolean; duplicate?: boolean; receipt?: AgentMessageStatus; files?: AgentMessageFiles; mentions?: AgentMessageMentions }>(
      'agent_message_send',
      { session_id, content, request_id, ...(attachments.length ? { attachments } : {}), ...(correction ? { correction: true } : {}),
        ...(skill_id ? { skill_id } : {}), delivery },
    ),

  agentMessageStatus: (session_id: string, request_id: string) =>
    _invoke<AgentMessageStatus>('agent_message_status', { session_id, request_id }),

  agentAttach: (kind: 'files' | 'folder', dropped?: { paths?: string[]; data?: { name: string; data: string }[]; session_id?: string; resources?: string[] }) =>
    _invoke<{ attachments: AgentAttachment[] }>('agent_attach', { kind, ...dropped }),

  agentLinkPreview: (url: string) =>
    _invoke<{ title: string; description: string; image?: string | null }>('agent_link_preview', { url }),

  agentFilePreview: (session_id: string, target: AgentFilePreviewTarget, page = 0, sheet = 0) =>
    _invoke<AgentFilePreview>('agent_file_preview', { session_id, page, sheet,
      ...(target.kind === 'attachment' ? { attachment_id: target.id } : { resource: target.resource }) }),

  agentToolsList: (session_id?: string) => _invoke<{ tools: AgentToolSpec[] }>('agent_tools_list', session_id ? { session_id } : {}),

  agentToolsSet: (session_id: string, names: string[] | null) =>
    _invoke<{ tools: AgentToolSpec[] }>('agent_tools_set', { session_id, names }),

  agentBrowser: (action: 'state' | 'bounds' | 'tab' | 'new' | 'close' | 'control' | 'allow' | 'open' | 'back' | 'forward' | 'reload',
    extra: { url?: string; user?: boolean; tab?: string; bounds?: AgentBrowserBounds | null; hidden?: boolean } = {}) =>
    _invoke<AgentBrowserState>('agent_browser', { action, ...extra }),
  agentBrowserCapture: () =>
    _invoke<{ png_base64: string; width: number; height: number; url: string; title: string }>('agent_browser', { action: 'capture' }),
  agentBrowserInspect: (x: number, y: number) =>
    _invoke<AgentBrowserElement | null>('agent_browser', { action: 'inspect', x, y }),
  agentBrowserEngines: () =>
    _invoke<{ engine: string | null; available: AgentBrowserEngine[] }>('agent_browser', { action: 'engines' }),
  agentBrowserSetEngine: (engine: string) =>
    _invoke<AgentBrowserState>('agent_browser', { action: 'engine', engine }),
  agentTurnCancel: (session_id: string, mode?: 'graceful' | 'hard') =>
    _invoke<{ cancelled: boolean; stopping?: boolean; mode?: 'graceful' | 'hard'; summary?: string }>(
      'agent_turn_cancel', { session_id, mode },
    ),

  agentDispatchCancel: (session_id: string, call_id: string) =>
    _invoke<{ cancelled: boolean }>('agent_dispatch_cancel', { session_id, call_id }),

  agentShellJobCancel: (session_id: string, job_id: string) =>
    _invoke<{ job_id: string; cancelled: boolean; status: string }>('agent_shell_job_cancel', { session_id, job_id }),

  agentFileApprovalCard: (action: 'open' | 'close' | 'focus', view_id: string, approval_id: string, session_id: string) =>
    _invoke<{ opened?: boolean; focused?: boolean }>('agent_file_approval_card', { action, view_id, approval_id, session_id }),

  agentTemporaryGrants: (session_id: string, revoke?: string) =>
    _invoke<{ grants: TemporaryGrant[] }>('agent_temporary_grants', { session_id, ...(revoke ? { revoke } : {}) }),

  agentApprove: (approval_id: string, options?: ApprovalOptions) =>
    _invoke<{ approval: AgentApproval }>('agent_approve', { approval_id, ...approvalOptions(options) }),

  agentDeny: (approval_id: string, rule?: { channel: AgentChannel; rule: AgentDecisionRule }, reason?: string) =>
    _invoke<{ approval: AgentApproval }>('agent_deny', { approval_id, ...denialOptions(rule, reason) }),

  agentEffectUndo: (session_id: string, call_id: string) =>
    _invoke<{ undone: boolean; path: string; call_id: string }>('agent_effect_undo', { session_id, call_id }),

  agentTasksList: (session_id?: string) =>
    _invoke<{ tasks: AgentTask[]; queues: AgentQueueState[]; ideas?: AgentTask[]; notices?: AgentProactiveNotice[] }>(
      'agent_tasks_list', session_id ? { session_id } : {},
    ),

  agentTasksSave: (p: Pick<AgentTask, 'session_id' | 'kind' | 'content' | 'condition' | 'silent' | 'timezone' | 'trial_id' | 'trigger'> & {
    id?: AgentTask['id'];
    due_at?: string;
    every_minutes?: number | null;
    cron?: string;
    agent?: string;
    procedure_id?: string;
    procedure_version?: number;
  }) => _invoke<{ scheduled: AgentTask }>('agent_tasks_save', p),

  agentTasksCancel: (id: string) =>
    _invoke<{ cancelled: boolean; id: string }>('agent_tasks_cancel', { id }),

  agentTasksPause: (id: string, paused: boolean) =>
    _invoke<{ id: string; paused: boolean }>('agent_tasks_pause', { id, paused }),

  agentTasksStop: (id: string, run_id: string) =>
    _invoke<{ stopped: true; effect: AgentRunEffect } | { stopped: false }>('agent_tasks_stop', { id, run_id }),

  agentFieldReportTrial: (session_id: string) =>
    _invoke<{ scheduled?: AgentTask; cancelled?: true }>('agent_tasks_save', {
      session_id, kind: 'queue', content: 'Ensayo de informes de campo', field_report_trial: true,
    }),

  agentTasksRun: (id: string) =>
    _invoke<{ scheduled: AgentTask }>('agent_tasks_run', { id }),

  agentIdeaResolve: (id: string, accept: boolean) =>
    _invoke(accept ? 'agent_tasks_run' : 'agent_tasks_cancel', { id, idea: true }),

  agentTasksQueue: (session_id: string, action: 'pause' | 'resume') =>
    _invoke<{ queue: AgentQueueState }>('agent_tasks_queue', { session_id, action }),

  agentTasksRespond: (id: string, response: string) =>
    _invoke<{ answered: boolean; id: string }>('agent_tasks_respond', { id, response }),

  agentTasksVerify: (id: string, runId?: string) =>
    _invoke<{ verified: boolean; id: string }>('agent_tasks_verify', { id, run_id: runId }),

  agentRendererResult: (id: string, result?: unknown, error?: string, uncertain = false) =>
    _invoke<{ accepted: boolean }>('agent_renderer_result', { id, result, error, ...(uncertain ? { uncertain: true } : {}) }),

  agentCanvasFill: (params: Record<string, unknown>) =>
    _invoke<Record<string, unknown>>('agent_canvas_fill', params),
  agentCanvasApplyLayers: (params: Record<string, unknown>) =>
    _invoke<CanvasLayersResult>('agent_canvas_apply_layers', params),

  agentArtifactAction: (params: { session_id: string; artifact_id: string; file_index: number; action: 'preview' | 'embed' | 'review' | 'open' | 'open_in_browser' | 'save' | 'print' | 'versions' | 'restore' | 'revision_detail' | 'save_markdown' | 'save_design_adjustments' | 'save_living_ui';
    panel_id?: string; state_json?: string; markdown?: string;
    color_scheme?: 'light' | 'dark';
    adjustments?: Record<string, Record<string, string | number>>;
    request_id?: string; sha256?: string; page?: number; full_size?: boolean; printer_name?: string; copies?: number; pages?: string; duplex?: string; quality?: string; revision?: number }) =>
    runArtifactAction(params.action, () => _invoke<AgentArtifactActionResult>('agent_artifact_action', params)),

  agentDeliverablesList: () => _invoke<{ files: AgentDeliverable[] }>('agent_deliverables_list'),
  agentDeliverableReveal: (session_id: string, id: string) =>
    _invoke<{ opened: true }>('agent_deliverable_reveal', { session_id, id }),
  agentProductivityList: () => _invoke<{ sessions: AgentSessionMetrics[] }>('agent_productivity_list'),
  agentSessionBudgetSet: (id: string, spend_limit_usd: number | null) =>
    _invoke<{ ok: true }>('agent_session_budget_set', { id, spend_limit_usd }),

  agentFileInfo: (session_id: string, resources: string[]) =>
    _invoke<{ files: AgentFileInfo[] }>('agent_file_info', { session_id, resources }),

  agentFileOpenHtml: (session_id: string, resource: string) =>
    _invoke<{ opened: true }>('agent_file_open_html', { session_id, resource }),

  agentFileSave: (session_id: string, resource: string) =>
    _invoke<{ saved?: true; cancelled?: true; name?: string }>('agent_file_save', { session_id, resource }),

  agentPrintersList: (query?: {
    printer_name: string;
    duplex?: PrintDuplex;
    orientation: PrintOrientation;
    include_modes?: boolean;
    quality_for?: PrintMode;
  }) =>
    _invoke<{
      printers: { name: string; default: boolean }[];
      paper_sizes?: PrintPaper[];
      print_modes?: PrintMode[];
      qualities?: PrintQuality[];
    }>('printers_list', query),

  agentQuestionAnswer: (session_id: string, question_id: string, answers: Record<string, string>) =>
    _invoke<{ question: AgentQuestion }>('agent_question_answer', { session_id, question_id, answers }),
  agentPanelRespond: (session_id: string, panel_id: string, response: AgentPanelResponse) =>
    _invoke<{ panel: AgentPanel; message: string }>('agent_panel_respond', { session_id, panel_id, response }),
  agentPanelReply: (session_id: string, panel_id: string, response: AgentPanelResponse) =>
    _invoke<{ panel: AgentPanel }>('agent_panel_reply', { session_id, panel_id, response }),

  agentProfilesList: () => _invoke<{ profiles: AgentProfile[]; accepted_proposals?: Record<string, string> }>('agent_profiles_list'),

  agentTemplateImport: (template: unknown) => _invoke<{ profile: AgentProfile }>('agent_template_import', { template }),

  agentTemplateExport: (id: string) => _invoke<{ template: unknown }>('agent_template_export', { id }),
  agentUsageList: () => _invoke<{ rows: AgentDailyUsage[] }>('agent_usage_list'),

  agentProfileSave: (p: AgentProfileInput) =>
    _invoke<{ profile: AgentProfile }>('agent_profile_save', p),

  agentProfileOnboard: (p: Required<Pick<AgentProfile, 'id' | 'user'>> &
    Partial<Pick<AgentProfile, 'description' | 'starter'>> &
    { identity: { name: string; role: string; tone: string } }) =>
    _invoke<{ profile: AgentProfile }>('agent_profile_onboard', p),

  agentProfileDelete: (id: string) => _invoke<{ deleted: boolean }>('agent_profile_delete', { id }),

  agentMemoryConsolidations: () => _invoke<{ events: Consolidation[] }>('agent_memory_consolidations'),
  agentMemoryDecide: (id: string, decision: 'accept' | 'dismiss' | 'undo') =>
    _invoke<{ ok: boolean }>('agent_memory_decide', { id, decision }),
  agentMemoryConsulted: (session_id: string, message_id: number, edit?: ConsultedEdit) =>
    _invoke<{ items: ConsultedMemory[] }>('agent_memory_consulted', { session_id, message_id, ...(edit && { edit }) }),
  agentMemoryList: () => _invoke<{ items: AgentMemoryItem[] }>('agent_memory_list'),
  agentMemoryFeedback: (session_id: string, id?: string, action?: MemoryDecision) =>
    _invoke<{ cards: MemoryCard[] }>('agent_memory_feedback', { session_id, ...(action && { id, action }) }),
  agentMemoryShare: (id: string, version: number, profile_ids: string[]) =>
    _invoke<{ item: AgentMemoryItem }>('agent_memory_share', { id, version, profile_ids }),
  agentSkillsList: (includeReviewable = false) =>
    _invoke<{ skills: AgentSkill[]; suggestions?: SkillSuggestion[]; library: string; warnings: string[]; truncated: boolean }>(
      'agent_skills_list', { include_starters: true, include_reviewable: includeReviewable }),

  agentSkillDecide: (decision: { key: string; hash: string; action: 'approve' | 'edit' | 'dismiss'; content?: string }) =>
    _invoke<{ approved: boolean }>('agent_skill_decide', decision),

  agentSkillCreate: (p: AgentSkillCreateParams) =>
    _invoke<{ skill: AgentSkill }>('agent_skill_create', p),

  agentSkillReview: (skill_id: string) =>
    _invoke<{ review: AgentSkillReview }>('agent_skill_review', { skill_id }),

  agentPortableSkill: (skill_id: string) =>
    _invoke<{ review: AgentSkillReview }>('agent_skill_review', { skill_id, portable: true }),

  agentSkillApprove: (skill_id: string, hash: string, enabled?: boolean) =>
    _invoke<{ skill: AgentSkill; approved: boolean }>('agent_skill_approve', { skill_id, hash, enabled }),

  agentMemoryUpdate: (params: AgentMemoryEditFields & { session_id?: string; topic?: AgentMemoryBase['memory_type']; id: string; action: 'edit' | 'disable' | 'enable' | 'revert' | 'confirm' | 'discard' | 'pin' | 'unpin'; content?: string; date?: string; when?: string; version?: number }) =>
    _invoke<{ item: AgentMemoryItem }>('agent_memory_update', params),

  agentMemoryDelete: (id: string) => _invoke<{ deleted: boolean }>('agent_memory_delete', { id }),
};
