import { useMemo, useState, type ClipboardEvent } from 'react';
import { AlertTriangle, ArrowLeft, Check, FileJson, Globe, Plug, Plus, Terminal, X } from 'lucide-react';
import { mcpApi } from '../../api/mcpApi';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import Input from '../ui/Input';
import Textarea from '../ui/Textarea';
import ThemedSelect from '../ui/ThemedSelect';
import {
  draftError,
  draftSecrets,
  emptyDraft,
  nameFromCommand,
  nameFromUrl,
  parseServerPaste,
  splitCommandLine,
  type KeyValue,
  type McpServerDraft,
} from './mcpServerPaste';

const LABEL = 'mb-1.5 block text-sm font-medium text-[var(--text-secondary)]';
const HINT = 'mt-1.5 text-xs text-[var(--text-muted)]';
const MONO = 'w-full font-mono !text-sm';
const ICON_BUTTON =
  'rounded-md p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]';
const BLANK_ROW: KeyValue = { key: '', value: '' };

const TRANSPORTS = [
  { value: 'http', label: 'HTTPS remoto' },
  { value: 'stdio', label: 'Proceso local (stdio)' },
];

const joinArgs = (args: string[]) => args.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg)).join(' ');
const endpointOf = (draft: McpServerDraft) =>
  draft.transport === 'http' ? draft.url : [draft.command, joinArgs(draft.args)].filter(Boolean).join(' ');
const autoName = (draft: McpServerDraft) =>
  draft.transport === 'http' ? nameFromUrl(draft.url) : draft.command ? nameFromCommand(draft.command, draft.args) : '';

