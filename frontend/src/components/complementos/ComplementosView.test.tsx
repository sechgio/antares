import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import { connectionsApi, type ConnectionProviderSpec } from '../../api/connectionsApi';
import { mcpApi } from '../../api/mcpApi';
import bundledCatalog from '../../../../shared/connections-catalog.json';
import ComplementosView from './ComplementosView';
import SkillHistory from './SkillHistory';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm: vi.fn() }) }));

const provider = (id: string, label: string, connected: boolean): ConnectionProviderSpec => ({
  id, label, description: `Usa ${label}`, docs: '', auth_type: 'oauth_pkce', requires_client_secret: false, scopes: [],
  redirect_hint: '', provider: id, category: 'desarrollo', configured: true, connected,
});

beforeEach(() => {
  vi.restoreAllMocks(); addToast.mockClear();
  vi.spyOn(connectionsApi, 'connectionsProviders').mockResolvedValue({
    providers: [provider('github', 'GitHub', true), provider('slack', 'Slack', false)],
    categories: [{ id: 'desarrollo', label: 'Desarrollo' }],
  });
  vi.spyOn(mcpApi, 'mcpServersList').mockResolvedValue({ servers: [] });
});

it('reserva por categoría las mismas filas que contiene el catálogo incluido', async () => {
  render(<ComplementosView />);
  const placeholder = screen.getByLabelText('Cargando complementos');
  const counts = bundledCatalog.categories.map(({ id }) =>
    Object.values(bundledCatalog.providers).filter((provider) => provider.category === id).length,
  );
  expect(Array.from(placeholder.children, (group) => group.lastElementChild?.childElementCount)).toEqual(counts);
  expect(screen.getByLabelText('Cargando servidores MCP')).toHaveAttribute('aria-busy', 'true');
  await screen.findByRole('region', { name: 'Desarrollo' });
  expect(placeholder).not.toBeInTheDocument();
});

it('lista el catálogo, filtra los conectados y abre el detalle desde Instalados', async () => {
  render(<ComplementosView />);
  const catalog = await screen.findByRole('region', { name: 'Desarrollo' });
  expect(within(catalog).getByText('Slack')).toBeInTheDocument();
  const installed = screen.getByRole('list', { name: 'Complementos instalados' });
  expect(within(installed).queryByText('Slack')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /^Conectados/ }));
  expect(within(catalog).queryByText('Slack')).not.toBeInTheDocument();

  fireEvent.click(within(installed).getByRole('button', { name: 'GitHub' }));
  expect(await screen.findByLabelText('Detalle de GitHub')).toBeInTheDocument();
});

it('muestra las habilidades del agente sin cargar sus instrucciones', async () => {
  const list = vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({
    skills: [{ id: 'a'.repeat(24), name: 'pdf-review', description: 'Revisa documentos PDF' }],
    library: 'C:/skills', warnings: ['rota: encabezado inválido'], truncated: false,
  });
  render(<ComplementosView />);
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Personalizar' })).getByRole('button', { name: 'Habilidades' }));
  const skills = await screen.findByRole('region', { name: 'Habilidades disponibles' });
  expect(within(skills).getByText('pdf-review')).toBeInTheDocument();
  expect(screen.getByRole('note', { name: 'Habilidades omitidas' })).toHaveTextContent('rota: encabezado inválido');
  expect(screen.queryByRole('textbox', { name: 'Buscar complementos' })).not.toBeInTheDocument();

  fireEvent.change(screen.getByRole('textbox', { name: 'Buscar habilidades' }), { target: { value: 'excel' } });
  expect(screen.getByText('Sin resultados para «excel».')).toBeInTheDocument();
  expect(list).toHaveBeenCalledTimes(1);
});

it('crea una habilidad nueva y refresca el catálogo', async () => {
  const list = vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({
    skills: [], library: 'C:/skills', warnings: [], truncated: false,
  });
  const create = vi.spyOn(agentApi, 'agentSkillCreate').mockResolvedValue({
    skill: { id: 'b'.repeat(24), name: 'critico-docs', description: 'Revisión crítica de documentos' },
  });
  render(<ComplementosView />);
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Personalizar' })).getByRole('button', { name: 'Habilidades' }));
  await screen.findByText('Todavía no hay habilidades instaladas.');

  fireEvent.click(screen.getByRole('button', { name: 'Nueva habilidad' }));
  fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Critico Docs!' } });
  fireEvent.change(screen.getByLabelText('Descripción'), { target: { value: 'Revisión crítica de documentos' } });
  fireEvent.change(screen.getByLabelText('Instrucciones (opcional)'), { target: { value: 'Revisa cada página.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Crear habilidad' }));

  await waitFor(() => expect(create).toHaveBeenCalledWith({
    name: 'critico-docs', description: 'Revisión crítica de documentos', body: 'Revisa cada página.',
  }));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
});

