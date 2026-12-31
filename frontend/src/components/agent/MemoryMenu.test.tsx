import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentMemoryItem, type Consolidation } from '../../api/agentApi';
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

it('reserva la altura del panel desde la carga hasta que llegan los recuerdos', async () => {
  let finish!: (result: { items: AgentMemoryItem[] }) => void;
  vi.mocked(agentApi.agentMemoryList).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await open();
  const panel = screen.getByRole('dialog', { name: 'Memoria del agente' });
  expect(screen.getByText('Cargando memoria…')).toBeVisible();
  expect(panel.style.height).toBe('560px');
  await act(async () => finish({ items: [procedure] }));
  expect(screen.getByText(procedure.title)).toBeVisible();
  expect(panel.style.height).toBe('560px');
});

it('devuelve el foco al cerrar y permite interrumpir la salida sin recargar recuerdos', async () => {
  render(<MemoryMenu />);
  const button = screen.getByRole('button', { name: 'Memoria del agente' });
  button.focus();
  await act(async () => { fireEvent.click(button, { detail: 1 }); });
  const panel = screen.getByRole('dialog');
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  Object.defineProperty(panel, 'getAnimations', { value: () => [{ finished }] });
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar memoria' }));
  expect(button).toHaveFocus();
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(panel).toBeInTheDocument();
  expect(panel).toHaveAttribute('inert');
  fireEvent.click(button, { detail: 1 });
  await act(async () => finish());
  expect(screen.getByRole('dialog')).toBe(panel);
  expect(panel).not.toHaveAttribute('inert');
  expect(screen.getByRole('tab', { name: 'Recuerdos' })).toHaveFocus();
  expect(agentApi.agentMemoryList).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.mouseDown(document.body); });
  expect(panel).not.toBeInTheDocument();
});

it('limpia la búsqueda y el filtro juntos, y permite cerrar con el botón del panel', async () => {
  await open();
  const search = screen.getByLabelText('Buscar recuerdos');
  const kind = screen.getByLabelText('Filtrar por tipo de memoria');
  fireEvent.change(search, { target: { value: 'ausente' } });
  fireEvent.change(kind, { target: { value: 'journal' } });
  fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
  expect(search).toHaveValue('');
  expect(kind).toHaveValue('');
  expect(search).toHaveFocus();
  expect(screen.getByText(procedure.title)).toBeVisible();
  expect(agentApi.agentMemoryList).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar memoria' }));
  expect(screen.queryByRole('dialog', { name: 'Memoria del agente' })).toBeNull();
});

it('distingue un error de lectura de una memoria vacía y permite reintentar', async () => {
  vi.mocked(agentApi.agentMemoryList).mockRejectedValueOnce(new Error('Lectura interrumpida')).mockResolvedValue({ items: [] });
  await open();
  expect(screen.getByRole('alert')).toHaveTextContent('Lectura interrumpida');
  expect(screen.queryByText('El agente aún no ha guardado recuerdos.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByText('El agente aún no ha guardado recuerdos.')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('filtra organizaciones y restaura una versión antigua con su procedencia', async () => {
  const item: AgentMemoryItem = {
    ...journal, kind: 'fact', memory_type: 'organization', title: 'Taller', version: 3, origin_sessions: ['chat-uno'],
    versions: [1, 2, 3].map(version => ({ version, created_at: 1700000000000, content: 'Nombre ' + version,
      source: { kind: 'agent', session_id: 'chat-' + version } })),
  };
  vi.mocked(agentApi.agentMemoryList).mockResolvedValue({ items: [item, procedure] });
  const update = vi.spyOn(agentApi, 'agentMemoryUpdate').mockResolvedValue({ item });
  render(<MemoryMenu sessionId="actual" />);
  await act(async () => { fireEvent.click(screen.getByLabelText('Memoria del agente')); });
  fireEvent.change(screen.getByLabelText('Filtrar por tipo de memoria'), { target: { value: 'organization' } });
  expect(screen.queryByText(procedure.title)).toBeNull();
  fireEvent.click(screen.getByText('Historial de versiones'));
  expect(screen.getByText('Nombre 1')).toBeVisible();
  expect(screen.getByText(/chat-1/)).toBeVisible();
  await act(async () => { fireEvent.click(screen.getByText('Volver a v1')); });
  expect(update).toHaveBeenCalledWith({ id: 'j1', action: 'revert', version: 1, session_id: 'actual' });
});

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
  expect(screen.queryByText('Cómo funciona la memoria')).not.toBeInTheDocument();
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
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Borrar definitivamente' })[0]); });
  expect(remove).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Borrar definitivamente' })[0]); });
  expect(remove).toHaveBeenCalledWith('m1');
  expect(screen.queryByText('Informe mensual')).not.toBeInTheDocument();
});

