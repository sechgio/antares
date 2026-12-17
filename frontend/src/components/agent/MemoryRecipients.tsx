import type { AgentProfile } from '../../api/agentApi';

function groupRecipients(targets: AgentProfile[], sections: Record<string, string>) {
  const groups = new Map<string, AgentProfile[]>();
  for (const target of targets) {
    const name = sections[target.id] || '';
    const group = groups.get(name) ?? [];
    group.push(target);
    groups.set(name, group);
  }
  return Array.from(groups).sort(([a], [b]) => a.localeCompare(b, 'es'));
}

export default function MemoryRecipients({
  targets,
  sections = {},
  selected,
  onChange,
}: {
  targets: AgentProfile[];
  sections?: Record<string, string>;
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const groups = groupRecipients(targets, sections);
  const recipients = new Set(selected);
  const toggle = (members: AgentProfile[], checked: boolean) => {
    const next = new Set(recipients);
    for (const member of members) {
      if (checked) next.add(member.id);
      else next.delete(member.id);
    }
    onChange(targets.filter((target) => next.has(target.id)).map((target) => target.id));
  };
  return (
    <div className="space-y-2 py-1">
      {groups.some(([name]) => name) && (
        <p className="text-[var(--text-secondary)]">
          Cada sección de Bots forma un equipo. El acceso se guarda para los Bots marcados y no cambia al moverlos.
        </p>
      )}
      {groups.map(([name, members]) => {
        const count = members.filter((member) => recipients.has(member.id)).length;
        return (
          <div key={name} className="space-y-1">
            {name && (
              <label className="flex items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  aria-label={`Equipo ${name}`}
                  checked={count === members.length}
                  ref={(input) => {
                    if (input) input.indeterminate = count > 0 && count < members.length;
                  }}
                  onChange={(event) => toggle(members, event.target.checked)}
                />
                <span className="min-w-0 break-words">Equipo {name}</span>
                <span className="ml-auto tabular-nums">
                  {count}/{members.length}
                </span>
              </label>
            )}
            {members.map((profile) => (
              <label key={profile.id} className={`flex items-center gap-2 ${name ? 'pl-5' : ''}`}>
                <input
                  type="checkbox"
                  checked={recipients.has(profile.id)}
                  onChange={(event) => toggle([profile], event.target.checked)}
                />
                <span className="min-w-0 break-words">{profile.name}</span>
              </label>
            ))}
          </div>
        );
      })}
    </div>
  );
}
