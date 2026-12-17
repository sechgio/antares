import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentMemoryItem } from '../../api/agentApi';
import MemoryMenu from './MemoryMenu';

const { addToast, confirm } = vi.hoisted(() => ({ addToast: vi.fn(), confirm: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm }) }));

const procedure: AgentMemoryItem = {
  id: 'm1', kind: 'procedure', title: 'Informe mensual', status: 'active', reason: null, version: 2, updated_at: 2,
  when: 'Cuando pidan el informe mensual', steps: [{ tool: 'artifact_print', purpose: 'Imprimir el PDF revisado' }],
  source: { kind: 'agent', session_id: 's1', op_ids: ['op1', 'op2'] },
  versions: [{ version: 1, created_at: 1, source: { kind: 'agent' } }, { version: 2, created_at: 2, source: { kind: 'agent' } }],
};
const suspended: AgentMemoryItem = {
  ...procedure, id: 'm2', title: 'Sellado', status: 'suspended', reason: 'La herramienta sellador_apply cambió', version: 1,
  versions: [{ version: 1, created_at: 1, source: { kind: 'agent' } }],
};
const journal: AgentMemoryItem = {
  id: 'j1', kind: 'journal', title: 'Visita de obra', status: 'active', reason: null, version: 1, updated_at: 1,
  date: '2026-10-30', content: 'Se revisó el metrado',
  source: { kind: 'agent', session_id: 's1' },
  versions: [{ version: 1, created_at: 1, source: { kind: 'agent', session_id: 's1' } }],
};

beforeEach(() => {
  vi.restoreAllMocks();
  confirm.mockReset();
  vi.spyOn(agentApi, 'agentMemoryList').mockResolvedValue({ items: [procedure, suspended] });
});

async function open() {
  render(<MemoryMenu />);
  await act(async () => { fireEvent.click(screen.getByLabelText('Memoria del agente')); });
}

it('busca en recuerdos locales sin tildes y combina la consulta con el tipo sin recargar', async () => {
  vi.mocked(agentApi.agentMemoryList).mockResolvedValue({ items: [journal, procedure, {
    ...journal, id: 'w1', title: 'Presupuesto', kind: 'workstream', workstream_status: 'necesita_usuario',
    needs: 'Confirmación de gastos', next_step: 'Revisar anexos',
  }] });
  await open();
  const search = screen.getByLabelText('Buscar recuerdos');
  const kind = screen.getByLabelText('Filtrar por tipo de memoria');
  fireEvent.change(search, { target: { value: '  CONFIRMACION  ' } });
  expect(screen.getByText('Presupuesto')).toBeVisible();
  expect(screen.queryByText('Visita de obra')).toBeNull();
  fireEvent.change(kind, { target: { value: 'procedure' } });
  expect(screen.getByText('No hay recuerdos que coincidan.')).toBeVisible();
  fireEvent.change(search, { target: { value: 'imprimir' } });
  expect(screen.getByText('Informe mensual')).toBeVisible();
  fireEvent.change(search, { target: { value: '' } });
  expect(screen.queryByText('Presupuesto')).toBeNull();
  fireEvent.change(kind, { target: { value: '' } });
  expect(screen.getByText('Visita de obra')).toBeVisible();
  expect(agentApi.agentMemoryList).toHaveBeenCalledTimes(1);
});

it('muestra qué aprendió, su fuente, su versión y por qué se suspendió', async () => {
  await open();
  expect(screen.getByText('Informe mensual')).toBeInTheDocument();
  expect(screen.getAllByText('Aprendido de 2 comprobantes')).toHaveLength(2);
  expect(screen.getAllByText('v2')).toHaveLength(1);
  expect(screen.getByText('Suspendido: La herramienta sellador_apply cambió')).toBeInTheDocument();
  expect(screen.getByText(/no conceden permisos/)).toBeInTheDocument();
});