function KeyValueRows({
  rows,
  kind,
  onChange,
}: {
  rows: KeyValue[];
  kind: 'http' | 'stdio';
  onChange: (rows: KeyValue[]) => void;
}) {
  const noun = kind === 'http' ? 'encabezado' : 'variable';
  const shown = rows.length ? rows : [BLANK_ROW];
  const update = (index: number, patch: Partial<KeyValue>) =>
    onChange(shown.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const last = shown[shown.length - 1];
  return (
    <div>
      <span className={LABEL}>{kind === 'http' ? 'Encabezados HTTP' : 'Variables de entorno'}</span>
      <div className="space-y-2">
        {shown.map((row, index) => (
          <div key={index} className="flex items-center gap-2">
            <Input
              value={row.key}
              onChange={(e) => update(index, { key: e.target.value })}
              placeholder={kind === 'http' ? 'Clave' : 'NOMBRE'}
              aria-label={`Clave del ${noun} ${index + 1}`}
              spellCheck={false}
              className="min-w-0 flex-1 font-mono !text-sm"
            />
            <Input
              type="password"
              value={row.value}
              onChange={(e) => update(index, { value: e.target.value })}
              placeholder="Valor"
              aria-label={`Valor del ${noun} ${index + 1}`}
              spellCheck={false}
              className="min-w-0 flex-1 font-mono !text-sm"
            />
            {(shown.length > 1 || row.key || row.value) && (
              <button
                type="button"
                onClick={() => onChange(shown.filter((_, i) => i !== index))}
                aria-label={`Quitar ${noun} ${index + 1}`}
                className={ICON_BUTTON}
              >
                <X size={14} />
              </button>
            )}
          </div>
        ))}
      </div>
      {(last.key || last.value) && (
        <button
          type="button"
          onClick={() => onChange([...shown, BLANK_ROW])}
          className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
        >
          <Plus size={12} />
          Añadir otro
        </button>
      )}
    </div>
  );
}

interface OAuthFields {
  tokenUrl: string;
  clientId: string;
  secret: string;
  scopes: string;
}

function ConnectorForm({
  draft,
  oauth,
  onChange,
  onOAuth,
}: {
  draft: McpServerDraft;
  oauth: OAuthFields;
  onChange: (draft: McpServerDraft, nameEdited?: boolean) => void;
  onOAuth: (oauth: OAuthFields) => void;
}) {
  const pasteCommand = (e: ClipboardEvent<HTMLInputElement>) => {
    const [command, ...args] = splitCommandLine(e.clipboardData.getData('text').replace(/\s*\\\r?\n\s*/g, ' '));
    if (!args.length) return;
    e.preventDefault();
    onChange({ ...draft, command, args });
  };
  return (
    <div className="space-y-4">
      <label className="block">
        <span className={LABEL}>Nombre</span>
        <Input
          value={draft.name}
          onChange={(e) => onChange({ ...draft, name: e.target.value }, true)}
          placeholder="Añadir un nombre"
          aria-label="Nombre del conector"
          autoFocus
          className="w-full"
        />
      </label>
      <div>
        <span className={LABEL}>Tipo</span>
        <ThemedSelect
          aria-label="Tipo de conector"
          value={draft.transport}
          onChange={(value) => onChange({ ...draft, transport: value as McpServerDraft['transport'], secrets: [] })}
          options={TRANSPORTS}
        />
      </div>
      {draft.transport === 'http' ? (
        <label className="block">
          <span className={LABEL}>URL del servidor</span>
          <Input
            value={draft.url}
            onChange={(e) => onChange({ ...draft, url: e.target.value.trim() })}
            placeholder="https://example.com/mcp"
            spellCheck={false}
            inputMode="url"
            aria-label="URL del servidor"
            className={MONO}
          />
        </label>
      ) : (
        <>
          <label className="block">
            <span className={LABEL}>Comando</span>
            <Input
              value={draft.command}
              onChange={(e) => onChange({ ...draft, command: e.target.value })}
              onPaste={pasteCommand}
              placeholder="npx"
              spellCheck={false}
              aria-label="Comando"
              className={MONO}
            />
          </label>
          <label className="block">
            <span className={LABEL}>Argumentos</span>
            <Input
              value={joinArgs(draft.args)}
              onChange={(e) => onChange({ ...draft, args: splitCommandLine(e.target.value) })}
              placeholder='-y paquete "ruta con espacios"'
              spellCheck={false}
              aria-label="Argumentos"
              className={MONO}
            />
          </label>
        </>
      )}
      <KeyValueRows
        rows={draft.secrets}
        kind={draft.transport}
        onChange={(secrets) => onChange({ ...draft, secrets })}
      />
      {draft.transport === 'http' && (
        <div>
          <label className="block">
            <span className={LABEL}>ID de cliente</span>
            <Input
              value={oauth.clientId}
              onChange={(e) => onOAuth({ ...oauth, clientId: e.target.value })}
              spellCheck={false}
              aria-label="ID de cliente OAuth"
              className="w-full"
            />
          </label>
          {oauth.clientId.trim() ? (
            <div className="mt-3 space-y-3 border-l-2 border-[var(--border-subtle)] pl-3">
              <label className="block">
                <span className={LABEL}>URL del token</span>
                <Input
                  value={oauth.tokenUrl}
                  onChange={(e) => onOAuth({ ...oauth, tokenUrl: e.target.value })}
                  placeholder="https://example.com/oauth/token"
                  spellCheck={false}
                  aria-label="URL del endpoint de token OAuth"
                  className={MONO}
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="min-w-0">
                  <span className={LABEL}>
                    Secreto <span className="font-normal text-[var(--text-muted)]">(opcional)</span>
                  </span>
                  <Input
                    type="password"
                    value={oauth.secret}
                    onChange={(e) => onOAuth({ ...oauth, secret: e.target.value })}
                    aria-label="Secreto de cliente OAuth"
                    className="w-full"
                  />
                </label>
                <label className="min-w-0">
                  <span className={LABEL}>
                    Scopes <span className="font-normal text-[var(--text-muted)]">(opcional)</span>
                  </span>
                  <Input
                    value={oauth.scopes}
                    onChange={(e) => onOAuth({ ...oauth, scopes: e.target.value })}
                    placeholder="read, write"
                    spellCheck={false}
                    aria-label="Scopes OAuth"
                    className="w-full"
                  />
                </label>
              </div>
              <p className="text-xs text-[var(--text-muted)]">
                Antares pide el token, lo renueva solo y guarda el secreto cifrado.
              </p>
            </div>
          ) : (
            <p className={HINT}>Opcional. Solo para servidores con OAuth (client credentials).</p>
          )}
        </div>
      )}
    </div>
  );
}

function Detected({ draft }: { draft: McpServerDraft }) {
  const Icon = draft.transport === 'http' ? Globe : Terminal;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-[var(--text-secondary)]">
      <Check size={12} className="shrink-0 text-[var(--accent-green)]" aria-hidden />
      <Icon size={12} className="shrink-0" aria-hidden />
      <span className="shrink-0">{draft.transport === 'http' ? 'Servidor remoto' : 'Proceso local'}</span>
      <span className="truncate text-[var(--text-muted)]">· {draft.name}</span>
    </span>
  );
}

