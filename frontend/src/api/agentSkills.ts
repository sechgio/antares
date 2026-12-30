import type { MemoryLayer } from './agentMemory';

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