it('corrige, revierte y desactiva creando versiones por el usuario', async () => {
  const corrected = { ...procedure, version: 3, when: 'Solo el día 1', source: { kind: 'user' as const } };
  const update = vi.spyOn(agentApi, 'agentMemoryUpdate').mockResolvedValue({ item: corrected });
  await open();
  fireEvent.click(screen.getAllByText('Corregir')[0]);
  fireEvent.change(screen.getByLabelText('Corregir Informe mensual'), { target: { value: 'Solo el día 1' } });
  await act(async () => { fireEvent.click(screen.getByText('Guardar corrección')); });
  expect(update).toHaveBeenLastCalledWith({ id: 'm1', action: 'edit', when: 'Solo el día 1' });
  expect(screen.getByText('Corregido por ti en Memoria')).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByText('Volver a v2')); });
  expect(update).toHaveBeenLastCalledWith({ id: 'm1', action: 'revert', version: 2 });
  await act(async () => { fireEvent.click(screen.getByText('Activar')); });
  expect(update).toHaveBeenLastCalledWith({ id: 'm2', action: 'enable' });
});

it('borra sólo tras confirmar', async () => {
  const remove = vi.spyOn(agentApi, 'agentMemoryDelete').mockResolvedValue({ deleted: true });
  confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await open();
  await act(async () => { fireEvent.click(screen.getAllByText('Borrar')[0]); });
  expect(remove).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getAllByText('Borrar')[0]); });
  expect(remove).toHaveBeenCalledWith('m1');
  expect(screen.queryByText('Informe mensual')).not.toBeInTheDocument();
});

it('hace visible el alcance de la memoria por perfil y la prioridad del pedido y las indicaciones del agente', async () => {
  vi.mocked(agentApi.agentMemoryList).mockResolvedValue({ items: [{
    id: 'p1', kind: 'preference', title: 'Estilo', content: 'Breve y cálido', status: 'active', reason: null,
    version: 1, updated_at: 1, source: { kind: 'agent', session_id: 's1' },
    versions: [{ version: 1, created_at: 1, source: { kind: 'agent', session_id: 's1' } }],
  }] });
  await open();
  expect(screen.getByText(/Cada perfil conserva sus propios recuerdos; los recuerdos globales anteriores siguen disponibles/)).toBeVisible();
  expect(screen.getByText(/Tu pedido actual tiene prioridad; después, las indicaciones del agente y, por último, las preferencias de memoria/)).toBeVisible();
  expect(screen.getByText('Origen del mensaje no verificable')).toBeInTheDocument();
});

it('corrige la fecha del diario junto con su contenido', async () => {
  const corrected = { ...journal, version: 2, source: { kind: 'user' as const } };
  const update = vi.spyOn(agentApi, 'agentMemoryUpdate').mockResolvedValue({ item: corrected });
  vi.mocked(agentApi.agentMemoryList).mockResolvedValue({ items: [journal] });
  await open();
  fireEvent.click(screen.getByText('Corregir'));
  fireEvent.change(screen.getByLabelText('Fecha de Visita de obra'), { target: { value: '2026-11-02' } });
  await act(async () => { fireEvent.click(screen.getByText('Guardar corrección')); });
  expect(update).toHaveBeenLastCalledWith({ id: 'j1', action: 'edit', content: 'Se revisó el metrado', date: '2026-11-02' });
});

it('muestra el diario con su etiqueta y su fecha', async () => {
  vi.mocked(agentApi.agentMemoryList).mockResolvedValue({ items: [journal] });
  await open();
  expect(screen.getByText('Diario')).toBeInTheDocument();
  expect(screen.getByText('2026-10-30')).toBeInTheDocument();
  expect(screen.getByText('Se revisó el metrado')).toBeInTheDocument();
  expect(screen.getByText('Origen del mensaje no verificable')).toBeInTheDocument();
});

