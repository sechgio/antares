import type { MailDraftPreview } from '../../api/agentApi';
import CopyButton from './CopyButton';
export function prettyJson(text: string): string {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === 'string') return value;
    return JSON.stringify(value, null, 2).replace(/(?<!\\)((?:\\\\)*)\\n/g, '$1\n');
  } catch {
    return text;
  }
}

export function errorText(text: string): string {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === 'object' && 'error' in value && typeof value.error === 'string') {
      const details = Object.entries(value)
        .filter(([key]) => key !== 'error')
        .map(([key, item]) => `${key}: ${typeof item === 'string' ? item : JSON.stringify(item)}`);
      return [value.error, details.join('\n')].filter(Boolean).join('\n\n');
    }
  } catch {
    return text;
  }
  return prettyJson(text);
}

export function ToolCode({ label, children, tone }: { label: string; children: string; tone?: 'error' }) {
  return (
    <div className="group/code">
      <div className="mb-1 flex items-center justify-between text-xs font-medium text-[var(--text-muted)]">
        {label}
        <CopyButton text={children} label={`Copiar ${label.toLowerCase()}`} className="group-hover/code:opacity-100" />
      </div>
      <pre
        className={`max-h-64 overflow-auto whitespace-pre-wrap rounded-lg px-3 py-2 ${
          tone === 'error'
            ? 'bg-[color:color-mix(in_srgb,var(--accent-red)_9%,transparent)] break-words font-sans text-sm leading-relaxed text-[var(--accent-red)]'
            : 'agent-terminal break-all font-mono text-xs leading-relaxed text-[var(--text-secondary)]'
        }`}
      >
        {children}
      </pre>
    </div>
  );
}

export function SkillOutput({ method, result }: { method: string; result: string }) {
  const fallback = <ToolCode label="Salida">{prettyJson(result)}</ToolCode>;
  let data: unknown;
  try {
    data = JSON.parse(result);
  } catch {
    return fallback;
  }
  if (!data || typeof data !== 'object' || 'error' in data) return fallback;
  const original = (
    <details>
      <summary className="cursor-pointer text-sm text-[var(--text-secondary)]">Datos originales</summary>
      <ToolCode label="JSON">{result}</ToolCode>
    </details>
  );
  const notice = 'notice' in data && typeof data.notice === 'string' ? data.notice : null;
  if (
    method === 'skills_list' &&
    'skills' in data &&
    Array.isArray(data.skills) &&
    'total' in data &&
    typeof data.total === 'number' &&
    'truncated' in data &&
    typeof data.truncated === 'boolean' &&
    'library' in data &&
    typeof data.library === 'string' &&
    'warnings' in data &&
    Array.isArray(data.warnings)
  ) {
    const skills = data.skills.map((skill: unknown) => {
      if (
        !skill ||
        typeof skill !== 'object' ||
        !('id' in skill) ||
        typeof skill.id !== 'string' ||
        !('name' in skill) ||
        typeof skill.name !== 'string' ||
        !('description' in skill) ||
        typeof skill.description !== 'string' ||
        !('location' in skill) ||
        typeof skill.location !== 'string'
      )
        return null;
      return { id: skill.id, name: skill.name, description: skill.description, location: skill.location };
    });
    const warnings: unknown[] = data.warnings;
    if (!skills.every((skill) => skill !== null) || !warnings.every((warning) => typeof warning === 'string'))
      return fallback;
    return (
      <div className="space-y-2 text-sm leading-relaxed text-[var(--text-secondary)]">
        <p className="font-medium">
          {skills.length} de {data.total} skills{data.truncated ? ' · catálogo parcial' : ''}
        </p>
        {skills.length === 0 ? (
          <p>No se encontraron skills en los recursos autorizados.</p>
        ) : (
          <ul className="space-y-2">
            {skills.map((skill) => (
              <li key={skill.id} className="break-words">
                <p className="font-medium text-[var(--text-primary)]">{skill.name}</p>
                <p>{skill.description}</p>
                <p className="break-all font-mono text-xs">{skill.location}</p>
              </li>
            ))}
          </ul>
        )}
        <p className="break-all">Biblioteca local: {data.library}</p>
        {warnings.map((warning, index) => (
          <p key={index} className="break-words">
            {warning}
          </p>
        ))}
        {notice && <p className="break-words">{notice}</p>}
        {original}
      </div>
    );
  }
  if (
    method === 'skills_read' &&
    'name' in data &&
    typeof data.name === 'string' &&
    'file_path' in data &&
    typeof data.file_path === 'string' &&
    'content' in data &&
    typeof data.content === 'string' &&
    'offset' in data &&
    typeof data.offset === 'number' &&
    'total_chars' in data &&
    typeof data.total_chars === 'number' &&
    'next_offset' in data &&
    (data.next_offset === null || typeof data.next_offset === 'number')
  ) {
    return (
      <div className="space-y-2 text-sm leading-relaxed text-[var(--text-secondary)]">
        <p className="break-words font-medium text-[var(--text-primary)]">{data.name}</p>
        <p className="break-all font-mono text-xs">{data.file_path}</p>
        <p>
          Desde el carácter {data.offset} de {data.total_chars}
        </p>
        <ToolCode label="Contenido">{data.content}</ToolCode>
        <p>
          {data.next_offset === null
            ? `Fin del archivo · ${data.total_chars} caracteres en total`
            : `Lectura parcial · siguiente offset: ${data.next_offset}`}
        </p>
        {notice && <p className="break-words">{notice}</p>}
        {original}
      </div>
    );
  }
  return fallback;
}

