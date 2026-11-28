import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  BellDot,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  FolderInput,
  FolderMinus,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Settings,
  Trash2,
} from 'lucide-react';
import { useAnchoredPopover } from '../../hooks/useAnchoredPopover';
import Button from '../ui/Button';
import Input from '../ui/Input';

export interface SidebarPrefs {
  pinned: string[];
  unread: string[];
  hidden: string[];
  sections: Record<string, string>;
}

export const EMPTY_SIDEBAR_PREFS: SidebarPrefs = { pinned: [], unread: [], hidden: [], sections: {} };

export function parseSidebarPrefs(raw: string): SidebarPrefs {
  const value = JSON.parse(raw) as Partial<SidebarPrefs> | null;
  const ids = (list: unknown) => (Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []);
  const sections = value && typeof value.sections === 'object' && value.sections ? value.sections : {};
  return {
    pinned: ids(value?.pinned),
    unread: ids(value?.unread),
    hidden: ids(value?.hidden),
    sections: Object.fromEntries(
      Object.entries(sections).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    ),
  };
}

export function toggleId(list: string[], id: string, on: boolean): string[] {
  const rest = list.filter((item) => item !== id);
  return on ? [...rest, id] : rest;
}

export function arrangeSidebar<T extends { id: string }>(items: T[], prefs: SidebarPrefs, showHidden: boolean) {
  const shown = showHidden ? items : items.filter((item) => !prefs.hidden.includes(item.id));
  const pinned = shown.filter((item) => prefs.pinned.includes(item.id));
  const loose = shown.filter((item) => !prefs.pinned.includes(item.id));
  const names = [...new Set(loose.map((item) => prefs.sections[item.id]).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, 'es'),
  );
  return {
    pinned,
    sections: names.map((label) => ({ label, items: loose.filter((item) => prefs.sections[item.id] === label) })),
    rest: loose.filter((item) => !prefs.sections[item.id]),
    hiddenCount: items.filter((item) => prefs.hidden.includes(item.id)).length,
  };
}

const ITEM =
  'flex h-9 w-full items-center gap-3 rounded-[10px] px-2.5 text-left text-[13.5px] font-normal text-[color:color-mix(in_srgb,var(--text-primary)_88%,transparent)] transition-colors hover:bg-[var(--bg-input)] focus-visible:bg-[var(--bg-input)] focus-visible:outline-none [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:stroke-[1.75] [&>svg]:text-[var(--text-secondary)]';
const SEPARATOR = <div role="separator" className="mx-2 my-1 h-px bg-[var(--border-subtle)]" />;

