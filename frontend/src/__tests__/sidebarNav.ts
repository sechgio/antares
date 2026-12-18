import { fireEvent, screen, within } from '@testing-library/react';

const SIDEBAR_GROUPS = ['General', 'Producción', 'Reportes', 'Herramientas'];

export async function findSidebarTab(name: string | RegExp) {
  const rail = within(await screen.findByRole('navigation', { name: 'Grupos' }, { timeout: 5000 }));
  const direct = rail.queryByRole('button', { name });
  if (direct) return direct;
  const current = rail.queryByRole('button', { pressed: true })?.getAttribute('aria-label');
  const groups = current ? new Set([current, ...SIDEBAR_GROUPS]) : SIDEBAR_GROUPS;
  for (const group of groups) {
    const toggle = rail.getByRole('button', { name: group });
    if (toggle.getAttribute('aria-pressed') !== 'true') {
      fireEvent.click(toggle);
      if (toggle.getAttribute('aria-pressed') === 'false') fireEvent.click(toggle);
    }
    const panel = screen.getByRole('navigation', { name: group });
    const tab = within(panel).queryByRole('button', { name });
    if (tab) return tab;
  }
  throw new Error(`No se encontró la pestaña ${name} en la barra lateral`);
}
