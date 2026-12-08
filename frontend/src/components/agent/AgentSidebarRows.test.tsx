import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { AgentProfile, AgentSession } from '../../api/agentApi';
import { BotHoverCard, SessionRow, botActivityAge, botActivityRelative } from './AgentSidebarRows';

it('resume la actividad en minutos, horas, días, semanas y años', () => {
  const minute = 60_000;
  const day = 1440 * minute;
  expect(botActivityAge(0, 5 * minute)).toBe('5m');
  expect(botActivityAge(0, 3 * 60 * minute)).toBe('3h');
  expect(botActivityAge(0, 29 * day)).toBe('29d');
  expect(botActivityAge(0, 30 * day)).toBe('4sem');
  expect(botActivityAge(0, 400 * day)).toBe('1a');
});

it('describe la actividad del bot en texto relativo', () => {
  const day = 86_400_000;
  expect(botActivityRelative(0, 3 * day)).toBe('hace 3 días');
  expect(botActivityRelative(0, day)).toBe('ayer');
  expect(botActivityRelative(0, 30_000)).toBe('ahora');
});

it('muestra la tarjeta del bot al detenerse sobre él y la oculta al salir', () => {
  vi.useFakeTimers();
  const profile = { id: 'bot-1', name: 'reva', description: 'Revisa PRs' } as AgentProfile;
  render(
    <BotHoverCard profile={profile} reply={{ text: 'Recibido.\n Voy a separar', at: 0 }} now={3 * 86_400_000}>
      {(hover) => (
        <div>
          <button type="button" {...hover}>
            reva
          </button>
        </div>
      )}
    </BotHoverCard>,
  );
  const trigger = screen.getByRole('button', { name: 'reva' });
  fireEvent.mouseEnter(trigger);
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  act(() => vi.advanceTimersByTime(500));
  const card = screen.getByRole('tooltip');
  expect(card).toHaveTextContent('Revisa PRs');
  expect(card).toHaveTextContent('hace 3 días · Recibido. Voy a separar');
  fireEvent.mouseLeave(trigger);
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  vi.useRealTimers();
});

it('una conversación con título en blanco muestra el nombre por defecto', () => {
  const noop = vi.fn();
  const menu = { id: 's1', name: '   ', noun: 'conversación', renameLabel: 'Renombrar', pinned: false, unread: false, hidden: false,
    onPin: noop, onUnread: noop, onHidden: noop, onSection: noop, onRename: async () => {}, onDelete: noop, onCopied: noop };
  render(<SessionRow session={{ id: 's1', title: '   ' } as AgentSession} active={false} onSelect={noop} menu={menu} />);
  expect(screen.getByRole('button', { name: 'Conversación' })).toBeInTheDocument();
});