it('normaliza las vocales acentuadas al crear una habilidad', async () => {
  vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({
    skills: [], library: 'C:/skills', warnings: [], truncated: false,
  });
  const create = vi.spyOn(agentApi, 'agentSkillCreate').mockResolvedValue({
    skill: { id: 'c'.repeat(24), name: 'analisis-de-pdf', description: 'Analiza documentos PDF' },
  });
  render(<ComplementosView />);
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Personalizar' })).getByRole('button', { name: 'Habilidades' }));
  await screen.findByText('Todavía no hay habilidades instaladas.');

  fireEvent.click(screen.getByRole('button', { name: 'Nueva habilidad' }));
  fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Análisis de PDF' } });
  fireEvent.change(screen.getByLabelText('Descripción'), { target: { value: 'Analiza documentos PDF' } });
  fireEvent.click(screen.getByRole('button', { name: 'Crear habilidad' }));

  await waitFor(() => expect(create).toHaveBeenCalledWith({
    name: 'analisis-de-pdf', description: 'Analiza documentos PDF',
  }));
});


it('permite reintentar si falla la confirmación protegida sin actualizar el catálogo', async () => {
  const skill = { id: '1'.repeat(24), review_id: '2'.repeat(24), review_status: 'pending' as const,
    name: 'resumen', description: 'Resume documentos' };
  const list = vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({
    skills: [skill], library: 'C:/skills', warnings: [], truncated: false,
  });
  const hash = 'a'.repeat(64);
  vi.spyOn(agentApi, 'agentSkillReview').mockResolvedValue({ review: { skill, hash, pending: true, files: [] } });
  const approve = vi.spyOn(agentApi, 'agentSkillApprove')
    .mockRejectedValueOnce(new Error('No se pudo confirmar'))
    .mockResolvedValueOnce({ skill, approved: false });
  render(<ComplementosView />);
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Personalizar' })).getByRole('button', { name: 'Habilidades' }));
  const trigger = await screen.findByRole('button', { name: /Revisar$/ });
  fireEvent.click(trigger);
  await waitFor(() => expect(addToast).toHaveBeenCalledWith({ type: 'error', message: 'No se pudo confirmar' }));
  expect(trigger).toBeEnabled();
  fireEvent.click(trigger);
  await waitFor(() => expect(approve).toHaveBeenCalledTimes(2));
  expect(approve).toHaveBeenLastCalledWith(skill.review_id, hash);
  expect(list).toHaveBeenCalledTimes(1);
  expect(addToast).toHaveBeenCalledTimes(1);
});

it('abre una sola revisión protegida y actualiza el catálogo solo al aprobar la versión revisada', async () => {
  const skill = { id: 'c'.repeat(24), review_id: 'd'.repeat(24), review_status: 'pending' as const, name: 'pdf-review', description: 'Revisa documentos PDF' };
  const list = vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({
    skills: [skill], library: 'C:/skills', warnings: [], truncated: false,
  });
  const hash = 'e'.repeat(64);
  const review = vi.spyOn(agentApi, 'agentSkillReview').mockResolvedValue({
    review: { skill, hash, pending: true, files: [] },
  });
  const approve = vi.spyOn(agentApi, 'agentSkillApprove')
    .mockRejectedValueOnce(new Error('Acción cancelada'))
    .mockResolvedValue({ skill: { ...skill, review_status: 'approved' }, approved: true });
  render(<ComplementosView />);
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Personalizar' })).getByRole('button', { name: 'Habilidades' }));
  const trigger = await screen.findByRole('button', { name: /Revisar$/ });
  trigger.focus();
  fireEvent.click(trigger);
  await waitFor(() => expect(approve).toHaveBeenCalledWith(skill.review_id, hash));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(trigger).toHaveFocus();
  expect(list).toHaveBeenCalledTimes(1);
  expect(addToast).not.toHaveBeenCalled();

  fireEvent.click(trigger);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  expect(approve).toHaveBeenCalledTimes(2);
  expect(review).toHaveBeenCalledWith(skill.review_id);
  expect(addToast).toHaveBeenCalledWith({ type: 'success', message: 'Habilidad «pdf-review» aprobada' });
});

