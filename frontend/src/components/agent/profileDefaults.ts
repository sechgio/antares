import type { AgentModelRef, AgentProfile, AgentToolSpec } from '../../api/agentApi';
import type { AgentProfileProposal } from './AgentProfileProposalCard';

export function canDeleteProfile(profile: AgentProfile | null): profile is AgentProfile {
  return Boolean(profile && !profile.primary && profile.id !== 'antares-personal');
}

export function chatModel(profile: AgentProfile | undefined, workspace: AgentModelRef, override?: AgentModelRef) {
  return override ?? profile?.model ?? workspace;
}

export function proposedTools(proposal: AgentProfileProposal, tools: AgentToolSpec[]) {
  const purpose = [proposal.name, proposal.description, proposal.instructions].join(' ');
  const names = new Set(['skills_list', 'skills_read', 'task_report', 'ask_user']);
  if (/archivo|document|informe|reporte|excel|pdf|word|carpeta|datos|file|report|folder|sheet/i.test(purpose))
    for (const name of ['fs_list', 'fs_read', 'fs_search', 'file_read']) names.add(name);
  if (/web|internet|fuentes|sources|investiga|research/i.test(purpose))
    for (const name of ['web_open', 'web_read', 'web_text', 'web_find']) names.add(name);
  if (proposal.tools) {
    for (const name of proposal.tools) {
      if (/^(fs_list|fs_read|fs_search|file_read|web_open|web_read|web_text|web_find|canvas_list)$/.test(name))
        names.add(name);
    }
  }
  return new Set(
    tools.filter((tool) => tool.kind !== 'mcp' && !tool.gated && names.has(tool.name)).map((tool) => tool.name),
  );
}