export default function McpServerDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const { addToast } = useToast();
  const { confirm } = useDialog();
  const [view, setView] = useState<'form' | 'import'>('form');
  const [source, setSource] = useState('');
  const [found, setFound] = useState<McpServerDraft[]>([]);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [draft, setDraft] = useState<McpServerDraft>(emptyDraft);
  const [nameEdited, setNameEdited] = useState(false);
  const [touched, setTouched] = useState(false);
  const [oauth, setOAuth] = useState<OAuthFields>({ tokenUrl: '', clientId: '', secret: '', scopes: '' });
  const [saving, setSaving] = useState(false);

  const importing = view === 'import';
  const many = importing && found.length > 1;
  const picked = useMemo(() => found.filter((_, i) => checked.has(i)), [found, checked]);
  const oauthConfig =
    draft.transport === 'http' && oauth.tokenUrl.trim() && oauth.clientId.trim()
      ? {
          token_url: oauth.tokenUrl.trim(),
          client_id: oauth.clientId.trim(),
          ...(oauth.secret.trim() ? { client_secret: oauth.secret.trim() } : {}),
          ...(oauth.scopes.trim()
            ? {
                scopes: oauth.scopes
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean),
              }
            : {}),
        }
      : undefined;
  const oauthIncomplete =
    draft.transport === 'http' && !oauthConfig && Boolean(oauth.tokenUrl.trim() || oauth.clientId.trim());
  const formError = draftError(draft) ?? (oauthIncomplete ? 'Falta la URL del token OAuth' : null);
  const hasContent = Boolean(draft.url || draft.command);
  const targets = many ? picked : [draft];
  const local = importing
    ? found.some((server, i) => checked.has(i) && server.transport === 'stdio')
    : draft.transport === 'stdio';

  let shownError: string | null;
  if (importing) shownError = pasteError ?? (many && !picked.length ? 'Marca al menos un servidor' : null);
  else shownError = formError && (touched || hasContent) ? formError : null;

  const updateDraft = (next: McpServerDraft, editedName = false) => {
    const keepName = nameEdited || editedName;
    if (editedName) setNameEdited(Boolean(next.name.trim()));
    setDraft(keepName ? next : { ...next, name: autoName(next) });
    setTouched(true);
  };

  const applySource = (text: string) => {
    setSource(text);
    setPasteError(null);
    try {
      const servers = parseServerPaste(text);
      setFound(servers);
      setChecked(new Set(servers.map((_, i) => i)));
    } catch (err) {
      setFound([]);
      setPasteError(errorMessage(err, 'No se reconoce lo pegado'));
    }
  };

  const openImport = (text = source) => {
    setView('import');
    applySource(text);
  };

  const applyImported = () => {
    setDraft(found[0]);
    setNameEdited(true);
    setTouched(true);
    setView('form');
  };

  // Pegar un JSON en cualquier campo del formulario abre la importación con ese texto.
  const onFormPaste = (e: ClipboardEvent<HTMLFormElement>) => {
    if (importing || !(e.target instanceof HTMLInputElement)) return;
    const text = e.clipboardData.getData('text').trim();
    if (!text.startsWith('{')) return;
    e.preventDefault();
    openImport(text);
  };

  const save = async () => {
    setTouched(true);
    if (importing && !many) {
      if (found.length === 1) applyImported();
      return;
    }
    if (shownError || (!importing && formError)) return;
    if (local) {
      const ok = await confirm({
        title: 'Ejecución nativa en tu equipo',
        description:
          'Un servidor MCP stdio ejecuta el comando que declare como proceso nativo con tus permisos de usuario, ' +
          'fuera del sandbox de Antares. Sus herramientas solo se ejecutarán tras tu aprobación en cada conversación. ¿Registrar este servidor?',
        confirmLabel: targets.length > 1 ? 'Registrar servidores' : 'Registrar servidor stdio',
        type: 'confirm',
      });
      if (!ok) return;
    }
    setSaving(true);
    let added = 0;
    try {
      for (const target of targets) {
        const secrets = draftSecrets(target);
        await mcpApi.mcpServerAdd({
          name: target.name.trim(),
          transport: target.transport,
          ...(target.transport === 'http'
            ? { url: target.url.trim() }
            : { command: target.command.trim(), args: target.args }),
          ...(Object.keys(secrets).length
            ? { secrets: target.transport === 'http' ? { headers: secrets } : { env: secrets } }
            : {}),
          ...(!many && oauthConfig ? { oauth: oauthConfig } : {}),
        });
        added += 1;
      }
      addToast({
        message: added > 1 ? `${added} conectores añadidos` : `Conector ${targets[0].name.trim()} añadido`,
        type: 'success',
      });
      onAdded();
      onClose();
    } catch (err) {
      const failed = targets[added]?.name ?? '';
      addToast({ message: errorMessage(err, `No se pudo añadir ${failed || 'el conector'}`), type: 'error' });
      if (added && many) {
        // Los ya registrados salen de la lista para no repetirlos al reintentar.
        const done = new Set(targets.slice(0, added));
        const rest = found.filter((server) => !done.has(server));
        setFound(rest);
        setChecked(new Set(rest.map((_, i) => i)));
        onAdded();
      }
    } finally {
      setSaving(false);
    }
  };

  let submitLabel = 'Añadir conector';
  if (many) submitLabel = `Añadir ${picked.length} ${picked.length === 1 ? 'conector' : 'conectores'}`;
  else if (importing) submitLabel = 'Usar configuración';
  const submitDisabled = saving || (importing ? Boolean(shownError) || !found.length : Boolean(formError));

  return (
    <DialogSurface portal onClose={onClose} labelledBy="mcp-add-title" className="max-w-[32rem] p-0">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        onPaste={onFormPaste}
        className="flex max-h-[88vh] flex-col"
      >
        <div className="relative shrink-0 px-6 pb-5 pt-6 text-center">
          {importing && (
            <button
              type="button"
              onClick={() => setView('form')}
              aria-label="Volver al formulario"
              className={`absolute left-4 top-4 ${ICON_BUTTON}`}
            >
              <ArrowLeft size={18} />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className={`absolute right-4 top-4 ${ICON_BUTTON}`}
          >
            <X size={18} />
          </button>
          <span className="mx-auto flex size-10 items-center justify-center rounded-xl bg-[var(--accent-secondary)] text-[var(--bg-base)]">
            {importing ? <FileJson size={20} /> : <Plug size={20} />}
          </span>
          <h3 id="mcp-add-title" className="mt-3 text-md font-semibold text-[var(--text-primary)]">
            {importing ? 'Importar configuración' : 'Añadir un conector personalizado'}
          </h3>
          {importing && (
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              Pega el JSON de Claude, Cursor o VS Code, una URL o un comando.
            </p>
          )}
        </div>

        <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          {importing ? (
            <>
              <Textarea
                value={source}
                onChange={(e) => applySource(e.target.value)}
                placeholder={'{ "mcpServers": { … } }'}
                rows={Math.min(12, Math.max(6, source.split('\n').length + 1))}
                spellCheck={false}
                autoFocus
                aria-label="Configuración del servidor"
                aria-invalid={Boolean(pasteError) || undefined}
                className="w-full resize-none font-mono !text-sm"
              />
              <div className="mt-1.5 flex min-h-5 items-center">
                {!pasteError && found.length === 1 && <Detected draft={found[0]} />}
                {many && (
                  <span className="text-xs text-[var(--text-secondary)]">
                    {found.length} servidores en el JSON · elige cuáles añadir
                  </span>
                )}
              </div>
              {many && (
                <ul aria-label="Servidores encontrados" className="mt-2 space-y-0.5">
                  {found.map((server, index) => (
                    <li key={`${server.name}-${index}`}>
                      <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-[var(--bg-elevated)]">
                        <input
                          type="checkbox"
                          checked={checked.has(index)}
                          onChange={() =>
                            setChecked((prev) => {
                              const next = new Set(prev);
                              if (next.has(index)) next.delete(index);
                              else next.add(index);
                              return next;
                            })
                          }
                          className="size-4 accent-[var(--accent-primary)]"
                        />
                        {server.transport === 'http' ? (
                          <Globe size={14} className="shrink-0 text-[var(--text-muted)]" />
                        ) : (
                          <Terminal size={14} className="shrink-0 text-[var(--text-muted)]" />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-[var(--text-primary)]">
                            {server.name}
                          </span>
                          <span className="block truncate font-mono text-xs text-[var(--text-muted)]">
                            {endpointOf(server)}
                          </span>
                        </span>
                        {server.secrets.length > 0 && (
                          <span className="shrink-0 text-xs text-[var(--text-muted)]">
                            {server.secrets.length} {server.secrets.length === 1 ? 'secreto' : 'secretos'}
                          </span>
                        )}
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <>
              <ConnectorForm draft={draft} oauth={oauth} onChange={updateDraft} onOAuth={setOAuth} />
              <button
                type="button"
                onClick={() => openImport()}
                className="mt-5 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
              >
                <FileJson size={13} aria-hidden />
                Importar desde JSON
              </button>
            </>
          )}

          {local && (
            <p className="mt-4 flex gap-2 rounded-lg bg-[color:color-mix(in_srgb,var(--accent-yellow)_10%,transparent)] px-3 py-2 text-left text-xs leading-relaxed text-[var(--accent-yellow)]">
              <AlertTriangle size={14} className="mt-px shrink-0" aria-hidden />
              Un servidor local se ejecuta con tu usuario de Windows y puede acceder al sistema; los permisos de
              archivos de Antares no lo aíslan.
            </p>
          )}
        </div>

        <div className="flex items-center gap-3 border-t border-[var(--border-subtle)] px-6 py-4">
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            Cancelar
          </Button>
          <p
            role="alert"
            className="min-w-0 flex-1 truncate text-right text-xs text-[var(--accent-red)]"
            title={shownError ?? undefined}
          >
            {shownError}
          </p>
          <Button type="submit" size="sm" disabled={submitDisabled} pending={saving} pendingLabel="Añadiendo…">
            {submitLabel}
          </Button>
        </div>
      </form>
    </DialogSurface>
  );
}
