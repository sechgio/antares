import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Hand, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { AgentApprovalRules, AgentPermissionMode, AgentFileRule } from '../../api/agentApi';
import { useAnchoredPopover } from '../../hooks/useAnchoredPopover';
import Button from '../ui/Button';
import AutonomyMap from './AutonomyMap';

const MODES = [
  { value: 'ask', label: 'Solicitar aprobación', description: 'Pregunta antes de acciones sensibles y webs', Icon: Hand },
  { value: 'auto', label: 'Aprobar por mí', description: 'Pregunta lo sensible; la web va sola', Icon: ShieldCheck },
  { value: 'full', label: 'Acceso completo', description: 'Puede ejecutar comandos sin confirmación', Icon: ShieldAlert },
] satisfies { value: AgentPermissionMode; label: string; description: string; Icon: typeof Hand }[];

function permissionSummaries(rules: AgentApprovalRules, globalRules: AgentApprovalRules) {
  const ruleCount = Object.keys(rules).length;
  const ruleSummary = ruleCount ? `${ruleCount} regla${ruleCount === 1 ? '' : 's'} por canal` : '';
  const globalRuleCount = Object.keys(globalRules).length;
  const globalRuleSummary = globalRuleCount ? `${globalRuleCount} regla${globalRuleCount === 1 ? '' : 's'} global${globalRuleCount === 1 ? '' : 'es'}` : '';
  return { ruleSummary, globalRuleSummary };
}

function nextFilePermission(value: AgentPermissionMode, fileRule: AgentApprovalRules['files']) {
  const fileAuto = fileRule === 'allow' || (value === 'full' && fileRule === undefined);
  return fileAuto || fileRule === 'deny' ? 'ask' : 'allow';
}

export default function PermissionPicker({ value, onChange, onFileRuleChange, disabled, pending, rules, globalRules }: {
  value: AgentPermissionMode;
  onChange: (mode: AgentPermissionMode) => void;
  onFileRuleChange: (rule: AgentFileRule) => void;
  disabled: boolean;
  pending: number;
  rules: AgentApprovalRules;
  globalRules: AgentApprovalRules;
}) {
  const id = useId();
  const [showMap, setShowMap] = useState(false);
  const menu = useAnchoredPopover<HTMLButtonElement, HTMLDivElement>({
    estimatedWidth: 280,
    estimatedHeight: 260,
    direction: 'up',
    maxHeightCap: 560,
  });
  const selected = MODES.find((mode) => mode.value === value) ?? MODES[1];
  const { isOpen, close, popupRef } = menu;
  const { ruleSummary, globalRuleSummary } = permissionSummaries(rules, globalRules);
  const nextFileRule = nextFilePermission(value, rules.files ?? globalRules.files);

  useEffect(() => {
    if (disabled) close();
  }, [disabled, close]);

  useEffect(() => {
    if (!isOpen) return;
    popupRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  }, [isOpen, popupRef]);

  const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      menu.triggerRef.current?.focus();
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const items = Array.from(popupRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"], [role="menuitem"]') ?? []);
      const current = items.findIndex((item) => item === document.activeElement);
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[index]?.focus();
    }
  };

  return <>
    <Button
      ref={menu.triggerRef}
      variant="none"
      size="none"
      className="agent-composer-option"
      aria-label={`Permisos: ${selected.label}${ruleSummary ? `, ${ruleSummary}` : ''}`}
      aria-description={pending > 0 ? `${pending} por aprobar` : undefined}
      aria-haspopup="menu"
      aria-expanded={isOpen}
      aria-controls={isOpen ? id : undefined}
      disabled={disabled}
      title={disabled ? 'Espera a que termine el turno para cambiar los permisos' : `${selected.description}${ruleSummary ? ` · ${ruleSummary}` : ''}${globalRuleSummary ? ` · ${globalRuleSummary}` : ''}`}
      onClick={menu.toggle}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          menu.open();
        }
      }}
    >
      <ShieldCheck size={16} aria-hidden="true" />
      <span className="agent-composer-option-name">Permisos</span>
      <span className="agent-composer-option-detail" data-warning={value === 'full' || pending > 0 || undefined} aria-hidden="true">
        {pending > 0 ? `${pending} por aprobar` : selected.label}
      </span>
      <ChevronDown size={12} className="agent-composer-option-chevron" aria-hidden="true" />
    </Button>
    {isOpen && createPortal(
      <div
        ref={popupRef}
        id={id}
        role="menu"
        aria-label="Permisos del agente"
        className="custom-scrollbar fixed z-menu-raised overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 shadow-lg"
        style={{ top: menu.position?.top ?? -9999, left: menu.position?.left ?? -9999, width: menu.position?.width ?? 280, maxHeight: menu.position?.maxHeight, visibility: menu.position ? 'visible' : 'hidden' }}
        onKeyDown={handleKey}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (next instanceof Node && !event.currentTarget.contains(next) && next !== menu.triggerRef.current) close();
        }}
      >
        <p className="px-2.5 pb-1 pt-1.5 text-sm font-medium text-[var(--text-muted)]">Permisos · esta conversación</p>
        {MODES.map(({ value: mode, label, description }) => (
          <Button
            key={mode}
            variant="none"
            size="none"
            role="menuitemradio"
            aria-checked={value === mode}
            tabIndex={value === mode ? 0 : -1}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left font-normal transition-colors hover:bg-[var(--bg-input)] focus-visible:bg-[var(--bg-input)] focus-visible:outline-none disabled:opacity-50"
            onClick={() => {
              close();
              menu.triggerRef.current?.focus();
              if (mode !== value) onChange(mode);
            }}
          >
            <span className="min-w-0 flex-1">
              <span className={`block text-base font-medium leading-relaxed ${mode === 'full' ? 'text-accent-yellow' : 'text-[var(--text-primary)]'}`}>{label}</span>
              <span className="block text-sm leading-snug text-[var(--text-muted)]">{description}</span>
            </span>
            <Check size={16} className={`shrink-0 text-[var(--accent-blue)] ${value === mode ? '' : 'invisible'}`} aria-hidden="true" />
          </Button>
        ))}
        <Button
          variant="none"
          size="none"
          role="menuitem"
          tabIndex={-1}
          className="mt-1 block w-full rounded-lg border-t border-[var(--border-subtle)] px-2.5 py-2 text-left hover:bg-[var(--bg-input)] focus-visible:bg-[var(--bg-input)] focus-visible:outline-none"
          onClick={() => {
            close();
            menu.triggerRef.current?.focus();
            onFileRuleChange(nextFileRule);
          }}
        >
          <span className="block text-base font-medium">
            {nextFileRule === 'allow' ? 'Permitir archivos en este chat' : 'Pedir aprobación para archivos'}
          </span>
          <span className="block text-sm text-[var(--text-muted)]">
            {nextFileRule === 'allow'
              ? 'Escritura y edición en ubicaciones autorizadas sin preguntar cada vez.'
              : 'Cambia la regla del canal Archivos a «Preguntar».'}
          </span>
        </Button>
        <Button
          variant="none"
          size="none"
          role="menuitem"
          aria-haspopup="dialog"
          tabIndex={-1}
          className="w-full rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-[var(--bg-input)] focus-visible:bg-[var(--bg-input)] focus-visible:outline-none"
          onClick={() => {
            close();
            menu.triggerRef.current?.focus();
            setShowMap(true);
          }}
        >
          Qué permite cada modo
        </Button>
      </div>, document.body,
    )}
    <AutonomyMap open={showMap} modes={MODES} onClose={() => setShowMap(false)} />
  </>;
}