export default function SidebarItemMenu({
  id,
  name,
  noun,
  renameLabel,
  pinned,
  unread,
  hidden,
  section,
  className,
  children,
  onPin,
  onUnread,
  onHidden,
  onSection,
  onNewConversation,
  onSettings,
  onRename,
  onDelete,
  onCopied,
}: {
  id: string;
  name: string;
  noun: string;
  renameLabel: string;
  pinned: boolean;
  unread: boolean;
  hidden: boolean;
  section?: string;
  className: string;
  children: ReactNode;
  onPin: (on: boolean) => void;
  onUnread: (on: boolean) => void;
  onHidden: (on: boolean) => void;
  onSection: (section: string | null) => void;
  onNewConversation?: () => void;
  onSettings?: () => void;
  onRename: (name: string) => Promise<void>;
  onDelete: () => void;
  onCopied: () => void;
}) {
  const bot = onSettings !== undefined;
  const [organizing, setOrganizing] = useState(false);
  const [form, setForm] = useState<{ kind: 'rename' | 'section'; value: string } | null>(null);
  const pointRef = useRef<{ x: number; y: number } | null>(null);
  const positioner = useCallback((rect: DOMRect, popup: HTMLElement | null) => {
    const width = bot ? Math.min(208, window.innerWidth - 16) : 248;
    const measuredHeight = popup?.offsetHeight ?? (bot ? 222 : 300);
    const height = bot ? Math.min(measuredHeight, window.innerHeight - 16) : measuredHeight;
    const x = pointRef.current?.x ?? rect.left - 4;
    const y = pointRef.current?.y ?? rect.bottom + 6;
    return {
      width,
      left: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
      top: Math.max(8, y + height > window.innerHeight - 8 ? y - height : y),
    };
  }, [bot]);
  const menu = useAnchoredPopover<HTMLButtonElement, HTMLDivElement>({ stopEscapePropagation: !bot, positioner });
  const ready = menu.position !== null;
  const formKind = form?.kind;
  useEffect(() => {
    if (!bot || !menu.isOpen || !ready) return;
    menu.updatePosition();
    if (!formKind) menu.popupRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [bot, formKind, menu.isOpen, menu.popupRef, menu.updatePosition, organizing, ready]);

  const close = () => {
    setForm(null);
    menu.close();
  };
  const act = (fn: () => void) => () => {
    close();
    fn();
  };

  const renderItems = () => {
    const item = (icon: ReactNode, label: string, onClick: () => void, destructive = false) => (
      <button type="button" role="menuitem" onClick={onClick}
        className={`${bot ? 'agent-bot-menu-item' : ITEM} ${destructive ? 'agent-sidebar-delete' : ''}`}>
        {icon} {label}
      </button>
    );
    const newChat = onNewConversation && item(<Plus size={15} />, 'Nueva conversación', act(onNewConversation));
    const pin = item(pinned ? <PinOff size={15} /> : <Pin size={15} />, pinned ? 'Desfijar' : 'Fijar', act(() => onPin(!pinned)));
    const move = item(<FolderInput size={15} />, 'Mover a nueva sección', () => setForm({ kind: 'section', value: '' }));
    const removeSection = section && item(<FolderMinus size={15} />, `Quitar de «${section}»`, act(() => onSection(null)));
    const mark = item(<BellDot size={15} />, unread ? 'Marcar como leído' : 'Marcar como no leído', act(() => onUnread(!unread)));
    const rename = item(<Pencil size={15} />, bot ? 'Renombrar' : renameLabel, () => setForm({ kind: 'rename', value: name }));
    const copy = item(<Copy size={15} />, noun === 'agente' ? 'Copiar ID del agente' : 'Copiar ID de la conversación', act(() => {
      void navigator.clipboard?.writeText(id).then(onCopied).catch(() => {});
    }));
    const hide = item(hidden ? <Eye size={15} /> : <EyeOff size={15} />, hidden ? 'Mostrar en la barra lateral' : 'Ocultar de la barra lateral', act(() => onHidden(!hidden)));
    const remove = item(<Trash2 size={15} />, bot ? 'Eliminar bot' : 'Eliminar', act(onDelete), true);
    const separator = bot ? <div role="separator" className="agent-bot-menu-separator" /> : SEPARATOR;

    if (bot && organizing) {
      return (
        <>
          {item(<ChevronLeft size={15} />, 'Volver', () => setOrganizing(false))}
          {separator}
          {pin}
          {move}
          {removeSection}
          {hide}
        </>
      );
    }
    if (onSettings) {
      return (
        <>
          {rename}
          {item(<Settings size={15} />, 'Configurar bot', act(onSettings))}
          {newChat}
          {separator}
          {copy}
          {mark}
          {item(<ChevronRight size={15} />, 'Organizar', () => setOrganizing(true))}
          {separator}
          {remove}
        </>
      );
    }
    return (
      <>
        {newChat}
        {pin}
        {move}
        {removeSection}
        {mark}
        {separator}
        {rename}
        {separator}
        {copy}
        {separator}
        {hide}
        {remove}
      </>
    );
  };

  return (
    <div
      className={`${className} ${menu.isOpen ? bot ? 'agent-bot-menu-open' : '!bg-[var(--bg-input)]' : ''}`}
      data-open={menu.isOpen || undefined}
      onContextMenu={(e) => {
        e.preventDefault();
        pointRef.current = { x: e.clientX, y: e.clientY };
        setForm(null);
        setOrganizing(false);
        if (menu.isOpen) menu.updatePosition();
        else menu.open();
      }}
    >
      {children}
      <Button
        ref={menu.triggerRef}
        variant="none"
        size="none"
        aria-label={`Opciones de ${name}`}
        aria-haspopup="menu"
        aria-expanded={menu.isOpen}
        title="Más opciones"
        onClick={() => {
          pointRef.current = null;
          setForm(null);
          setOrganizing(false);
          menu.toggle();
        }}
        className={`absolute right-1.5 flex size-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[color:color-mix(in_srgb,var(--text-primary)_8%,transparent)] hover:text-[var(--text-primary)] group-hover:visible group-focus-within:visible ${menu.isOpen ? 'visible' : 'invisible'}`}
      >
        <MoreHorizontal size={15} />
      </Button>
      {menu.isOpen &&
        createPortal(
          <div
            ref={menu.popupRef}
            role="menu"
            aria-label={`Opciones de ${name}`}
            className={`fixed z-[300] ${bot ? 'agent-bot-menu' : 'rounded-[14px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 shadow-[0_18px_48px_rgba(0,0,0,0.35),0_2px_8px_rgba(0,0,0,0.12)]'}`}
            style={{
              top: menu.position?.top ?? -9999,
              left: menu.position?.left ?? -9999,
              width: menu.position?.width ?? (bot ? 208 : 248),
              visibility: menu.position ? 'visible' : 'hidden',
            }}
            onContextMenu={bot ? (event) => { event.preventDefault(); event.stopPropagation(); } : undefined}
            onKeyDown={bot ? (event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                if (form) setForm(null);
                else if (organizing) setOrganizing(false);
                else { menu.triggerRef.current?.focus(); close(); }
              }
              if (form || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
              const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
              const active = items.indexOf(document.activeElement instanceof HTMLElement ? document.activeElement : event.currentTarget);
              const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                : (active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
              event.preventDefault();
              items[index]?.focus();
            } : undefined}
          >
            {form ? (
              <form
                className="space-y-2 p-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  const value = form.value.trim();
                  if (!value) return;
                  if (form.kind === 'section') {
                    onSection(value);
                    close();
                  } else void onRename(value).then(close);
                }}
              >
                <p className="px-0.5 text-[12px] text-[var(--text-muted)]">
                  {form.kind === 'rename' ? renameLabel : 'Nombre de la sección'}
                </p>
                <Input
                  autoFocus
                  value={form.value}
                  onChange={(e) => setForm({ ...form, value: e.target.value })}
                  maxLength={form.kind === 'rename' ? 120 : 40}
                  aria-label={form.kind === 'rename' ? renameLabel : 'Nombre de la sección'}
                  className="w-full"
                />
                <div className="flex justify-end gap-1.5">
                  <Button type="button" size="sm" variant="ghost" onClick={() => setForm(null)}>
                    Cancelar
                  </Button>
                  <Button type="submit" size="sm" disabled={!form.value.trim()}>
                    Guardar
                  </Button>
                </div>
              </form>
            ) : renderItems()}
          </div>,
          document.body,
        )}
    </div>
  );
}