it('confirma o descarta recuerdos inferidos pendientes', async () => {
  const inferred: AgentMemoryItem = {
    id: 'i1', kind: 'preference', title: 'Formato', content: 'Prefiere PDF', status: 'active', reason: null,
    confidence: 'inferred', expires_at: Date.now() + 1000, version: 1, updated_at: 3,
    source: { kind: 'agent', via: 'dreaming', journal_ids: ['j1'] },
    versions: [{ version: 1, created_at: 1, source: { kind: 'agent', via: 'dreaming' } }],
  };
  const update = vi.spyOn(agentApi, 'agentMemoryUpdate').mockResolvedValue({ item: { ...inferred, confidence: 'confirmed' } });
  const second = { ...inferred, id: 'i2', title: 'Tono' };
  vi.mocked(agentApi.agentMemoryList).mockResolvedValue({ items: [inferred, second, procedure] });
  await open();
  expect(screen.getByText('Pendientes de confirmar')).toBeInTheDocument();
  expect(screen.getAllByText('Origen del mensaje no verificable')).toHaveLength(2);
  await act(async () => { fireEvent.click(screen.getAllByText('Confirmar')[0]); });
  expect(update).toHaveBeenLastCalledWith({ id: 'i1', action: 'confirm' });
  await act(async () => { fireEvent.click(screen.getAllByText('Descartar')[0]); });
  expect(update).toHaveBeenLastCalledWith({ id: 'i2', action: 'discard' });
});

it('muestra el mensaje de origen y la versión seleccionada en un chat', async () => {
  vi.mocked(agentApi.agentMemoryList).mockResolvedValue({ items: [{
    ...journal, kind: 'fact', title: 'San Martín', content: 'SM-21', confidence: 'confirmed',
    source: { kind: 'agent', session_id: 'chat-origen', message_id: 'mensaje-17' },
    last_used_at: 1770000000000, last_used_version: 1, last_used_session_id: 'chat-destino',
  }] });

  await open();

  expect(screen.getByText('SM-21')).toBeVisible();
  expect(screen.getByText('Mensaje mensaje-17 · chat chat-origen')).toBeVisible();
  expect(screen.getByText('Memoria general · Confirmado')).toBeVisible();
  expect(screen.getByText(/Seleccionado para el modelo.*v1.*chat-destino/)).toBeVisible();
});

it('selecciona y revoca un equipo local sin cambiar otros accesos ni incluir perfiles privados', async () => {
  const profiles = ['Dueño', 'Uno', 'Dos', 'Privado', 'Otro'].map((name) => ({
    id: name, name, description: '', instructions: '', starter: '', tools: null, created_at: 1, updated_at: 1,
    memory_scope: name === 'Privado' ? 'own' as const : 'shared-read' as const,
  }));
  const fact: AgentMemoryItem = {
    ...journal, kind: 'fact', title: 'Distancias', profile_id: 'Dueño', confidence: 'confirmed', shared_with_profiles: ['Otro', 'Uno'],
  };
  vi.mocked(agentApi.agentMemoryList).mockResolvedValue({ items: [fact] });
  const share = vi.spyOn(agentApi, 'agentMemoryShare').mockImplementation(async (_id, _version, ids) => ({
    item: { ...fact, shared_with_profiles: ids },
  }));
  render(<MemoryMenu profiles={profiles} sections={{ Dueño: 'Obra', Uno: 'Obra', Dos: 'Obra', Privado: 'Obra', Otro: 'Plan' }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Memoria del agente' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Compartir' }));
  const group = () => screen.getByRole('checkbox', { name: 'Equipo Obra' });
  expect(group()).toBePartiallyChecked();
  expect(screen.queryByRole('checkbox', { name: 'Privado' })).toBeNull();
  fireEvent.click(group());
  expect(group()).toBeChecked();
  expect(share).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Guardar acceso'));
  await screen.findByText('Compartido con Uno, Dos, Otro');
  expect(share).toHaveBeenLastCalledWith(fact.id, fact.version, ['Uno', 'Dos', 'Otro']);
  fireEvent.change(screen.getByLabelText('Filtrar por tipo de memoria'), { target: { value: 'shared' } });
  fireEvent.change(screen.getByLabelText('Buscar recuerdos'), { target: { value: 'obra' } });
  fireEvent.click(screen.getByText('Compartir'));
  fireEvent.click(group());
  fireEvent.click(screen.getByText('Guardar acceso'));
  await screen.findByText('No hay recuerdos que coincidan.');
  fireEvent.change(screen.getByLabelText('Buscar recuerdos'), { target: { value: 'Plan' } });
  await screen.findByText('Compartido con Otro');
  expect(share).toHaveBeenLastCalledWith(fact.id, fact.version, ['Otro']);
});

