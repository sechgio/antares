export type MemoryLayer = 'episodic' | 'semantic' | 'procedural';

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

export interface AgentMemoryBase {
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
  source: {
    kind: 'user' | 'agent';
    session_id?: string;
    message_id?: string;
    op_ids?: string[];
    artifact_ids?: string[];
    reverted_to?: number;
    edited_in?: string;
    via?: string;
    journal_ids?: string[];
    source_layer?: MemoryLayer;
    evidence_ids?: string[];
  };
  versions: {
    version: number;
    created_at: number;
    source: AgentMemoryBase['source'];
    title?: string;
    content?: string;
    when?: string;
    date?: string;
    steps?: AgentMemoryBase['steps'];
    origin_sessions?: string[];
    workstream_status?: string;
    next_step?: string;
    needs?: string;
    aliases?: string[];
  }[];
}

export type AgentMemoryItem = AgentMemoryBase &
  (
    | { kind: 'preference' | 'fact' | 'journal' | 'procedure' | 'rule' }
    | {
        kind: 'workstream';
        workstream_status: 'activo' | 'necesita_usuario' | 'pausado' | 'hecho';
        next_step: string;
        needs?: string;
      }
    | {
        kind: 'entity';
        entity_type:
          | 'persona'
          | 'obra'
          | 'ot'
          | 'nis'
          | 'organizacion'
          | 'proyecto'
          | 'cliente'
          | 'lugar'
          | 'herramienta'
          | 'otro';
        aliases: string[];
      }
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
  id: string;
  version: number;
  action: 'edit' | 'disable';
  content?: string;
  when?: string;
  next_step?: string;
  needs?: string;
};

type WorkstreamMemory = Extract<AgentMemoryItem, { kind: 'workstream' }>;
type EntityMemory = Extract<AgentMemoryItem, { kind: 'entity' }>;
export type AgentMemoryEditFields = Partial<
  Pick<WorkstreamMemory, 'workstream_status' | 'next_step' | 'needs'> & Pick<EntityMemory, 'entity_type' | 'aliases'>
>;