it('agrupa las pendientes y filtra por estado de revisión', async () => {
  vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({
    skills: [
      { id: 'f'.repeat(24), name: 'pdf-review', description: 'Revisa PDF', review_status: 'pending' },
      { id: 'g'.repeat(24), name: 'minutas', description: 'Redacta minutas', review_status: 'approved', provenance: 'library' },
    ],
    library: 'C:/skills', warnings: [], truncated: false,
  });
  render(<ComplementosView />);
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Personalizar' })).getByRole('button', { name: 'Habilidades' }));
  const skills = await screen.findByRole('region', { name: 'Habilidades disponibles' });
  expect(within(skills).getByRole('heading', { name: /Pendientes de revisión/ })).toBeInTheDocument();
  expect(within(skills).getByText('Biblioteca')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /^Pendientes/ }));
  expect(within(skills).getByText('pdf-review')).toBeInTheDocument();
  expect(within(skills).queryByText('minutas')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /^Activas/ }));
  expect(screen.queryByText('pdf-review')).not.toBeInTheDocument();
  expect(screen.getByText('minutas')).toBeInTheDocument();
});

it('abre el detalle de una habilidad activa con su origen y ubicación', async () => {
  vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({
    skills: [{
      id: 'g'.repeat(24), name: 'minutas', description: 'Redacta minutas', review_status: 'approved',
      provenance: 'library', location: 'C:/skills/minutas/SKILL.md',
    }],
    library: 'C:/skills', warnings: [], truncated: false,
  });
  const review = vi.spyOn(agentApi, 'agentSkillReview').mockResolvedValue({
    review: { skill: { id: 'g'.repeat(24), name: 'minutas', description: 'Redacta minutas' },
      hash: 'f'.repeat(64), pending: false, files: [], body: '## Pasos' },
  });
  render(<ComplementosView />);
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Personalizar' })).getByRole('button', { name: 'Habilidades' }));
  fireEvent.click(await screen.findByRole('button', { name: /minutas/ }));

  const dialog = await screen.findByRole('dialog', { name: 'minutas' });
  expect(within(dialog).getByText('C:/skills/minutas/SKILL.md')).toBeInTheDocument();
  expect(within(dialog).getByText('Biblioteca')).toBeInTheDocument();
  expect(review).toHaveBeenCalledWith('g'.repeat(24));
  expect(screen.queryByRole('button', { name: 'Aprobar habilidad' })).toBeNull();
});

it.each(['approve','edit','dismiss'] as const)('revisa el borrador y confirma la decisión %s con su hash',async action=>{
 const row={source_layer:'procedural' as const,evidence_ids:['proc-1','run-2'],name:'cierre-mensual',description:'Conciliar el padrón',hash:'b'.repeat(64),key:'a'.repeat(64),content:'## Pasos\nComparar importes',frequency:3,last:1700000000000,sessions:3,verified:2,diff:'-Anterior\n+Nuevo'};
 vi.spyOn(agentApi,'agentSkillsList').mockResolvedValue({skills:[],library:'',warnings:[],truncated:false,suggestions:[row]});
 const decide=vi.spyOn(agentApi,'agentSkillDecide').mockResolvedValue({approved:action!=='dismiss'});
 render(<ComplementosView/>);
 fireEvent.click(within(screen.getByRole('complementary',{name:'Personalizar'})).getByRole('button',{name:'Habilidades'}));
 const section=await screen.findByRole('region',{name:'Sugeridas'});
 expect(section).toHaveTextContent('3 sesiones');
 fireEvent.click(within(section).getByRole('button',{name:/cierre-mensual/}));
 const dialog=within(section).getByRole('region',{name:row.name});
 expect(dialog).toHaveTextContent('Comparar importes');
 fireEvent.click(within(dialog).getByText('Evidencia · Procedimental'));
 expect(dialog).toHaveTextContent('proc-1 · run-2');
 expect(dialog).toHaveTextContent('Anterior');
 if(action==='edit'){
   fireEvent.click(within(dialog).getByRole('button',{name:'Editar y aprobar'}));
   fireEvent.change(within(dialog).getByRole('textbox'),{target:{value:'Contenido revisado'}});
 }
 expect(decide).not.toHaveBeenCalled();
 fireEvent.click(within(dialog).getByRole('button',{name:action==='dismiss'?'Descartar':action==='edit'?'Guardar y aprobar':'Aprobar'}));
 await waitFor(()=>expect(decide).toHaveBeenCalledWith({key:row.key,hash:row.hash,action,...(action==='edit'&&{content:'Contenido revisado'})}));
});

