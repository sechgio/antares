import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Hand, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { AgentApprovalRules, AgentPermissionMode, AgentFileRule } from '../../api/agentApi';
import Button from '../ui/Button';
import ToolPermissions, { type ToolPermissionProps } from './ToolPermissions';
import AutonomyMap from './AutonomyMap';
import { MENU_CHECK, MENU_ROW, usePickerPopover } from './composerMenu';

const MODES = [
  { value: 'ask', label: 'Solicitar aprobación', description: 'Pregunta antes de acciones sensibles y webs', Icon: Hand },
  { value: 'auto', label: 'Aprobar por mí', description: 'Pregunta lo sensible; la web va sola', Icon: ShieldCheck },
  { value: 'full', label: 'Acceso completo', description: 'El terminal y otras acciones protegidas siempre piden aprobación', Icon: ShieldAlert },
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

export default function PermissionPicker({ toolPermissions, value, onChange, onFileRuleChange, disabled, pending, rules, globalRules }: {
  toolPermissions?: ToolPermissionProps;
  value: AgentPermissionMode;
  onChange: (mode: AgentPermissionMode) => void;
  onFileRuleChange: (rule: AgentFileRule) => void;
  disabled: boolean;
  pending: number;
  rules: AgentApprovalRules;
  globalRules: AgentApprovalRules;
}) {
  const id = useId();
  const [showTools, setShowTools] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const menu = usePickerPopover();
  const selected = MODES.find((mode) => mode.value === value) ?? MODES[1];
  const { isOpen, close, popupRef, positioned } = menu;
  const { ruleSummary, globalRuleSummary } = permissionSummaries(rules, globalRules);
  const nextFileRule = nextFilePermission(value, rules.files ?? globalRules.files);

  useEffect(() => {
    if (disabled) close();
  }, [disabled, close]);

  useEffect(() => {
    if (!positioned) return;
    popupRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  }, [positioned, popupRef]);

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
        aria-description="Esta conversación"
        className={`${menu.panelClassName} custom-scrollbar overflow-y-auto`}
        style={menu.panelStyle}
        onKeyDown={handleKey}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (next instanceof Node && !event.currentTarget.contains(next) && next !== menu.triggerRef.current) close();
        }}
      >
        {MODES.map(({ value: mode, label, description }) => (
          <Button
            key={mode}
            variant="none"
            size="none"
            role="menuitemradio"
            aria-checked={value === mode}
            tabIndex={value === mode ? 0 : -1}
            title={description}
            className={MENU_ROW}
            onClick={() => {
              close();
              menu.triggerRef.current?.focus();
              if (mode !== value) onChange(mode);
            }}
          >
            <span className={mode === 'full' ? 'text-accent-yellow' : 'text-[var(--text-primary)]'}>{label}</span>
            {value === mode && <Check size={14} className={MENU_CHECK} aria-hidden="true" />}
          </Button>
        ))}
        <div role="separator" className="my-1 border-t border-[var(--border-subtle)]" />
        <Button
          variant="none"
          size="none"
          role="menuitem"
          tabIndex={-1}
          className={MENU_ROW}
          title={nextFileRule === 'allow'
            ? 'Escritura y edición en ubicaciones autorizadas sin preguntar cada vez.'
            : 'Cambia la regla del canal Archivos a «Preguntar».'}
          onClick={() => {
            close();
            menu.triggerRef.current?.focus();
            onFileRuleChange(nextFileRule);
          }}
        >
          {nextFileRule === 'allow' ? 'Permitir archivos en este chat' : 'Pedir aprobación para archivos'}
        </Button>
        {toolPermissions && (
          <Button variant="none" size="none" role="menuitem" aria-haspopup="dialog" tabIndex={-1}
            className={MENU_ROW} onClick={() => {
              close();
              menu.triggerRef.current?.focus();
              setShowTools(true);
            }}>
            Permisos por herramienta
          </Button>
        )}
        <Button
          variant="none"
          size="none"
          role="menuitem"
          aria-haspopup="dialog"
          tabIndex={-1}
          className={`${MENU_ROW} text-[var(--text-secondary)]`}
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
    {showTools && toolPermissions && (
      <ToolPermissions {...toolPermissions} disabled={disabled} onClose={() => setShowTools(false)} />
    )}
    <AutonomyMap open={showMap} modes={MODES} onClose={() => setShowMap(false)} />
  </>;
}
