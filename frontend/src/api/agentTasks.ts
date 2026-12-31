import type { AgentApprovalSource, AgentChannel } from './agentApi';

export type AgentTaskStatus =
  | 'pending'
  | 'delivering'
  | 'delivered'
  | 'cancelled'
  | 'uncertain'
  | 'needs_input'
  | 'blocked'
  | 'to_verify';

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

export type AgentTaskResultTrigger = {
  type: 'task_completed' | 'task_result_new' | 'task_result_verified';
  task_id: string;
};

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
  procedure_trial?: {
    id: string;
    version: number;
    title: string;
    field_report?: { folder: string };
    routine_sample?: true;
  };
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

export interface AgentImageArtifact extends Omit<
  AgentDocumentArtifact,
  'kind' | 'files' | 'template_id' | 'template_revision'
> {
  kind: 'image';
  family: 'image';
  files: (Omit<AgentDocumentArtifact['files'][number], 'pages'> & { title: string; width: number; height: number })[];
}
export interface AgentPageArtifact extends Omit<AgentDocumentArtifact, 'kind' | 'files'> {
  living_snapshot?: boolean;
  kind: 'page';
  title: string;
  files: Omit<AgentDocumentArtifact['files'][number], 'pages'>[];
}

export type AgentArtifact = AgentDocumentArtifact | AgentPageArtifact | AgentImageArtifact;
