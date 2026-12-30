import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { aiProvidersApi, type AiProviderSpec } from '../../api/aiProvidersApi';
import { DialogProvider } from '../../hooks/useDialog';
import { ToastProvider } from '../../hooks/useToast';
import Dialog from '../ui/Dialog';
import SettingsModal from './SettingsModal';

vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null }) }));

const model: AiProviderSpec = {
  id: 'custom-modelo-prueba-aaaaaa',
  provider: 'custom-modelo-prueba-aaaaaa',
  label: 'Modelo de prueba',
  description: '',
  docs: '',
  editable_base_url: true,
  default_base_url: 'http://127.0.0.1:9/v1',
  base_url: 'http://127.0.0.1:9/v1',
  default_model: 'prueba',
  configured: true,
  has_key: false,
  key_masked: null,
  needs_key: false,
  custom: true,
  api: 'openai',
};

afterEach(() => vi.restoreAllMocks());

it('permite cancelar y confirmar el borrado desde Configuración', async () => {
  const list = vi.spyOn(aiProvidersApi, 'aiProvidersList').mockResolvedValue({ providers: [model] });
  const remove = vi.spyOn(aiProvidersApi, 'aiProviderDelete').mockImplementation(async () => {
    list.mockResolvedValue({ providers: [] });
    return { deleted: true };
  });
  const closeSettings = vi.fn();
  const changeSection = vi.fn();
  render(
    <ToastProvider>
      <DialogProvider>
        <SettingsModal isOpen section="providers" onClose={closeSettings} onSectionChange={changeSection} />
        <Dialog />
      </DialogProvider>
    </ToastProvider>,
  );

  const settings = screen.getByRole('dialog', { name: 'Configuración' });
  const trigger = await within(settings).findByRole('button', { name: 'Eliminar Modelo de prueba' });
  trigger.focus();
  fireEvent.click(trigger);
  const cancel = within(within(settings).getByRole('region', { name: 'Eliminar modelo personalizado' })).getByRole('button', { name: 'Cancelar' });
  expect(cancel).toHaveFocus();
  fireEvent.keyDown(cancel, { key: 'ArrowDown' });
  expect(changeSection).not.toHaveBeenCalled();
  fireEvent.keyDown(cancel, { key: 'Escape' });
  expect(screen.queryByRole('region', { name: 'Eliminar modelo personalizado' })).not.toBeInTheDocument();
  expect(closeSettings).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(trigger).toHaveFocus();
  await waitFor(() => expect(screen.queryByTestId('app-dialog-overlay')).not.toBeInTheDocument());

  fireEvent.click(trigger);
  const review = within(settings).getByRole('region', { name: 'Eliminar modelo personalizado' });
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  fireEvent.click(within(review).getByRole('button', { name: 'Eliminar' }));
  await waitFor(() => expect(trigger).not.toBeInTheDocument());
  expect(remove).toHaveBeenCalledExactlyOnceWith(model.id);

  expect(document.body).toHaveFocus();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(closeSettings).toHaveBeenCalledOnce();
});