it('guarda los perfiles elegidos y puede revocar el acceso', async () => {
  const fact: AgentMemoryItem = {
    ...journal, id: 'fact', kind: 'fact', title: 'Unidades', content: 'Usa metros',
    profile_id: 'owner', confidence: 'confirmed',
  };
  vi.mocked(agentApi.agentMemoryList).mockResolvedValue({ items: [fact] });
  const share = vi.spyOn(agentApi, 'agentMemoryShare').mockImplementation(async (_id, _version, ids) => ({
    item: { ...fact, shared_with_profiles: ids },
  }));
  render(<MemoryMenu profiles={[{
    id: 'recipient', name: 'Revisor', description: '', instructions: '', starter: '',
    tools: null, created_at: 1, updated_at: 1,
  }]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Memoria del agente' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Compartir' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Revisor' }));
  fireEvent.click(screen.getByRole('button', { name: 'Guardar acceso' }));
  expect(await screen.findByText('Compartido con Revisor')).toBeVisible();
  expect(share).toHaveBeenLastCalledWith(fact.id, fact.version, ['recipient']);
  fireEvent.click(screen.getByRole('button', { name: 'Compartir' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Revisor' }));
  fireEvent.click(screen.getByRole('button', { name: 'Guardar acceso' }));
  await waitFor(() => expect(screen.queryByText('Compartido con Revisor')).toBeNull());
  expect(share).toHaveBeenLastCalledWith(fact.id, fact.version, []);
});

it('sube el trabajo que necesita al usuario y exige decir qué falta al marcarlo así', async () => {
  const work = (id: string, title: string, status: 'activo' | 'necesita_usuario', extra = {}): AgentMemoryItem => ({
    id, kind: 'workstream', title, status: 'active', reason: null, version: 1, updated_at: 1, content: `Detalle de ${title}`,
    workstream_status: status, next_step: 'Revisar anexos', source: { kind: 'agent' },
    versions: [{ version: 1, created_at: 1, source: { kind: 'agent' } }], ...extra,
  });
  vi.spyOn(agentApi, 'agentMemoryList').mockResolvedValue({ items: [
    work('w1', 'Entrega', 'activo'), work('w2', 'Contrato', 'necesita_usuario', { needs: 'El NIF del cliente' }),
  ] });
  const update = vi.spyOn(agentApi, 'agentMemoryUpdate').mockResolvedValue({ item: work('w1', 'Entrega', 'necesita_usuario') });
  await open();
  const titles = screen.getAllByText(/^(Entrega|Contrato)$/).map((node) => node.textContent);
  expect(titles).toEqual(['Contrato', 'Entrega']);
  expect(screen.getByText('Necesita tu ayuda: El NIF del cliente')).toBeInTheDocument();

  fireEvent.click(screen.getAllByText('Corregir')[1]);
  fireEvent.change(screen.getByLabelText('Estado del trabajo'), { target: { value: 'necesita_usuario' } });
  expect(screen.getByText('Guardar corrección')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Qué necesita de ti'), { target: { value: 'Tu firma' } });
  await act(async () => { fireEvent.click(screen.getByText('Guardar corrección')); });
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({
    id: 'w1', action: 'edit', workstream_status: 'necesita_usuario', needs: 'Tu firma',
  }));
});
