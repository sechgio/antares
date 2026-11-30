import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { agentApi, type AgentToolSpec } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import { useAnchoredPopover } from '../../hooks/useAnchoredPopover';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { SegmentedControl } from '../ui/SegmentedControl';
import { METHOD_LABELS } from './methodLabels';
import { ToolGroup } from './AgentTimeline';

export function useAgentTools({
  sessionId,
  addToast,
}: {
  sessionId: string;
  addToast: ReturnType<typeof useToast>['addToast'];
}) {
  const [tools, setTools] = useState<AgentToolSpec[]>([]);
  const [toolsBusy, setToolsBusy] = useState(false);
  const toolsVersionRef = useRef(0);

  const [toolsQuery, setToolsQuery] = useState('');
  const [toolsFilter, setToolsFilter] = useState<'all' | 'skills' | 'mcp'>('all');
  const toolsSearchRef = useRef<HTMLInputElement | null>(null);

  const toolsMenu = useAnchoredPopover<HTMLButtonElement, HTMLDivElement>({
    align: 'end',
    estimatedWidth: 360,
    estimatedHeight: 400,
    maxHeightCap: 480,
    stopEscapePropagation: true,
  });
  const toolsVisible = toolsMenu.isOpen && toolsMenu.position !== null;

  useEffect(() => {
    if (!toolsVisible) return;
    const frame = window.requestAnimationFrame(() => toolsSearchRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(frame);
      if (document.activeElement === document.body) toolsMenu.triggerRef.current?.focus();
    };
  }, [toolsVisible, toolsMenu.triggerRef]);

  useEffect(() => {
    const version = ++toolsVersionRef.current;
    let cancelled = false;
    setTools([]);
    setToolsBusy(true);
    setToolsQuery('');
    setToolsFilter('all');
    void agentApi
      .agentToolsList(sessionId || undefined)
      .then((res) => {
        if (!cancelled && version === toolsVersionRef.current) setTools(res.tools);
      })
      .catch((err) => {
        if (!cancelled && sessionId)
          addToast({ message: errorMessage(err, 'No se pudieron cargar las herramientas'), type: 'error' });
      })
      .finally(() => {
        if (!cancelled && version === toolsVersionRef.current) setToolsBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, addToast]);

  const filteredTools = useMemo(() => {
    const query = toolsQuery.trim().toLocaleLowerCase('es');
    return tools.filter(
      (tool) =>
        (toolsFilter === 'all' || (toolsFilter === 'skills' ? tool.name.startsWith('skills_') : tool.kind === 'mcp')) &&
        `${METHOD_LABELS[tool.name] ?? ''} ${tool.name} ${tool.module ?? ''}`.toLocaleLowerCase('es').includes(query),
    );
  }, [tools, toolsQuery, toolsFilter]);
  const toolGroups = useMemo(
    () => ({
      direct: filteredTools.filter((t) => !t.gated && t.kind !== 'mcp').map((t) => t.name),
      gated: filteredTools.filter((t) => t.gated && t.kind !== 'mcp').map((t) => t.name),
      mcp: filteredTools.filter((t) => t.kind === 'mcp').map((t) => t.name),
    }),
    [filteredTools],
  );
  const enabledNames = new Set(tools.filter((tool) => tool.enabled !== false).map((tool) => tool.name));
  const toolCount = enabledNames.size;
  const saveTools = async (names: string[] | null) => {
    if (!sessionId || toolsBusy) return;
    const version = toolsVersionRef.current;
    setToolsBusy(true);
    try {
      const res = await agentApi.agentToolsSet(sessionId, names);
      if (version === toolsVersionRef.current) setTools(res.tools);
    } catch (err) {
      if (version === toolsVersionRef.current)
        addToast({ message: errorMessage(err, 'No se pudo guardar la selección de herramientas'), type: 'error' });
    } finally {
      if (version === toolsVersionRef.current) setToolsBusy(false);
    }
  };
  const toggleTool = (name: string, enabled: boolean) => {
    const names = new Set(enabledNames);
    if (enabled) names.add(name);
    else names.delete(name);
    void saveTools([...names]);
  };
  return {
    toolsMenu,
    toolsBusy,
    toolCount,
    tools,
    toolsSearchRef,
    toolsQuery,
    setToolsQuery,
    toolsFilter,
    setToolsFilter,
    toolGroups,
    enabledNames,
    toggleTool,
    filteredTools,
    saveTools,
  };
}

export function AgentToolsPopover({
  agentTools,
  sessionId,
}: {
  agentTools: ReturnType<typeof useAgentTools>;
  sessionId: string;
}) {
  const {
    toolsMenu,
    toolsBusy,
    toolCount,
    tools,
    toolsSearchRef,
    toolsQuery,
    setToolsQuery,
    toolsFilter,
    setToolsFilter,
    toolGroups,
    enabledNames,
    toggleTool,
    filteredTools,
    saveTools,
  } = agentTools;
  return (
    <>
      {toolsMenu.isOpen &&
        createPortal(
          <div
            ref={toolsMenu.popupRef}
            role="dialog"
            aria-label="Herramientas del agente"
            className="fixed z-[300] flex flex-col gap-2 rounded-2xl border border-[var(--border-medium)] bg-[var(--bg-elevated)] p-3 shadow-[0_16px_40px_rgba(0,0,0,0.22),0_2px_6px_rgba(0,0,0,0.08)]"
            style={{
              top: toolsMenu.position?.top ?? -9999,
              left: toolsMenu.position?.left ?? -9999,
              width: toolsMenu.position?.width ?? 360,
              maxHeight: toolsMenu.position?.maxHeight ?? 480,
              visibility: toolsMenu.position ? 'visible' : 'hidden',
            }}
          >
            <div className="flex shrink-0 items-start justify-between gap-2">
              <div>
                <h2 className="text-[13px] font-medium text-[var(--text-primary)]">Herramientas del agente</h2>
                <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  {toolsBusy ? 'Actualizando herramientas…' : `${toolCount} de ${tools.length} habilitadas`}
                </p>
              </div>
              <Button
                variant="ghost"
                size="none"
                className="flex size-6 items-center justify-center"
                aria-label="Cerrar herramientas"
                onClick={toolsMenu.close}
              >
                <X size={13} />
              </Button>
            </div>
            <div className="relative shrink-0">
              <Input
                ref={toolsSearchRef}
                value={toolsQuery}
                onChange={(event) => setToolsQuery(event.target.value)}
                style={{ transitionProperty: 'background-color, border-color, box-shadow, color' }}
                aria-label="Buscar herramientas"
                placeholder="Buscar por nombre o módulo…"
                className="w-full pr-8 text-[12px]"
              />
              {toolsQuery && (
                <Button
                  variant="ghost"
                  size="none"
                  className="absolute right-2 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center"
                  aria-label="Limpiar búsqueda de herramientas"
                  onClick={() => {
                    setToolsQuery('');
                    toolsSearchRef.current?.focus();
                  }}
                >
                  <X size={12} />
                </Button>
              )}
            </div>
            <SegmentedControl
              value={toolsFilter}
              onChange={setToolsFilter}
              aria-label="Filtrar herramientas"
              className="flex shrink-0 gap-1 [&>button]:flex-none [&>button]:px-2.5 [&>button]:text-[12px] [&>button[aria-pressed=false]]:text-[var(--text-secondary)] [&>button[aria-pressed=true]]:bg-[var(--bg-input)] [&>button[aria-pressed=true]]:shadow-none [&>button[aria-pressed=true]]:ring-0"
              options={[
                { value: 'all', label: 'Todas' },
                { value: 'skills', label: 'Skills' },
                { value: 'mcp', label: 'MCP' },
              ]}
            />
            {toolsFilter === 'skills' && (
              <p className="shrink-0 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                Elige una carpeta de trabajo con SKILL.md y pide al agente que busque una skill. Estas opciones
                habilitan sus herramientas de lectura, no instalan skills.
              </p>
            )}
            <div className="custom-scrollbar -mx-1.5 min-h-0 overflow-y-auto px-1.5">
              <ToolGroup
                label="Uso general"
                names={toolGroups.direct}
                enabledNames={enabledNames}
                onToggle={toggleTool}
                disabled={!sessionId || toolsBusy}
                expanded={!!toolsQuery.trim() || toolsFilter !== 'all'}
              />
              <ToolGroup
                label="Acciones sensibles"
                names={toolGroups.gated}
                enabledNames={enabledNames}
                onToggle={toggleTool}
                disabled={!sessionId || toolsBusy}
                expanded={!!toolsQuery.trim() || toolsFilter !== 'all'}
              />
              <ToolGroup
                label="MCP"
                names={toolGroups.mcp}
                enabledNames={enabledNames}
                onToggle={toggleTool}
                disabled={!sessionId || toolsBusy}
                expanded={!!toolsQuery.trim() || toolsFilter !== 'all'}
              />
              {tools.length > 0 && filteredTools.length === 0 && (
                <p className="py-2 text-[12px] text-[var(--text-secondary)]">
                  {toolsQuery.trim()
                    ? 'No hay coincidencias. Prueba otro nombre o módulo.'
                    : toolsFilter === 'skills'
                      ? 'No hay herramientas de skills disponibles.'
                      : 'No hay herramientas MCP disponibles.'}
                </p>
              )}
              {tools.length === 0 && (
                <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  {toolsBusy ? 'Cargando herramientas…' : 'No hay herramientas disponibles.'}
                </p>
              )}
            </div>
            <Button variant="ghost" size="sm" disabled={!sessionId || toolsBusy} onClick={() => void saveTools(null)}>
              Restablecer herramientas
            </Button>
            <p className="shrink-0 text-[11px] leading-relaxed text-[var(--text-muted)]">
              {sessionId
                ? 'La selección se guarda para esta conversación. Las acciones siguen el modo de permisos elegido.'
                : 'Selecciona una conversación para configurar sus herramientas.'}
            </p>
          </div>,
          document.body,
        )}
    </>
  );
}
