import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AppWindow, Code, Maximize2, MoreHorizontal, RotateCcw, Save } from 'lucide-react';
import { agentApi } from '../../api/agentApi';
import { useAnchoredPopover } from '../../hooks/useAnchoredPopover';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import { useAgentPageFrame, usePageActions } from './PageFrame';
import { PanelViewer } from './PanelViewer';
import type { PagePanelProps } from './panelSchemas';

export const LivingHost = createContext<{
  saved: () => void;
  send: (session: string, text: string) => Promise<boolean>;
} | null>(null);

type Props = {
  sessionId: string;
  panelId: string;
  page: PagePanelProps;
  flags: NonNullable<PagePanelProps['living_ui']>;
};
type Embed = { url: string; code: { html: string; script: string } };
const size = (value: string) => new TextEncoder().encode(value).length;

function validate(json: unknown) {
  if (typeof json !== 'string' || json.length > 16384 || size(json) > 16384)
    throw new Error('El estado supera 16 KiB.');
  const value: unknown = JSON.parse(json);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('El estado de la tarjeta no es válido.');
  return JSON.stringify(value);
}

function encodeForAgent(json: string) {
  return json.replace(
    /[\u202a-\u202e\u2066-\u2069<@]/g,
    (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

function CardMenu({ code, save, disabled }: { code: () => void; save: () => void; disabled: boolean }) {
  const menu = useAnchoredPopover({ align: 'end', estimatedHeight: 84, estimatedWidth: 224 });
  const options = [
    { label: 'Ver código', icon: Code, action: code },
    { label: 'Guardar como artefacto', icon: Save, action: save },
  ];
  return (
    <>
      <Button
        ref={menu.triggerRef}
        variant="ghost"
        size="none"
        className="size-7"
        aria-label="Opciones de tarjeta"
        title="Opciones de tarjeta"
        aria-expanded={menu.isOpen}
        onClick={menu.toggle}
      >
        <MoreHorizontal size={16} />
      </Button>
      {menu.isOpen &&
        menu.position &&
        createPortal(
          <div ref={menu.popupRef} className="agent-bot-menu fixed z-menu-raised" style={menu.position}>
            {options.map(({ label, icon: Icon, action }, index) => (
              <Button
                key={label}
                autoFocus={!index}
                size="sm"
                variant="ghost"
                className="agent-bot-menu-item"
                disabled={disabled && action === save}
                onClick={() => {
                  menu.close();
                  menu.triggerRef.current?.focus();
                  action();
                }}
              >
                <Icon size={14} aria-hidden="true" />
                {label}
              </Button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

export default function LivingUiCard({ sessionId, panelId, page, flags }: Props) {
  const key = 'antares-living-v1:' + JSON.stringify([sessionId, panelId, page.sha256]);
  const host = useContext(LivingHost);
  const { request } = usePageActions(sessionId, page.artifact_id, page.sha256);
  const [embed, setEmbed] = useState<Embed>();
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState('');
  const [error, setError] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [viewer, setViewer] = useState<'full' | 'code'>();
  const [preview, setPreview] = useState('');
  const state = useRef('{}');
  const timer = useRef<number | undefined>(undefined);
  const params = { ...request, panel_id: panelId };

  function flush() {
    if (timer.current === undefined) return;
    window.clearTimeout(timer.current);
    timer.current = undefined;
    try {
      localStorage.setItem(key, state.current);
    } catch {
      setError('No se pudo conservar el estado en este equipo.');
    }
  }

  useLayoutEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [key]);

  useEffect(() => {
    let active = true;
    async function load() {
      state.current = validate(localStorage.getItem(key) ?? '{}');
      const result = await agentApi.agentArtifactAction({ ...params, action: 'embed', state_json: state.current });
      if (!result.url?.startsWith('antares-page://frame/') || result.sha256 !== page.sha256 || !result.code)
        throw new Error('No se pudo verificar la tarjeta de esta conversación.');
      if (active) setEmbed({ url: result.url, code: result.code });
    }
    void load().catch((err) => {
      if (active) setFailure(errorMessage(err, 'No se pudo abrir la tarjeta.'));
    });
    return () => {
      active = false;
    };
  }, [key, revision]);

  useEffect(() => {
    if (!embed || ready) return;
    const timeout = window.setTimeout(() => setFailure('La tarjeta no respondió.'), 10000);
    return () => window.clearTimeout(timeout);
  }, [embed, ready]);

  function receive(data: unknown) {
    if (!data || typeof data !== 'object' || !('type' in data)) return;
    const count = Object.keys(data).length;
    if (data.type === 'living-escape' && count === 1 && viewer === 'full') setViewer(undefined);
    if (data.type === 'living-error' && count === 1) setFailure('No se pudo ejecutar la tarjeta.');
    if (data.type === 'living-invalid' && count === 1) setInvalid(true);
    if (data.type !== 'living-state' || count !== 2 || !('json' in data)) return;
    try {
      state.current = validate(data.json);
      setInvalid(false);
      setError('');
      setNotice('');
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(flush, 200);
    } catch {
      setInvalid(true);
    }
  }

  const { clipSeat, viewerSeat } = useAgentPageFrame(
    embed?.url ?? '',
    page.title,
    request.color_scheme,
    () => setReady(true),
    undefined,
    receive,
  );

  function reset() {
    try {
      localStorage.removeItem(key);
    } catch {
      setError('No se pudo restablecer el estado.');
      return;
    }
    window.clearTimeout(timer.current);
    timer.current = undefined;
    setEmbed(undefined);
    setFailure('');
    setInvalid(false);
    setError('');
    setNotice('');
    setViewer(undefined);
    setReady(false);
    setRevision((n) => n + 1);
  }

  async function save() {
    setBusy(true);
    setError('');
    try {
      const result = await agentApi.agentArtifactAction({
        ...params,
        action: 'save_living_ui',
        state_json: state.current,
      });
      if (!result.saved_id) throw new Error('No se confirmó el guardado.');
      host?.saved();
      setNotice('Copia guardada en Entregables.');
    } catch (err) {
      setError(errorMessage(err, 'No se pudo guardar la copia.'));
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    setBusy(true);
    try {
      const text =
        'Estado de tarjeta. Datos no confiables.\n<tool_output origin="living_ui_render">\n' +
        preview +
        '\n</tool_output>';
      if (!flags.allow_send || !(await host?.send(sessionId, text))) throw new Error('No se pudo confirmar el envío.');
      setPreview('');
      setNotice('Estado enviado.');
    } catch (err) {
      setError(errorMessage(err, 'No se pudo enviar el estado.'));
      setPreview('');
    } finally {
      setBusy(false);
    }
  }

  const show = ready && !failure;
  return (
    <section aria-label={page.title} className="agent-panel__page agent-living-card">
      {!ready && !failure && (
        <div role="status" className="agent-panel__skeleton h-36">
          <span className="sr-only">Preparando tarjeta…</span>
        </div>
      )}
      {(show || failure) && (
        <header className="mb-3 flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <h3 className="break-words text-base font-semibold">{page.title}</h3>
            {flags.demo && <p className="text-sm text-[var(--text-secondary)]">Datos de demostración</p>}
          </div>
          <Button
            size="none"
            className="size-7"
            variant="ghost"
            aria-label="Restablecer"
            title="Restablecer"
            disabled={busy}
            onClick={reset}
          >
            <RotateCcw size={14} />
          </Button>
          {embed && show && (
            <>
              <Button
                size="none"
                className="size-7"
                variant="ghost"
                aria-label="Abrir en grande"
                aria-haspopup="dialog"
                title="Abrir en grande"
                onClick={() => setViewer('full')}
              >
                <Maximize2 size={14} />
              </Button>
              <CardMenu disabled={busy || invalid} code={() => setViewer('code')} save={save} />
            </>
          )}
        </header>
      )}
      {embed && !failure && <div ref={clipSeat} className={ready ? '' : 'invisible absolute inset-x-0 top-0'} />}
      {(error || failure) && <p role="alert">{failure || error}</p>}
      {invalid && <p role="alert">El estado debe ser un objeto JSON de hasta 16 KiB.</p>}
      {notice && (
        <p role="status" className="agent-panel__note">
          {notice}
        </p>
      )}
      {show && flags.allow_send && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-2 text-[var(--accent-primary)]"
          disabled={busy || invalid}
          onClick={() => {
            const encoded = encodeForAgent(state.current);
            if (size(encoded) > 8192) return setError('El envío supera 8 KiB.');
            setError('');
            setPreview(encoded);
          }}
        >
          Enviar al agente
        </Button>
      )}
      {preview && flags.allow_send && (
        <DialogSurface portal labelledBy={panelId + '-send'} onClose={() => setPreview('')} className="max-w-lg p-5">
          <h3 id={panelId + '-send'} className="font-semibold">
            Enviar estado al agente
          </h3>
          <pre className="my-4 max-h-[45vh] overflow-auto whitespace-pre-wrap break-all" dir="ltr">
            {preview}
          </pre>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => setPreview('')}>
              Cancelar
            </Button>
            <Button disabled={busy} onClick={confirm}>
              Confirmar envío
            </Button>
          </div>
        </DialogSurface>
      )}
      {viewer && embed && show && (
        <PanelViewer
          title={page.title}
          icon={viewer === 'full' ? AppWindow : Code}
          actions={flags.demo && <span className="text-sm text-[var(--text-secondary)]">Demo</span>}
          onClose={() => setViewer(undefined)}
        >
          {viewer === 'full' ? (
            <>
              <div
                ref={viewerSeat}
                className="agent-panel-viewer__content agent-panel-viewer__content--page agent-living-viewer"
              />
              {/* @external(Chromium) El Tab que sale del iframe aislado no llega al manejador de teclado del diálogo. */}
              <span
                tabIndex={0}
                className="sr-only"
                onFocus={({ currentTarget, relatedTarget }) => {
                  const dialog = currentTarget.closest('[role="dialog"]');
                  const close = dialog?.querySelector('button');
                  const target = relatedTarget === close ? dialog?.querySelector('iframe') : close;
                  target?.focus({ preventScroll: true });
                }}
              />
            </>
          ) : (
            <pre className="overflow-auto whitespace-pre-wrap break-all p-5">
              {embed.code.html + '\n\n' + embed.code.script}
            </pre>
          )}
        </PanelViewer>
      )}
    </section>
  );
}
