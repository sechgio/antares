import type { agentApi } from './agentApi';

type Request = Parameters<typeof agentApi.agentArtifactAction>[0];
type Target = Pick<Request, 'session_id' | 'artifact_id' | 'file_index'>;
type Accepts<T> = Target & T extends Request ? true : false;
type Assert<T extends true> = T;

export type ArtifactRequestChecks = [
  Assert<Accepts<{ action: 'restore'; revision: number }>>,
  Assert<Accepts<{ action: 'revision_detail' }>>,
  Assert<Accepts<{ action: 'save_markdown'; markdown: string; sha256: string }>>,
  Assert<Accepts<{ action: 'restore' }> extends false ? true : false>,
  Assert<Accepts<{ action: 'save_markdown'; sha256: string }> extends false ? true : false>,
  Assert<Accepts<{ action: 'save_design_adjustments'; sha256: string }> extends false ? true : false>,
  Assert<Accepts<{ action: 'save_living_ui' }> extends false ? true : false>,
];