export function mailDraft(result?: string | null): MailDraftPreview | undefined {
  if (!result) return undefined;
  try {
    const data: { mail_draft?: Partial<MailDraftPreview> } = JSON.parse(result);
    const draft = data?.mail_draft;
    if (
      !draft ||
      typeof draft.draft_id !== 'string' ||
      (draft.provider !== 'gmail' && draft.provider !== 'outlook') ||
      typeof draft.account !== 'string' ||
      typeof draft.subject !== 'string' ||
      typeof draft.body !== 'string' ||
      (draft.body_type !== 'text' && draft.body_type !== 'html') ||
      typeof draft.sha256 !== 'string' ||
      !Array.isArray(draft.to) ||
      !Array.isArray(draft.cc) ||
      !Array.isArray(draft.bcc) ||
      ![...draft.to, ...draft.cc, ...draft.bcc].every((address) => typeof address === 'string') ||
      !Array.isArray(draft.attachments) ||
      !draft.attachments.every(
        (file) =>
          file &&
          typeof file.name === 'string' &&
          typeof file.type === 'string' &&
          typeof file.size === 'number' &&
          typeof file.sha256 === 'string',
      )
    )
      return undefined;
    return {
      ...draft,
      draft_id: draft.draft_id,
      provider: draft.provider,
      account: draft.account,
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject,
      body: draft.body,
      body_type: draft.body_type,
      attachments: draft.attachments,
      sha256: draft.sha256,
    };
  } catch {
    return undefined;
  }
}

export function MailDraftContent({ draft }: { draft: MailDraftPreview }) {
  const facts = [
    ['Cuenta', draft.account],
    ['Para', draft.to.join(', ')],
    ['Cc', draft.cc.join(', ')],
    ['Cco', draft.bcc.join(', ')],
    ['Asunto', draft.subject || '(Sin asunto)'],
  ];
  return (
    <div className="space-y-2 text-sm text-[var(--text-secondary)]">
      <dl className="space-y-1 break-words">
        {facts
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div key={label}>
              <dt className="inline font-medium">{label}</dt>
              {' · '}
              <dd className="inline">{value}</dd>
            </div>
          ))}
      </dl>
      <ToolCode label={draft.body_type === 'html' ? 'Cuerpo (HTML)' : 'Cuerpo'}>{draft.body}</ToolCode>
      <p className="font-medium">Adjuntos</p>
      {draft.attachments.length ? (
        <ul className="space-y-1">
          {draft.attachments.map((file, index) => (
            <li key={index} className="break-words">
              {file.name} · {file.size} B <code className="block break-all">{file.sha256}</code>
            </li>
          ))}
        </ul>
      ) : (
        <p>Ninguno</p>
      )}
      <p className="break-all">
        SHA-256 <code>{draft.sha256}</code>
      </p>
    </div>
  );
}
