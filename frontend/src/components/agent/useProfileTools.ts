import { useEffect, useMemo, useState } from 'react';
import { agentApi, type AgentProfile, type AgentToolSpec } from '../../api/agentApi';
import { useToast } from '../../hooks/useToast';
import type { AgentProfileProposal } from './AgentProfileProposalCard';
import { proposedTools } from './profileDefaults';
import { METHOD_LABELS } from './methodLabels';

export function useProfileTools(profile: AgentProfile | null, proposal?: AgentProfileProposal) {
  const { addToast } = useToast();
  const [allTools, setAllTools] = useState(profile ? profile.tools === null : !proposal);
  const [selected, setSelected] = useState<Set<string>>(new Set(profile?.tools ?? []));
  const [denied, setDenied] = useState<Set<string>>(new Set(profile?.tools_deny ?? []));
  const [tools, setTools] = useState<AgentToolSpec[]>([]);
  useEffect(() => {
    let cancelled = false;
    agentApi
      .agentToolsList()
      .then((res) => {
        if (cancelled) return;
        setTools(res.tools);
        if (proposal) setSelected(proposedTools(proposal, res.tools));
      })
      .catch(() => {
        if (!cancelled) addToast({ message: 'No se pudieron cargar las herramientas del agente.', type: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const groups = useMemo(
    () =>
      [
        { label: 'Lectura directa', items: tools.filter((t) => !t.gated && t.kind !== 'mcp') },
        { label: 'Con aprobación', items: tools.filter((t) => t.gated && t.kind !== 'mcp') },
        { label: 'MCP', items: tools.filter((t) => t.kind === 'mcp') },
      ].filter((group) => group.items.length > 0),
    [tools],
  );

  const allowed = (tool: string) => (allTools ? !denied.has(tool) : selected.has(tool));
  const setAllowed = (tool: string, on: boolean) =>
    (allTools ? setDenied : setSelected)((prev) => {
      const next = new Set(prev);
      if (on === allTools) next.delete(tool);
      else next.add(tool);
      return next;
    });
  const changeAllTools = (on: boolean) => {
    if (tools.length > 0) {
      const names = tools.map((t) => t.name);
      if (on) setDenied(new Set(names.filter((tool) => !selected.has(tool))));
      else setSelected(new Set(names.filter((tool) => !denied.has(tool))));
    }
    setAllTools(on);
  };

  const summary = allTools
    ? 'Todas salvo las bloqueadas'
    : [...selected].map((name) => METHOD_LABELS[name] ?? name).join(', ') || 'Sin herramientas';
  return { allTools, selected, denied, groups, allowed, setAllowed, changeAllTools, summary };
}