it('avisa cuando no se puede verificar el origen del recuerdo', async () => {
  vi.mocked(agentApi.agentMemoryList).mockResolvedValue({ items: [{
    id: 'p1', kind: 'preference', title: 'Estilo', content: 'Breve y cálido', status: 'active', reason: null,
    version: 1, updated_at: 1, source: { kind: 'agent', session_id: 's1' },
    versions: [{ version: 1, created_at: 1, source: { kind: 'agent', session_id: 's1' } }],
  }] });
  await open();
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

it('presenta una lección repetida para confirmar antes de usar el procedimiento', async () => {
  const item = { ...procedure, confidence: 'inferred' as const,
    source: { ...procedure.source, via: 'reflection', journal_ids: ['j1', 'j2'] } };
  vi.mocked(agentApi.agentMemoryList).mockResolvedValue({ items: [item] });
  const update = vi.spyOn(agentApi, 'agentMemoryUpdate').mockResolvedValue({ item: { ...item, confidence: 'confirmed' } });
  await open();
  expect(screen.getByText(/Lección de 2 tareas/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith({ id: item.id, action: 'confirm' }));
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
  expect(screen.getAllByText('Consolidado a partir del diario')).toHaveLength(2);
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
  fireEvent.click(screen.getByText('Origen y uso'));
  expect(screen.getByText('Mensaje mensaje-17 · chat chat-origen')).toBeVisible();
  expect(screen.getByText('Semántica · Memoria general · Confirmado')).toBeVisible();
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

it('filtra por capa, muestra la evidencia y permite elegir un proyecto', async () => {
  const entity: AgentMemoryItem = {
    ...journal, id: 'e1', kind: 'entity', layer: 'semantic', title: 'Ribera', entity_type: 'obra', aliases: [],
  };
  const fact: AgentMemoryItem = {
    ...journal, id: 'f1', kind: 'fact', layer: 'semantic', title: 'Formato',
    source: { kind: 'agent', source_layer: 'episodic', journal_ids: ['j1'], evidence_ids: ['j1'] },
  };
  vi.mocked(agentApi.agentMemoryList).mockResolvedValue({ items: [entity, journal, fact, procedure] });
  const update = vi.spyOn(agentApi, 'agentMemoryUpdate').mockResolvedValue({ item: { ...entity, entity_type: 'proyecto' } });
  await open();
  const filter = screen.getByLabelText('Filtrar por tipo de memoria');
  fireEvent.change(filter, { target: { value: 'episodic' } });
  expect(screen.getByText(journal.title)).toBeVisible();
  expect(screen.queryByText(entity.title)).toBeNull();
  fireEvent.change(filter, { target: { value: 'procedural' } });
  expect(screen.getByText(procedure.title)).toBeVisible();
  expect(screen.queryByText(journal.title)).toBeNull();
  fireEvent.change(filter, { target: { value: 'semantic' } });
  fireEvent.click(within(screen.getByText(fact.title).closest('li')!).getByText('Origen y uso'));
  fireEvent.click(screen.getByText('Evidencia · Episódica'));
  expect(screen.getByText('Diario · j1')).toBeVisible();
  fireEvent.click(screen.getAllByText('Corregir')[0]);
  fireEvent.change(screen.getByLabelText('Tipo de entidad'), { target: { value: 'proyecto' } });
  await act(async () => { fireEvent.click(screen.getByText('Guardar corrección')); });
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ id: 'e1', entity_type: 'proyecto' }));
  fireEvent.change(filter, { target: { value: '' } });
  expect(screen.getByText(journal.title)).toBeVisible();
});

it('permite confirmar la lección junto a sus evidencias en Consolidaciones', async () => {
  vi.spyOn(agentApi, 'agentMemoryConsolidations').mockResolvedValue({ events: [{
    id: 'run', at: 1700000000000, profile_id: 'p', counts: {},
    actions: [{ id: 'entry', action: 'lesson', state: 'pending', title: 'Precisión de totales',
      evidence: [{ snippet: 'Dos decimales' }, { snippet: 'Corrección de totales' }] }],
  }] });
  const decide = vi.spyOn(agentApi, 'agentMemoryDecide').mockResolvedValue({ ok: true });
  await open();
  fireEvent.click(screen.getByRole('tab', { name: 'Consolidaciones' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar lección' }));
  await waitFor(() => expect(decide).toHaveBeenCalledWith('entry', 'accept'));
});

it('muestra evidencia, resuelve conflictos y permite revertir una acción de Consolidaciones', async () => {
  const event: Consolidation = {
    id: 'run', at: 1700000000000, profile_id: 'p', counts: { promoted: 1, obsoleted: 2 },
    actions: [
      { id: 'old', action: 'promoted', state: 'applied', title: 'Firma', evidence: [{ snippet: 'Firma como Ana' }] },
      { id: 'new', action: 'conflict', state: 'pending', title: 'Sede', previous: 'Quito', content: 'Lima', evidence: [] },
    ],
  };
  const history = vi.spyOn(agentApi, 'agentMemoryConsolidations').mockResolvedValue({ events: [event] });
  const decide = vi.spyOn(agentApi, 'agentMemoryDecide').mockResolvedValue({ ok: true });
  await open();
  fireEvent.click(screen.getByRole('tab', { name: 'Consolidaciones' }));
  expect(await screen.findByText('Firma como Ana')).toBeVisible();
  expect(screen.getByText(/2 suspendidos/)).toBeVisible();
  expect(screen.queryByText(/0 fusionados/)).toBeNull();
  const pending = screen.getByRole('button', { name: /Solo pendientes/ });
  fireEvent.click(pending);
  expect(pending).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByText('Firma como Ana')).toBeNull();
  expect(screen.getByText('Guardado')).toBeVisible();
  expect(screen.getByText('Propuesta')).toBeVisible();
  expect(screen.getByText('Quito')).toBeVisible();
  expect(screen.getByText('Lima')).toBeVisible();
  fireEvent.click(pending);
  expect(screen.getByText('Firma como Ana')).toBeVisible();
  expect(decide).not.toHaveBeenCalled();
  expect(screen.getByText(/¿Qué dato quieres conservar/)).toBeVisible();
  fireEvent.click(pending);
  history.mockResolvedValue({ events: [{
    ...event, actions: [event.actions[0], { ...event.actions[1], state: 'dismissed' }],
  }] });
  fireEvent.click(screen.getByRole('button', { name: 'Conservar anterior' }));
  await waitFor(() => expect(decide).toHaveBeenCalledWith('new', 'dismiss'));
  await waitFor(() => expect(history).toHaveBeenCalledTimes(2));
  expect(await screen.findByText('Descartado')).toBeVisible();
  expect(pending).not.toBeInTheDocument();
  expect(screen.getByText('Firma como Ana')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Revertir' }));
  await waitFor(() => expect(decide).toHaveBeenCalledWith('old', 'undo'));
  fireEvent.click(screen.getByRole('tab', { name: 'Recuerdos' }));
  expect(screen.getByLabelText('Buscar recuerdos')).toBeVisible();
});

it('separa el archivo y muestra cuántos cambios se aplicaron', async () => {
  vi.mocked(agentApi.agentMemoryList).mockResolvedValue({ items: [{ ...journal, status: 'archived' }] });
  vi.spyOn(agentApi, 'agentMemoryConsolidations').mockResolvedValue({ events: [{
    id: 'run', at: 1700000000000, profile_id: 'p', counts: { promoted: 1, archived: 1 }, actions: [],
  }] });
  await open();
  expect(screen.queryByText(journal.title)).toBeNull();
  fireEvent.change(screen.getByLabelText('Filtrar por tipo de memoria'), { target: { value: 'archived' } });
  expect(screen.getByText(journal.title)).toBeVisible();
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Recuerdos' }), { key: 'ArrowRight' });
  expect(await screen.findByText(/1 promovido ·/)).toBeVisible();
  expect(screen.getByRole('tab', { name: 'Consolidaciones' })).toHaveFocus();
});

it('muestra la captura, ordena la auditoría y restaura desde Cambios', async () => {
  const source = { kind: 'agent' as const, via: 'capture', session_id: 'obra', message_id: '12' };
  const item: AgentMemoryItem = { ...journal, kind: 'fact', confidence: 'inferred', version: 2, source,
    versions: [{ version: 1, created_at: 10, source, content: 'Lima' },
      { version: 2, created_at: 30, source, content: 'Piura' }] };
  vi.mocked(agentApi.agentMemoryList).mockResolvedValue({ items: [item] });
  vi.spyOn(agentApi, 'agentMemoryConsolidations').mockResolvedValue({ events: [{
    id: 'ev', at: 20, profile_id: 'p', counts: {},
    actions: [{ action: 'archived', title: 'Otro', evidence: [], state: 'applied' }],
  }] });
  const update = vi.spyOn(agentApi, 'agentMemoryUpdate').mockResolvedValue({ item });
  await open();
  fireEvent.click(screen.getByText('Origen y uso'));
  expect(screen.getByText('Captura automática · inferido de tu mensaje')).toBeVisible();
  expect(screen.getByText('Mensaje 12 · chat obra')).toBeVisible();
  fireEvent.click(screen.getByRole('tab', { name: 'Cambios' }));
  await screen.findByText('Archivado · Otro');
  expect(screen.getAllByRole('heading').map(h => h.textContent)).toEqual([
    'Visita de obra · v2', 'Archivado · Otro', 'Visita de obra · v1',
  ]);
  expect(screen.getByText('− Lima')).toBeVisible();
  expect(screen.getByText('+ Piura')).toBeVisible();
  const search = screen.getByRole('searchbox', { name: 'Buscar cambios' });
  fireEvent.change(search, { target: { value: 'CONSOLIDACION' } });
  expect(screen.queryByText('Visita de obra · v2')).toBeNull();
  expect(screen.getByText('Archivado · Otro')).toBeVisible();
  fireEvent.change(search, { target: { value: 'sin coincidencias' } });
  expect(screen.getByText('No hay cambios que coincidan.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }));
  expect(search).toHaveFocus();
  expect(screen.getByText('Visita de obra · v2')).toBeVisible();
  expect(agentApi.agentMemoryConsolidations).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Restaurar esta versión'));
  await waitFor(() => expect(update).toHaveBeenCalledWith({ id: item.id, action: 'revert', version: 1 }));
});
