export interface AgentHandoff {
  step_id: string;
  bot: string;
  task: string;
  deliverable: string;
  status: 'pending' | 'working' | 'delivered' | 'cancelled';
  round: number;
  started: boolean;
  question?: string;
  result?: string;
  problem?: string;
  evidence?: string;
  progress?: string;
  review?: 'pending' | 'reviewed';
}

export type AgentHandoffAction = { session_id: string; step_id: string } & (
  | {
      action: 'assign';
      bot_id: string;
      deliverable: string;
      review: boolean;
      references: string[];
      reference_session_id?: string;
    }
  | { action: 'respond'; response: string; round: number }
  | { action: 'respond'; confirm: true }
  | { action: 'cancel' }
);
