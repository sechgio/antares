import type { AgentProfile, AgentToolCall } from '../../api/agentApi';
import Button from '../ui/Button';
import { BotAvatar } from './AgentAvatar';

export type AgentProfileProposal = Pick<AgentProfile, 'id' | 'name' | 'description' | 'instructions' | 'skill_ids'> & { tools?: string[] };

function suggestions(value: unknown) {
  return Array.isArray(value) && value.length <= 32 && value.every(item => typeof item === 'string') ? value : undefined;
}

export function readProfileProposal(call: AgentToolCall): AgentProfileProposal | null {
  if (call.name !== 'profile_propose' || call.status !== 'done' || !call.result) return null;
  try {
    const result: unknown = JSON.parse(call.result);
    if (!result || typeof result !== 'object' || !('profile_proposal' in result)) return null;
    const proposal = result.profile_proposal;
    if (!proposal || typeof proposal !== 'object') return null;
    if (
      !('id' in proposal) ||
      typeof proposal.id !== 'string' ||
      !/^[a-f0-9]{64}$/.test(proposal.id) ||
      !('name' in proposal) ||
      typeof proposal.name !== 'string' ||
      !proposal.name.trim() ||
      proposal.name.length > 60 ||
      !('description' in proposal) ||
      typeof proposal.description !== 'string' ||
      !proposal.description.trim() ||
      proposal.description.length > 200 ||
      !('instructions' in proposal) ||
      typeof proposal.instructions !== 'string' ||
      !proposal.instructions.trim() ||
      proposal.instructions.length > 16_000
    )
      return null;
    return {
      id: proposal.id,
      name: proposal.name,
      description: proposal.description,
      instructions: proposal.instructions,
      ...('tools' in proposal && { tools: suggestions(proposal.tools) }),
      ...('skill_ids' in proposal && { skill_ids: suggestions(proposal.skill_ids) }),
    };
  } catch {
    return null;
  }
}

export function AgentProfileProposalCard({
  proposal,
  acceptedId,
  profile,
  onReview,
  onOpen,
}: {
  proposal: AgentProfileProposal;
  acceptedId: string | undefined;
  profile: AgentProfile | undefined;
  onReview: (proposal: AgentProfileProposal) => void;
  onOpen: (profile: AgentProfile) => Promise<void>;
}) {
  const name = profile?.name ?? proposal.name;
  return (
    <section
      aria-label="Propuesta de agente"
      className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
    >
      <div className="flex items-start gap-3">
        <BotAvatar seed={profile?.id ?? proposal.id} mascot={profile?.mascot} color={profile?.color} name={name} size={36} />
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-base font-medium text-[var(--text-primary)]">{name}</h3>
          <p className="break-words text-base text-[var(--text-secondary)]">{proposal.description}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {acceptedId ? (
          <>
            <span className="mr-auto text-sm text-[var(--text-secondary)]">
              {profile ? 'Agente creado' : 'Agente borrado'}
            </span>
            {profile && (
              <Button size="sm" variant="secondary" onClick={() => void onOpen(profile)}>
                Abrir agente
              </Button>
            )}
          </>
        ) : (
          <Button size="sm" variant="secondary" onClick={() => onReview(proposal)}>
            Revisar y crear
          </Button>
        )}
      </div>
    </section>
  );
}
