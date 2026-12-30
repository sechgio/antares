import copy from '../../../../shared/agent-approval-copy.json';
import type { AgentApproval, MessageEdit } from '../../api/agentApi';
import { FileDiff } from './FileDiff';
import { fileChange } from './diffLines';

const field =
  'mt-1 block w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)]';

export function MessageFields({ approval }: { approval: AgentApproval }) {
  const draft = approval.context?.mail_draft;
  const fields = draft
    ? [
        ['Para', 'to', draft.to.join(', ')],
        ['Cc', 'cc', draft.cc.join(', ')],
        ['Cco', 'bcc', draft.bcc.join(', ')],
        ['Asunto', 'subject', draft.subject],
      ]
    : [['Canal de Slack', 'channel', String(approval.params.channel ?? '')]];
  return (
    <div className="space-y-2 text-sm">
      <p className="break-all">
        Remitente · {draft?.account || approval.context?.account || 'Cuenta de Slack conectada'}
      </p>
      {fields.map(([label, name, value]) => (
        <label key={name} className="block">
          {label}
          <input name={name} className={field} defaultValue={value} maxLength={name === 'subject' ? 200 : undefined} />
        </label>
      ))}
      <label className="block">
        {draft?.body_type === 'html' ? 'Cuerpo (HTML)' : 'Cuerpo'}
        <textarea
          name="body"
          rows={5}
          className={field}
          defaultValue={draft?.body ?? String(approval.params.text ?? '')}
        />
      </label>
      {draft?.attachments.map((item, index) => (
        <p key={index}>
          {item.name} · {item.size} B
        </p>
      ))}
    </div>
  );
}

export function editedMessage(form: HTMLFormElement, mail: boolean): MessageEdit | undefined {
  const changed = Array.from(form.elements).some(
    (el) => (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.value !== el.defaultValue,
  );
  if (!changed) return;
  const data = new FormData(form);
  const value = (name: string) => String(data.get(name) ?? '');
  const addresses = (name: string) =>
    value(name)
      .split(',')
      .map((address) => address.trim())
      .filter(Boolean);
  return mail
    ? {
        to: addresses('to'),
        cc: addresses('cc'),
        bcc: addresses('bcc'),
        subject: value('subject'),
        body: value('body'),
      }
    : { channel: value('channel'), text: value('body') };
}

export function FileSelection({
  approval,
  selected,
  setSelected,
}: {
  approval: AgentApproval;
  selected: string[];
  setSelected: (ids: string[]) => void;
}) {
  return (
    <fieldset className="space-y-2 text-sm">
      <legend>
        Se aplicarán los cambios en {selected.length} de {1 + (approval.batch?.length ?? 0)} archivos.
      </legend>
      {[approval, ...(approval.batch ?? [])].map(({ call_id, resources, params, risk, risk_reason, undo_possible }) => {
        const change = fileChange(approval.method, params);
        return (
          <div key={call_id} className="space-y-1">
            <label className="flex items-start gap-2 break-all">
              <input
                type="checkbox"
                checked={selected.includes(call_id)}
                onChange={(event) =>
                  setSelected(event.target.checked ? [...selected, call_id] : selected.filter((id) => id !== call_id))
                }
              />
              {resources?.[0]?.path ?? String(params.path)}
            </label>
            <p className="text-xs text-[var(--text-secondary)]">
              {risk ? 'Riesgo ' + copy.risk[risk] : copy.unknownRisk}
              {risk_reason && ' · ' + risk_reason}
              {' · '}
              {undo_possible ? copy.undo : copy.noUndo}
            </p>
            {change ? <FileDiff change={change} className="max-h-36" /> : <pre>{JSON.stringify(params, null, 2)}</pre>}
          </div>
        );
      })}
    </fieldset>
  );
}
