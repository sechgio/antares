import { useEffect, useId, useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import { agentApi, type AgentCredentialPass } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import Card from '../ui/Card';
import Input from '../ui/Input';

export function AgentCredentials({
  sessionId,
  passes,
  onRefresh,
}: {
  sessionId: string;
  passes: AgentCredentialPass[];
  onRefresh: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const expires = Math.min(...passes.filter((pass) => pass.expires_at > now).map((pass) => pass.expires_at));
    if (!Number.isFinite(expires)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, expires - Date.now()));
    return () => clearTimeout(timer);
  }, [passes, now]);
  return (
    <AgentCredentialsCard
      passes={passes.filter((pass) => pass.expires_at > now)}
      onSave={async (name, hosts) => {
        const { saved } = await agentApi.agentCredentialSave(sessionId, name, hosts);
        if (saved) onRefresh();
        return saved;
      }}
      onRevoke={async (id) => {
        await agentApi.agentCredentialRevoke(sessionId, id);
        onRefresh();
      }}
    />
  );
}

type Props = {
  passes: AgentCredentialPass[];
  onSave: (name: string, hosts: string[]) => Promise<boolean>;
  onRevoke: (id: string) => Promise<void>;
};

export default function AgentCredentialsCard({ passes, onSave, onRevoke }: Props) {
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'error' | 'status'; text: string }>();

  async function perform(action: () => Promise<void>, fallback: string) {
    setBusy(true);
    setNotice(undefined);
    try {
      await action();
    } catch (error) {
      setNotice({ kind: 'error', text: errorMessage(error, fallback) });
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get('name') ?? '').trim();
    const hosts = String(fields.get('hosts') ?? '')
      .split(/[,\s]+/)
      .filter(Boolean);
    if (!name || !hosts.length) return;
    void perform(async () => {
      if (await onSave(name, hosts)) {
        setOpen(false);
        setNotice({ kind: 'status', text: 'Se guardó el secreto. Puedes indicar su nombre al Bot.' });
      }
    }, 'No se pudo guardar el secreto.');
  }

  if (!open && !passes.length && !notice)
    return (
      <Button variant="ghost" size="sm" aria-expanded={false} onClick={() => setOpen(true)}>
        <KeyRound size={16} aria-hidden="true" /> Guardar secreto
      </Button>
    );

  return (
    <Card className="space-y-3 text-sm" padding="normal">
      {open ? (
        <form className="grid gap-3" aria-label="Guardar secreto" onSubmit={save}>
          <div>
            <h3 className="font-semibold text-[var(--text-primary)]">Guardar secreto</h3>
            <p className="text-[var(--text-secondary)]">Windows abrirá un diálogo para introducir la clave.</p>
          </div>
          <label htmlFor={fieldId + '-name'} className="grid gap-1">
            Nombre del secreto
            <Input id={fieldId + '-name'} name="name" required maxLength={80} placeholder="api-produccion" />
          </label>
          <label htmlFor={fieldId + '-hosts'} className="grid gap-1">
            Hosts permitidos
            <Input id={fieldId + '-hosts'} name="hosts" required placeholder="api.ejemplo.com, otro.ejemplo.com" />
          </label>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button size="sm" type="submit" disabled={busy}>
              Introducir clave en Windows
            </Button>
          </div>
        </form>
      ) : (
        <Button variant="ghost" size="sm" aria-expanded={false} onClick={() => setOpen(true)}>
          <KeyRound size={16} aria-hidden="true" /> Guardar secreto
        </Button>
      )}
      {passes.length > 0 && (
        <>
          <h3 className="font-semibold text-[var(--text-primary)]">Pases activos</h3>
          <ul className="divide-y divide-[var(--border-subtle)]">
            {passes.map((pass) => (
              <li key={pass.id} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0 break-words">
                  <p className="font-medium text-[var(--text-primary)]">
                    {pass.secret_name} · {pass.host}
                  </p>
                  <p className="text-[var(--text-secondary)]">{pass.scope}</p>
                  <p className="text-[var(--text-secondary)]">
                    Caduca a las{' '}
                    {new Date(pass.expires_at).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={busy}
                  aria-label={'Revocar pase de ' + pass.secret_name + ' para ' + pass.host}
                  onClick={() => void perform(() => onRevoke(pass.id), 'No se pudo revocar el pase.')}
                >
                  Revocar
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      {notice && (
        <p role={notice.kind === 'error' ? 'alert' : 'status'} className="text-[var(--text-secondary)]">
          {notice.text}
        </p>
      )}
    </Card>
  );
}
