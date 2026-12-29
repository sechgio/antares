import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import { connectionsApi, type ConnectionProviderSpec } from '../../api/connectionsApi';
import { mcpApi } from '../../api/mcpApi';
import bundledCatalog from '../../../../shared/connections-catalog.json';
import ComplementosView from './ComplementosView';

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


it('muestra el diff de una habilidad pendiente y la aprueba con su hash', async () => {
  const skill = { id: 'd'.repeat(24), review_id: 'd'.repeat(24), review_status: 'pending' as const, name: 'pdf-review', description: 'Revisa documentos PDF' };
  vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({
    skills: [skill], library: 'C:/skills', warnings: [], truncated: false,
  });
  const review = vi.spyOn(agentApi, 'agentSkillReview').mockResolvedValue({
    review: {
      skill, hash: 'e'.repeat(64), pending: true,
      files: [{ path: 'SKILL.md', status: 'modified', preview: '-Antes\n+Instrucción nueva', truncated: false, added_lines: 1, removed_lines: 1 }],
    },
  });
  const approve = vi.spyOn(agentApi, 'agentSkillApprove').mockResolvedValue({ skill: { ...skill, review_status: 'approved' }, approved: true });
  render(<ComplementosView />);
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Personalizar' })).getByRole('button', { name: 'Habilidades' }));
  fireEvent.click(await screen.findByRole('button', { name: /Revisar$/ }));

  expect(await screen.findByText('Revisar habilidad')).toBeInTheDocument();
  expect(screen.getByText('Instrucción nueva')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Aprobar habilidad' }));
  await waitFor(() => expect(approve).toHaveBeenCalledWith(skill.id, 'e'.repeat(64)));
  expect(review).toHaveBeenCalledWith(skill.id);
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
  const review = vi.spyOn(agentApi, 'agentSkillReview');
  render(<ComplementosView />);
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Personalizar' })).getByRole('button', { name: 'Habilidades' }));
  fireEvent.click(await screen.findByRole('button', { name: /minutas/ }));

  const dialog = await screen.findByRole('dialog', { name: 'minutas' });
  expect(within(dialog).getByText('C:/skills/minutas/SKILL.md')).toBeInTheDocument();
  expect(within(dialog).getByText('Biblioteca')).toBeInTheDocument();
  expect(review).not.toHaveBeenCalled();
});

it.each(['approve','edit','dismiss'] as const)('revisa el borrador y confirma la decisión %s con su hash',async action=>{
 const row={name:'cierre-mensual',description:'Conciliar el padrón',hash:'b'.repeat(64),key:'a'.repeat(64),content:'## Pasos\nComparar importes',frequency:3,last:1700000000000,sessions:3,verified:2,diff:'-Anterior\n+Nuevo'};
 vi.spyOn(agentApi,'agentSkillsList').mockResolvedValue({skills:[],library:'',warnings:[],truncated:false,suggestions:[row]});
 const decide=vi.spyOn(agentApi,'agentSkillDecide').mockResolvedValue({approved:action!=='dismiss'});
 render(<ComplementosView/>);
 fireEvent.click(within(screen.getByRole('complementary',{name:'Personalizar'})).getByRole('button',{name:'Habilidades'}));
 const section=await screen.findByRole('region',{name:'Sugeridas'});
 expect(section).toHaveTextContent('3 sesiones');
 fireEvent.click(within(section).getByRole('button',{name:/cierre-mensual/}));
 const dialog=screen.getByRole('dialog');
 expect(dialog).toHaveTextContent('Comparar importes');
 expect(dialog).toHaveTextContent('Anterior');
 if(action==='edit'){
   fireEvent.click(within(dialog).getByRole('button',{name:'Editar y aprobar'}));
   fireEvent.change(within(dialog).getByRole('textbox'),{target:{value:'Contenido revisado'}});
 }
 expect(decide).not.toHaveBeenCalled();
 fireEvent.click(within(dialog).getByRole('button',{name:action==='dismiss'?'Descartar':action==='edit'?'Guardar y aprobar':'Aprobar'}));
 await waitFor(()=>expect(decide).toHaveBeenCalledWith({key:row.key,hash:row.hash,action,...(action==='edit'&&{content:'Contenido revisado'})}));
});
