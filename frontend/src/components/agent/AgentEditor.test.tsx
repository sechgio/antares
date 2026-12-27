import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentProfile } from '../../api/agentApi';
import AgentEditor from './AgentEditor';

const { addToast, confirm } = vi.hoisted(() => ({ addToast: vi.fn(), confirm: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm }) }));

const saved: AgentProfile = {
  id: 'p1', name: 'Informe mensual', description: 'Cortes', instructions: 'Usa la plantilla de cortes',
  starter: 'Prepara el informe', tools: ['templates_catalog'], created_at: 1, updated_at: 1,
};

const openTab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));

it('avisa cuando no se pueden cargar las herramientas', async () => {
  vi.mocked(agentApi.agentToolsList).mockRejectedValueOnce(new Error('offline'));
  await act(async () => { render(<AgentEditor profile={null} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  expect(addToast).toHaveBeenCalledWith({ type: 'error', message: expect.stringContaining('herramientas') });
});

beforeEach(() => {
  vi.restoreAllMocks();
  confirm.mockReset();
  vi.spyOn(agentApi, 'agentToolsList').mockResolvedValue({ tools: [
    { name: 'templates_catalog', kind: 'backend', gated: false },
    { name: 'artifact_print', kind: 'backend', gated: true },
  ] });
});

it('crea un agente solo con nombre, color e indicaciones', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  const onSaved = vi.fn();
  await act(async () => { render(<AgentEditor profile={null} onClose={vi.fn()} onSaved={onSaved} onDeleted={vi.fn()} />); });
  const create = screen.getByRole('button', { name: 'Crear y chatear' });
  expect(create).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Nombre del agente'), { target: { value: 'Informe mensual' } });
  expect(screen.getByRole('img', { name: 'Informe mensual' })).toHaveAttribute('src', expect.stringMatching(/orca-bot-mascots\/.*\.webp$/));
  fireEvent.change(screen.getByLabelText('Indicaciones del agente'), { target: { value: 'Usa la plantilla de cortes' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cambiar avatar' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Color Verde' }));
  expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  expect(screen.queryByRole('switch', { name: 'Permitir herramientas nuevas' })).not.toBeInTheDocument();
  await act(async () => { fireEvent.click(create); });
  expect(save).toHaveBeenCalledWith({ name: 'Informe mensual', color: '#0E7490', description: '', role: 'explorer', instructions: 'Usa la plantilla de cortes',
    starter: '', tools: null, tools_deny: [], memory_scope: 'shared-read', daily_tokens: null, dreaming: false,
    proactive: { level: 'light', brief_at: '07:00', quiet_start: '22:00', quiet_end: '07:00', checkin_minutes: 180 },
    recency_half_life_days: 14, model: null, fallback_models: [], internal_model: null, share_chats: false, primary: false });
  expect(onSaved).toHaveBeenCalledWith(saved);
});

it('permite activar un perfil anterior, mover el silencio y acortar la revisión', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => { render(<AgentEditor profile={saved} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  openTab('Rutinas');
  expect(screen.getByRole('button', { name: 'Apagado' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Activo' }));
  expect(screen.getByLabelText('Revisar cada (minutos)')).toHaveValue(180);
  fireEvent.change(screen.getByLabelText('Silencio desde'), { target: { value: '21:00' } });
  fireEvent.change(screen.getByLabelText('Revisar cada (minutos)'), { target: { value: '60' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    proactive: { level: 'active', brief_at: '07:00', quiet_start: '21:00', quiet_end: '07:00', checkin_minutes: 60 },
  }));
});

it('edita y borra las reglas de la casa de un agente guardado', async () => {
  const initial = { ...saved, house_rules: 'Consulta antes de publicar.' };
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: initial });
  await act(async () => { render(<AgentEditor profile={initial} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  const field = screen.getByRole('textbox', { name: 'Reglas de la casa' });
  expect(field).toHaveValue(initial.house_rules);
  fireEvent.change(field, { target: { value: 'Pide el visto bueno de Ana.' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ house_rules: 'Pide el visto bueno de Ana.' }));
  fireEvent.change(field, { target: { value: '' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ house_rules: '' }));
});

it('bloquea herramientas concretas sin renunciar a todas las demás', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => { render(<AgentEditor profile={{ ...saved, tools: null, tools_deny: ['artifact_print'] }}
    onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  openTab('Permisos');
  expect(screen.getByRole('switch', { name: 'Permitir artifact_print' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('switch', { name: 'Permitir templates_catalog' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[0][0]).toMatchObject({ tools: null, tools_deny: ['artifact_print', 'templates_catalog'] });
});

it('conserva las herramientas visibles al dejar de permitir las nuevas', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => { render(<AgentEditor profile={{ ...saved, tools: null, tools_deny: ['artifact_print'] }}
    onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  openTab('Permisos');
  fireEvent.click(screen.getByRole('switch', { name: 'Permitir herramientas nuevas' }));
  expect(screen.getByRole('switch', { name: 'Permitir templates_catalog' })).toBeChecked();
  expect(screen.getByRole('switch', { name: 'Permitir artifact_print' })).not.toBeChecked();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[0][0]).toMatchObject({ tools: ['templates_catalog'], tools_deny: [] });
  fireEvent.click(screen.getByRole('switch', { name: 'Permitir herramientas nuevas' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[1][0]).toMatchObject({ tools: null, tools_deny: ['artifact_print'] });
});

it('recorre las secciones con el teclado', async () => {
  await act(async () => { render(<AgentEditor profile={saved} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  const general = screen.getByRole('tab', { name: 'General' });
  expect(general).toHaveAttribute('aria-selected', 'true');
  fireEvent.keyDown(general, { key: 'ArrowRight' });
  expect(screen.getByRole('tab', { name: 'Modelo' })).toHaveFocus();
  expect(screen.getByRole('tabpanel', { name: 'Modelo' })).toBeVisible();
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Modelo' }), { key: 'End' });
  expect(screen.getByRole('tab', { name: 'Rutinas' })).toHaveAttribute('aria-selected', 'true');
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Rutinas' }), { key: 'ArrowRight' });
  expect(screen.getByRole('tab', { name: 'General' })).toHaveFocus();
});

it('fija y retira el presupuesto diario de tokens del agente', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => { render(<AgentEditor profile={{ ...saved, daily_tokens: 50000 }}
    onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  openTab('Modelo');
  const field = screen.getByLabelText('Presupuesto diario de tokens');
  expect(field).toHaveValue(50000);
  fireEvent.change(field, { target: { value: '200000' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[0][0]).toMatchObject({ daily_tokens: 200000 });
  fireEvent.change(field, { target: { value: '' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[1][0]).toMatchObject({ daily_tokens: null });
});

it('edita los límites de rutinas y permite volver a los valores predeterminados', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => { render(<AgentEditor profile={{ ...saved, max_routines: 5, routine_min_minutes: 15 }}
    onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  openTab('Rutinas');
  const maximum = screen.getByRole('spinbutton', { name: 'Máximo de rutinas' });
  const minimum = screen.getByRole('spinbutton', { name: 'Intervalo mínimo de rutinas en minutos' });
  expect(maximum).toHaveValue(5);
  expect(minimum).toHaveValue(15);
  fireEvent.change(maximum, { target: { value: '11' } });
  expect(maximum).toBeInvalid();
  fireEvent.change(maximum, { target: { value: '10' } });
  fireEvent.change(minimum, { target: { value: '4' } });
  expect(minimum).toBeInvalid();
  fireEvent.change(minimum, { target: { value: '5' } });
  const submit = screen.getByRole('button', { name: 'Guardar' });
  await act(async () => { fireEvent.click(submit); });
  expect(save).toHaveBeenNthCalledWith(1, expect.objectContaining({ id: saved.id, max_routines: 10, routine_min_minutes: 5 }));
  fireEvent.change(maximum, { target: { value: '' } });
  fireEvent.change(minimum, { target: { value: '' } });
  await act(async () => { fireEvent.click(submit); });
  expect(save).toHaveBeenNthCalledWith(2, expect.objectContaining({ max_routines: null, routine_min_minutes: null }));
});

it('elige el alcance de memoria del agente y conserva el guardado', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => { render(<AgentEditor profile={{ ...saved, memory_scope: 'own' }}
    onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  openTab('Memoria');
  expect(screen.getByText('Usa solo su propia memoria.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Ninguna' }));
  expect(screen.getByText('Sin memoria.')).toBeVisible();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[0][0]).toMatchObject({ id: saved.id, memory_scope: 'none' });
});

it('fija y retira el límite en USD con el presupuesto de tokens intacto', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => { render(<AgentEditor profile={{ ...saved, daily_tokens: 50000, daily_usd: 1.5 }}
    onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  openTab('Modelo');
  const field = screen.getByLabelText('Presupuesto diario en USD');
  expect(field).toHaveValue(1.5);
  fireEvent.change(field, { target: { value: '2.75' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[0][0]).toMatchObject({ daily_usd: 2.75, daily_tokens: 50000 });
  fireEvent.change(field, { target: { value: '' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[1][0]).toMatchObject({ daily_usd: null, daily_tokens: 50000 });
});

it('activa y desactiva la consolidación nocturna de memoria del agente', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => { render(<AgentEditor profile={saved} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  openTab('Memoria');
  const toggle = screen.getByRole('switch', { name: 'Consolidar el diario cada noche' });
  expect(toggle).not.toBeChecked();
  fireEvent.click(toggle);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[0][0]).toMatchObject({ dreaming: true, recency_half_life_days: 14 });
  fireEvent.change(screen.getByLabelText('Vida media de recencia en días'), { target: { value: '21' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[1][0]).toMatchObject({ dreaming: true, recency_half_life_days: 21 });
  fireEvent.click(screen.getByRole('switch', { name: 'Consolidar el diario cada noche' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[2][0]).toMatchObject({ dreaming: false });
  fireEvent.click(screen.getByRole('button', { name: 'Ninguna' }));
  expect(screen.getByRole('switch', { name: 'Consolidar el diario cada noche' })).toBeDisabled();
});

it('permite empezar solo con nombre y sin abrir las opciones avanzadas', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: { ...saved, instructions: '' } });
  await act(async () => { render(<AgentEditor profile={null} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  expect(screen.queryByLabelText('Descripción del agente')).not.toBeInTheDocument();
  expect(screen.queryByRole('radio', { name: 'Color Automático' })).not.toBeInTheDocument();
  const create = screen.getByRole('button', { name: 'Crear y chatear' });
  expect(create).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Nombre del agente'), { target: { value: 'Revisor' } });
  expect(create).toBeEnabled();
  expect(screen.getByLabelText('Indicaciones del agente')).not.toBeRequired();
  await act(async () => { fireEvent.click(create); });
  expect(save).toHaveBeenCalledWith({ name: 'Revisor', color: '', role: 'explorer', instructions: '', description: '', starter: '', tools: null, tools_deny: [], memory_scope: 'shared-read', daily_tokens: null, dreaming: false,
    proactive: { level: 'light', brief_at: '07:00', quiet_start: '22:00', quiet_end: '07:00', checkin_minutes: 180 },
    recency_half_life_days: 14, model: null, fallback_models: [], internal_model: null, share_chats: false, primary: false });
});

it('conserva el color al editar y permite volver al automático', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => { render(<AgentEditor profile={{ ...saved, color: '#0E7490' }} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  fireEvent.click(screen.getByRole('button', { name: 'Cambiar avatar' }));
  expect(screen.getByRole('radio', { name: 'Color Verde' })).toBeChecked();
  fireEvent.click(screen.getByRole('radio', { name: 'Color Automático' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: saved.id, color: '' }));
});

it('elige la mascota en el carrusel y la conserva al editar', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  const { unmount } = await act(async () => render(<AgentEditor profile={null} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />));
  fireEvent.change(screen.getByLabelText('Nombre del agente'), { target: { value: 'Revisor' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cambiar avatar' }));
  const current = screen.getByRole('img', { name: /^Mascota / }).getAttribute('alt');
  fireEvent.click(screen.getByRole('button', { name: 'Mascota siguiente' }));
  const picked = screen.getByRole('img', { name: /^Mascota / }).getAttribute('alt')!;
  expect(picked).not.toBe(current);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(screen.queryByRole('group', { name: 'Avatar del agente' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Nombre del agente'), { target: { value: 'Otro nombre' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Crear y chatear' })); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ mascot: picked.replace('Mascota ', '') }));
  unmount();
  await act(async () => { render(<AgentEditor profile={{ ...saved, mascot: 'H1' }} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  fireEvent.click(screen.getByRole('button', { name: 'Cambiar avatar' }));
  expect(screen.getByRole('img', { name: 'Mascota H1' })).toBeVisible();
});

it('admite el envío del formulario y bloquea duplicados y cierre mientras guarda', async () => {
  let finish!: (result: { profile: AgentProfile }) => void;
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const onClose = vi.fn();
  const onSaved = vi.fn();
  await act(async () => { render(<AgentEditor profile={saved} onClose={onClose} onSaved={onSaved} onDeleted={vi.fn()} />); });
  const form = screen.getByRole('dialog', { name: 'Editar agente Informe mensual' });
  await act(async () => { fireEvent.submit(form); fireEvent.submit(form); });
  expect(save).toHaveBeenCalledTimes(1);
  expect(form).toHaveAttribute('aria-busy', 'true');
  expect(screen.getByLabelText('Nombre del agente')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled();
  fireEvent.keyDown(form, { key: 'Escape' });
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => { finish({ profile: saved }); });
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(saved);
});


it('permite explorar plantillas y volver al borrador antes de aplicar una', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => { render(<AgentEditor profile={null} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  fireEvent.change(screen.getByLabelText('Nombre del agente'), { target: { value: 'Borrador' } });
  fireEvent.click(screen.getByRole('button', { name: 'Plantillas' }));
  expect(screen.getByRole('dialog', { name: 'Plantillas de agentes' })).toBeVisible();
  const search = screen.getByLabelText('Buscar plantillas');
  expect(search).toHaveFocus();
  fireEvent.change(search, { target: { value: 'sin coincidencias' } });
  expect(screen.getByRole('status')).toHaveTextContent('No se encontraron plantillas.');
  expect(screen.getByRole('button', { name: 'Usar plantilla' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Volver' }));
  expect(screen.getByLabelText('Nombre del agente')).toHaveValue('Borrador');
  fireEvent.click(screen.getByRole('button', { name: 'Plantillas' }));
  fireEvent.change(screen.getByLabelText('Buscar plantillas'), { target: { value: 'Análisis' } });
  fireEvent.click(screen.getByRole('button', { name: /Analista de datos/ }));
  expect(screen.getByRole('heading', { name: 'Analista de datos' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Usar plantilla' }));
  expect(screen.getByLabelText('Nombre del agente')).toHaveValue('Analista de datos');
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Indicaciones del agente'), { target: { value: 'Verifica los totales.' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Crear y chatear' })); });
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    name: 'Analista de datos', instructions: 'Verifica los totales.', starter: 'Explora los datos que te voy a adjuntar.',
  }));
});

it('ordena las categorías y conserva la selección al quitar el filtro', async () => {
  await act(async () => { render(<AgentEditor profile={null} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  fireEvent.click(screen.getByRole('button', { name: 'Plantillas' }));
  const categories = screen.getAllByRole('region');
  expect(categories.map((group) => group.getAttribute('aria-label'))).toEqual([
    'Análisis', 'Comunicación', 'Coordinación', 'Documentos', 'Operaciones',
  ]);
  const documentos = screen.getByRole('region', { name: 'Documentos' });
  const control = within(documentos).getByRole('button', { name: 'Control de expedientes' });
  expect(within(documentos).getByRole('button', { name: 'Revisor de informes' })).toBeVisible();
  fireEvent.click(control);
  expect(control).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('heading', { name: 'Control de expedientes' })).toBeVisible();

  const search = screen.getByRole('textbox', { name: 'Buscar plantillas' });
  fireEvent.change(search, { target: { value: 'Operaciones' } });
  expect(screen.getAllByRole('region')).toEqual([screen.getByRole('region', { name: 'Operaciones' })]);
  expect(screen.getByRole('button', { name: 'Seguimiento de órdenes de trabajo' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.change(search, { target: { value: '' } });
  expect(screen.getByRole('button', { name: 'Control de expedientes' })).toHaveAttribute('aria-pressed', 'true');
});

it.each([
  ['Coordinador de equipo', 'explorer', 'un responsable y un criterio de entrega', 'Coordina a los Bots'],
  ['Revisor de informes', 'reviewer', 'Revisa el informe contra sus fuentes', 'Revisa el informe'],
  ['Minutas y acuerdos', 'explorer', 'tabla de acuerdos', 'Prepara una minuta'],
  ['Seguimiento de órdenes de trabajo', 'explorer', 'órdenes vencidas o bloqueadas', 'Revisa estas órdenes de trabajo'],
  ['Control de expedientes', 'reviewer', 'matriz con requisito', 'Revisa este expediente'],
  ['Conciliación de registros', 'reviewer', 'clave común entre los listados', 'Compara estos dos listados'],
  ['Planificador de visitas', 'explorer', 'ventanas de acceso', 'Organiza estas visitas de campo'],
  ['Redactor de avisos de servicio', 'explorer', 'público afectado', 'Redacta un aviso'],
  ['Preparador de informes de campo', 'explorer', 'Vincula cada foto o medición', 'Prepara un informe de campo'],
  ['Revisor de informes de campo', 'reviewer', 'PDF de muestra', 'Ayúdame a revisar'],
  ['Comparador de cotizaciones', 'reviewer', 'Compara importes sobre una base común', 'Compara estas cotizaciones'],
])('crea %s con su propósito, rol y mensaje inicial', async (name, role, purpose, starter) => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => { render(<AgentEditor profile={null} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  fireEvent.click(screen.getByRole('button', { name: 'Plantillas' }));
  fireEvent.change(screen.getByLabelText('Buscar plantillas'), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: 'Usar plantilla' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Crear y chatear' })); });
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    name, role, instructions: expect.stringContaining(purpose), starter: expect.stringContaining(starter),
    ...(name === 'Revisor de informes de campo' ? { routine_template: 'field_report' } : {}),
  }));
});

it('edita conservando el id y borra solo tras confirmar', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  const remove = vi.spyOn(agentApi, 'agentProfileDelete').mockResolvedValue({ deleted: true });
  const onDeleted = vi.fn();
  confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => { render(<AgentEditor profile={saved} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={onDeleted} />); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[0][0]).toMatchObject({ id: 'p1', tools: ['templates_catalog'] });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Borrar' })); });
  expect(remove).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Borrar' })); });
  expect(remove).toHaveBeenCalledWith('p1');
  expect(onDeleted).toHaveBeenCalledWith('p1');
});

it('guarda el rol y advierte del alcance de un worker', async () => {
  const worker: AgentProfile = { ...saved, role: 'worker' };
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: worker });
  await act(async () => { render(<AgentEditor profile={saved} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  openTab('Permisos');
  expect(screen.getByRole('button', { name: 'Explorador' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Worker' }));
  expect(screen.getByText(/cada una pide tu aprobación/)).toBeVisible();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[0][0]).toMatchObject({ id: 'p1', role: 'worker' });
});

it('guarda un modelo propio del agente y permite volver a heredarlo', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  const providers = [{
    id: 'openai', label: 'OpenAI', description: '', docs: '', editable_base_url: true, default_base_url: '',
    default_model: 'gpt-5', provider: 'openai', configured: true, has_key: true, key_masked: null, base_url: '', needs_key: false,
  }];
  await act(async () => { render(<AgentEditor profile={saved} providers={providers}
    onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  openTab('Modelo');
  fireEvent.click(screen.getByRole('switch', { name: 'Usar un modelo propio del agente' }));
  expect(screen.getByRole('button', { name: 'Elegir proveedor y modelo' })).toHaveTextContent('gpt-5');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[0][0]).toMatchObject({ model: { provider: 'openai', model: 'gpt-5' } });
  fireEvent.click(screen.getByRole('switch', { name: 'Usar un modelo propio del agente' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[1][0]).toMatchObject({ model: null });
});

it('guarda respaldos en orden y permite retirar un respaldo y el modelo interno', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  const xai = { id: 'xai', label: 'xAI', default_model: 'grok-4.7', description: '', docs: '', editable_base_url: true,
    default_base_url: '', provider: 'xai', configured: true, has_key: true, key_masked: null, base_url: '', needs_key: true };
  const fallback_models = [{ provider: 'openai', model: 'gpt-5' }, { provider: 'ollama', model: 'llama3.1' }];
  await act(async () => { render(<AgentEditor profile={{ ...saved, fallback_models }} providers={[xai]}
    onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  openTab('Modelo');
  const pick = async (label: string, model: string) => {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: label })); });
    fireEvent.change(screen.getByLabelText('Buscar modelo'), { target: { value: model } });
    fireEvent.click(screen.getByText(`Usar «${model}»`));
  };
  await pick('Agregar respaldo', 'grok-4.7');
  expect(screen.queryByRole('button', { name: 'Agregar respaldo' })).toBeNull();
  await pick('Elegir modelo interno', 'grok-4.7');
  const submit = async () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  await submit();
  const ref = { provider: 'xai', model: 'grok-4.7' };
  expect(save.mock.calls[0][0]).toMatchObject({ fallback_models: [...fallback_models, ref], internal_model: ref });
  fireEvent.click(screen.getByRole('button', { name: 'Quitar respaldo 2' }));
  fireEvent.click(screen.getByRole('button', { name: 'Quitar modelo interno' }));
  await submit();
  expect(save.mock.calls[1][0]).toMatchObject({ fallback_models: [fallback_models[0], ref], internal_model: null });
  expect(screen.getByRole('button', { name: 'Elegir modelo interno' })).toHaveTextContent('Predeterminado');
});

it('muestra el error del runtime sin cerrar el editor', async () => {
  vi.spyOn(agentApi, 'agentProfileSave').mockRejectedValue(new Error('Un agente no guarda contraseñas, claves ni tokens'));
  const onSaved = vi.fn();
  await act(async () => { render(<AgentEditor profile={saved} onClose={vi.fn()} onSaved={onSaved} onDeleted={vi.fn()} />); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  expect(onSaved).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled();
  expect(screen.getByLabelText('Indicaciones del agente')).toHaveValue(saved.instructions);
});

it('avisa al guardar que los cambios se aplican a conversaciones nuevas', async () => {
  vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => { render(<AgentEditor profile={saved} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(addToast).toHaveBeenCalledWith({
    message: 'Agente actualizado. Los cambios se aplicarán a conversaciones nuevas.', type: 'success',
  });
});

it('solo importa un flujo portable cuando el usuario confirma la importación', async () => {
  const install = vi.spyOn(agentApi, 'agentTemplateImport').mockResolvedValue({ profile: saved });
  const onSaved = vi.fn();
  render(<AgentEditor profile={null} onClose={vi.fn()} onSaved={onSaved} onDeleted={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Plantillas' }));
  fireEvent.click(screen.getByText('Importar flujo portable'));
  fireEvent.click(screen.getByRole('button', { name: 'Cargar ejemplo' }));
  expect(install).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Importar sin activar' })); });
  expect(install).toHaveBeenCalledWith(expect.objectContaining({ format: 'antares-agent-template/v3' }));
  expect(onSaved).toHaveBeenCalledWith(saved);
});

it('marca el Bot principal y comparte sus chats con otros Bots solo al activarlo', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => { render(<AgentEditor profile={saved} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />); });
  openTab('Memoria');
  expect(screen.getByRole('switch', { name: 'Compartir sus chats con otros Bots' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('switch', { name: 'Bot principal' }));
  fireEvent.click(screen.getByRole('switch', { name: 'Compartir sus chats con otros Bots' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save.mock.calls[0][0]).toMatchObject({ primary: true, share_chats: true });
});

it('devuelve el foco al botón de origen al cerrar el editor', async () => {
  const { rerender } = render(<button type="button">Crear bot</button>);
  const trigger = screen.getByRole('button');
  trigger.focus();
  const close = () => rerender(<button type="button">Crear bot</button>);
  await act(async () => {
    rerender(<><button type="button">Crear bot</button>
      <AgentEditor profile={null} onClose={close} onSaved={vi.fn()} onDeleted={vi.fn()} /></>);
  });
  const name = screen.getByLabelText('Nombre del agente');
  expect(name).toHaveFocus();
  fireEvent.keyDown(name, { key: 'Escape' });
  expect(trigger).toHaveFocus();
});