it('espera tres resultados en ambas versiones e identifica mejoras y empates', () => {
  const restore = vi.fn();
  const version = (number: number, uses: number, successes: number) => ({
    number, hash: String(number).repeat(64), approved_at: 1000, origin: 'user' as const,
    metrics: { uses, successes, corrections: 0, measured: 0, tokens: 0 },
  });
  const { rerender } = render(<SkillHistory restore={restore} versions={[version(1, 2, 2), version(2, 3, 1)]} />);
  expect(screen.getByText(/al menos 3 usos/)).toBeVisible();
  rerender(<SkillHistory restore={restore} versions={[version(1, 3, 1), version(2, 2, 2)]} />);
  expect(screen.getByText(/al menos 3 usos/)).toBeVisible();
  rerender(<SkillHistory restore={restore} versions={[version(1, 3, 1), version(2, 3, 2)]} />);
  expect(screen.getByText(/mejoró/)).toBeVisible();
  rerender(<SkillHistory restore={restore} versions={[version(1, 3, 2), version(2, 6, 4)]} />);
  expect(screen.getByText(/se mantuvo/)).toBeVisible();
  expect(restore).not.toHaveBeenCalled();
});

it('compara las métricas y permite revisar o cancelar la restauración antes de guardar', async () => {
  const skill = { id: 'a'.repeat(24), name: 'resumen', description: 'Resume', author: 'Ana' };
  const hash = 'b'.repeat(64);
  const metrics = { uses: 4, successes: 4, measured: 3, tokens: 360, corrections: 0 };
  const versions = [
    { number: 1, hash: 'a'.repeat(64), origin: 'repetition' as const, approved_at: 1000, metrics,
      description: 'Resume todo', body: 'Incluye las notas.' },
    { number: 2, hash, origin: 'corrections' as const, approved_at: 2000,
      metrics: { ...metrics, successes: 2, corrections: 2, tokens: 690 } },
  ];
  const review = { skill, hash, pending: false, editable: true, files: [], body: 'Omite las notas.', versions };
  vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({ skills: [skill], library: '', warnings: [], truncated: false });
  vi.spyOn(agentApi, 'agentSkillReview').mockResolvedValue({ review });
  const save = vi.spyOn(agentApi, 'agentSkillCreate').mockResolvedValue({ skill });
  render(<ComplementosView />);
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Personalizar' })).getByRole('button', { name: 'Habilidades' }));
  fireEvent.click(await screen.findByRole('button', { name: /resumen/ }));
  const current = within(await screen.findByLabelText('Versión 2'));
  expect(current.getByText('230')).toBeVisible();
  expect(current.getByText('2')).toBeVisible();
  expect(screen.getByText(/empeoró.*Considera volver a la versión 1/)).toBeVisible();
  const restore = () => {
    fireEvent.click(screen.getByText('Historial de versiones'));
    expect(within(screen.getByLabelText('Versión 1')).getByText('120')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar versión 1' }));
  };
  restore();
  fireEvent.click(screen.getByRole('button', { name: 'Volver al historial' }));
  restore();
  expect(screen.getByRole('group', { name: 'Cambios del archivo' })).toHaveTextContent('Incluye las notas.');
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Aprobar restauración' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({
    name: 'resumen', description: 'Resume todo', body: 'Incluye las notas.', expected_revision_id: hash,
  }));
});

it('renderiza las instrucciones, prepara una prueba y muestra diferencias antes de aprobar la edición', async () => {
  const skill = { id: 'b'.repeat(24), name: 'minutas', description: 'Resume', provenance: 'library' };
  const hash = 'a'.repeat(64);
  vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({ skills: [skill], library: '', warnings: [], truncated: false });
  vi.spyOn(agentApi, 'agentSkillReview').mockResolvedValue({
    review: { skill, hash, pending: false, files: [], editable: true, body: '## Pasos\nLee.' },
  });
  const save = vi.spyOn(agentApi, 'agentSkillCreate').mockResolvedValue({ skill });
  const trial = vi.fn();
  render(<ComplementosView onTrySkill={trial} />);
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Personalizar' })).getByRole('button', { name: 'Habilidades' }));
  const open = async () => fireEvent.click(await screen.findByRole('button', { name: /minutas/ }));
  await open();
  expect(await screen.findByRole('heading', { name: 'Pasos' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Probar' }));
  expect(trial).toHaveBeenCalledWith(skill);
  await open();
  fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));
  fireEvent.change(screen.getByLabelText('Instrucciones'), { target: { value: 'Resume.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ver cambios' }));
  expect(screen.getByText('Lee.')).toBeVisible();
  expect(screen.getByText('Resume.')).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Aprobar versión' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({
    name: 'minutas', description: 'Resume', body: 'Resume.', expected_revision_id: hash,
  }));
});
