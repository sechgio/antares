import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import contract from '../../../../shared/agent-plan.json';
import { agentApi, type AgentMessage, type AgentPanel, type MailDraftPreview } from '../../api/agentApi';
import { AGENT_PLAN_STATUSES } from '../../api/agentPlan';
import { ApprovalCard, AssistantTurn, MessageRow, groupTurns, placeArtifacts, placePanels, stepsSummary } from './AgentTimeline';
import { thinkingPhrase } from './statusPhrase';
import { FilePreviewContext } from './filePreviewContext';
import { MentionablesContext } from './agentMentions';
import { LivingHost } from './LivingUiCard';
import { skillName } from './ToolCallStep';

it('advierte del secreto en el chat y oculta su valor', () => {
  const { container, rerender } = render(<MessageRow msg={{ role: 'user', ts: 1, content: 'Guarda mi contraseña 1234' }} />);
  expect(screen.getByRole('alert')).toHaveTextContent('Quedó en el historial del chat');
  expect(container.textContent).not.toContain('1234');
  rerender(<MessageRow msg={{ role: 'user', ts: 2, content: '¿Cómo cambio mi contraseña?' }} />);
  expect(screen.queryByRole('alert')).toBeNull();
  rerender(<MessageRow msg={{ role: 'user', ts: 3, content: 'Referencia 1234567890123' }} />);
  expect(screen.queryByRole('alert')).toBeNull();
  rerender(<MessageRow msg={{ role: 'user', ts: 4, content: 'Mi tarjeta 1234567890123' }} />);
  expect(screen.getByRole('alert')).toBeVisible();
  expect(container.textContent).not.toContain('1234567890123');
});

it('conserva los archivos junto al mensaje y abre su vista previa sin mostrar rutas internas', () => {
  const preview = vi.fn();
  const { container, rerender } = render(<FilePreviewContext.Provider value={preview}><MessageRow msg={{
    role: 'user', content: 'Compara los NIS de este Excel.', ts: 1,
    attachments: [{ path: 'C:\\datos\\CUADRO OT HIDRO DVD 29.xlsx', folder: false }, { path: 'C:\\fotos', folder: true }],
  }} /></FilePreviewContext.Provider>);
  const files = screen.getByLabelText('Archivos del mensaje');
  expect(files).toHaveTextContent('CUADRO OT HIDRO DVD 29.xlsxHoja de cálculo');
  expect(files).toHaveTextContent('fotosCarpeta');
  expect(screen.getByText('Compara los NIS de este Excel.')).toBeVisible();
  expect(container.textContent).not.toContain('C:\\datos');
  fireEvent.click(within(files).getByRole('button', { name: 'Previsualizar CUADRO OT HIDRO DVD 29.xlsx' }));
  expect(preview).toHaveBeenCalledExactlyOnceWith('C:\\datos\\CUADRO OT HIDRO DVD 29.xlsx');
  expect(within(files).getByRole('button', { name: 'Previsualizar fotos' })).toBeDisabled();
  rerender(<MessageRow msg={{ role: 'user', content: 'Mensaje anterior sin adjuntos.', ts: 1 }} />);
  expect(screen.queryByLabelText('Archivos del mensaje')).toBeNull();
  expect(screen.getByText('Mensaje anterior sin adjuntos.')).toBeVisible();
});

it('muestra las menciones del mensaje enviado como chips con nombre en vez del id', () => {
  const profile = { id: '364990fa188b', name: 'Revisor' } as never;
  const connectors = [{ mention: 'drive', label: 'Google Drive', detail: '', brand: 'google' }];
  const { container } = render(<MentionablesContext.Provider value={{ profiles: [profile], connectors }}><MessageRow msg={{
    role: 'user', content: '@bot:364990fa188b revisa @drive y `@bot:364990fa188b`', ts: 1,
  }} /></MentionablesContext.Provider>);
  const chips = container.querySelectorAll('.agent-mention');
  expect(Array.from(chips, (chip) => chip.textContent)).toEqual(['Revisor', 'Google Drive']);
  expect(container.textContent).toBe('Revisor revisa Google Drive y `@bot:364990fa188b`');
});

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));

it('abre la ficha del proveedor desde un bloqueo de conexión en la vista Normal', () => {
  const onOpenModule = vi.fn();
  const result = JSON.stringify({ error: 'Conecta tu cuenta de Google.', code: 'connection_required', provider: 'google' });
  render(<AssistantTurn compact onOpenModule={onOpenModule} messages={[{ role: 'assistant', content: '', ts: 1, tool_calls: [
    { id: 'mail', name: 'gmail_search', channel: 'cloud', params: {}, gated: false, status: 'failed', result },
    { id: 'drive', name: 'gdrive_search', channel: 'cloud', params: {}, gated: false, status: 'failed', result },
    { id: 'mcp', name: 'mcp__demo__buscar', channel: 'mcp', params: {}, gated: true, status: 'failed', result },
    { id: 'calendar', name: 'github_run_get', channel: 'cloud', params: {}, gated: false, status: 'denied', result: 'Bloqueado por el usuario' },
    { id: 'outlook', name: 'outlook_get', channel: 'cloud', params: {}, gated: false, status: 'failed', result: '{"error":"Microsoft rechazó la operación"}' },
  ] }]} />);
  expect(screen.getByText('Conecta tu cuenta de Google.')).toBeVisible();
  expect(screen.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Conectar Google' }));
  expect(onOpenModule).toHaveBeenCalledExactlyOnceWith('complementos', 'google');
});

const reviewedMail: MailDraftPreview = {
  draft_id: 'gmail:abc', provider: 'gmail', account: 'bot@example.com',
  to: ['ana@example.com'], cc: ['carlos@example.com'], bcc: ['privado@example.com'],
  subject: 'Informe', body: 'Revisa el informe adjunto.', body_type: 'text',
  attachments: [{ name: 'informe.pdf', size: 123, type: 'application/pdf', sha256: 'a'.repeat(64) }],
  sha256: 'b'.repeat(64),
};

it('muestra el borrador guardado en la vista Normal', () => {
  render(<AssistantTurn compact messages={[{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'draft', name: 'mail_draft', channel: 'mensajes', params: {}, gated: false, status: 'done',
    result: JSON.stringify({ mail_draft: reviewedMail }),
  }] }]} />);
  expect(screen.getByText(/No se envió el correo/)).toBeVisible();
  const preview = screen.getByRole('region', { name: 'Borrador de correo' });
  expect(within(preview).getByText(reviewedMail.to[0])).toBeVisible();
  expect(within(preview).getByText(reviewedMail.body)).toBeVisible();
  expect(within(preview).getByText(/informe.pdf/)).toBeVisible();
});

it('muestra los datos exactos del envío y permite aprobar solo esa revisión', () => {
  const onDecide = vi.fn();
  render(<ApprovalCard onDecide={onDecide} onRule={vi.fn()} approval={{
    id: 'review', session_id: 'session', call_id: 'send', method: 'mail_send',
    params: { draft_id: reviewedMail.draft_id }, status: 'pending', created_at: 1, decided_at: null,
    channel: 'mensajes', context: { mail_draft: reviewedMail },
  }} />);
  expect(screen.getByLabelText('Cc')).toHaveValue(reviewedMail.cc[0]);
  expect(screen.getByLabelText('Cco')).toHaveValue(reviewedMail.bcc[0]);
  expect(screen.getByLabelText('Asunto')).toHaveValue(reviewedMail.subject);
  expect(screen.getByLabelText('Cuerpo')).toHaveValue(reviewedMail.body);
  fireEvent.click(screen.getByLabelText('Ver detalles de la acción'));
  expect(screen.getByText(reviewedMail.sha256)).toBeVisible();
  expect(screen.getByText(reviewedMail.attachments[0].sha256)).toBeVisible();
  expect(screen.queryByRole('button', { name: /Permitir siempre/ })).toBeNull();
  expect(onDecide).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Cuerpo'), { target: { value: 'Editado' } });
  const send = screen.getByRole('button', { name: 'Enviar' });
  fireEvent.click(send);
  fireEvent.click(send);
  expect(onDecide).toHaveBeenCalledExactlyOnceWith('review', true, { message: expect.objectContaining({ body: 'Editado' }) });
});

it('muestra el descubrimiento y la lectura de skills en la traza', () => {
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [
    { id: 'list', name: 'skills_list', params: {}, status: 'done', gated: false, result: '{"skills":[]}' },
    { id: 'read', name: 'skills_read', params: { skill_id: 'skill' }, status: 'done', gated: false,
      result: '{"name":"pdf-review","content":"Revisa las firmas"}' },
  ] }} />);
  expect(screen.getByText('Buscar skills disponibles')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Leer una skill'));
  expect(screen.getByText(/Revisa las firmas/)).toBeInTheDocument();
});

it('conserva el texto de una skill sin JSON y propaga los fallos inesperados del lector', () => {
  const call = {
    id: 'read', name: 'skills_read', params: { skill_id: 'pdf-review' }, status: 'done' as const, gated: false,
    result: 'Salida sin estructura',
  };
  expect(skillName(call)).toBe('pdf-review');
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [call] }} />);
  fireEvent.click(screen.getByText('Leer una skill'));
  expect(screen.getByText(call.result)).toBeVisible();

  const parse = vi.spyOn(JSON, 'parse').mockImplementationOnce(() => { throw new RangeError('Límite excedido'); });
  try {
    expect(() => skillName(call)).toThrow(RangeError);
  } finally {
    parse.mockRestore();
  }
});

it('presenta el catálogo de skills con procedencia, límites y advertencias', () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const result = JSON.stringify({ skills: [
    { id: 'local', name: 'pdf-review', description: 'Revisa firmas', location: 'C:\\skills\\pdf-review\\SKILL.md' },
    { id: 'attached', name: 'pdf-review', description: 'Revisa márgenes', location: 'C:\\proyecto\\pdf-review\\SKILL.md' },
  ], total: 4, truncated: true, library: 'C:\\skills', warnings: ['Una skill no tiene descripción'], notice: 'No concede permisos.' });
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'list', name: 'skills_list', params: {}, status: 'done', gated: false, result,
  }] }} />);
  fireEvent.click(screen.getByText('Buscar skills disponibles'));
  expect(screen.getByText('2 de 4 skills · catálogo parcial')).toBeVisible();
  expect(screen.getAllByText('pdf-review')).toHaveLength(2);
  expect(screen.getByText('Revisa firmas')).toBeVisible();
  expect(screen.getByText('C:\\proyecto\\pdf-review\\SKILL.md')).toBeVisible();
  expect(screen.getByText('Biblioteca local: C:\\skills')).toBeVisible();
  expect(screen.getByText('Una skill no tiene descripción')).toBeVisible();
  expect(screen.getByText('No concede permisos.')).toBeVisible();
  fireEvent.click(screen.getByText('Datos originales'));
  expect(screen.getByText(result)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Copiar json' }));
  expect(writeText).toHaveBeenCalledWith(result);
});

it('distingue una lectura parcial de una completa y muestra el contenido sin ejecutar HTML', () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const content = '<img src=x onerror=alert(1)>\nRevisa las firmas';
  const message = (nextOffset: number | null) => ({ role: 'assistant' as const, content: '', ts: 1, tool_calls: [{
    id: 'read', name: 'skills_read', params: { skill_id: 'skill' }, status: 'done' as const, gated: false,
    result: JSON.stringify({ name: 'pdf-review', file_path: 'references/firmas.md', content, offset: 4000,
      total_chars: 8000, next_offset: nextOffset, notice: 'Solo lectura.' }),
  }] });
  const { container, rerender } = render(<MessageRow msg={message(8000)} />);
  fireEvent.click(screen.getByText('Leer una skill'));
  expect(screen.getAllByText('pdf-review')).toHaveLength(2);
  expect(screen.getByText('references/firmas.md')).toBeVisible();
  expect(screen.getByText('Lectura parcial · siguiente offset: 8000')).toBeVisible();
  expect(screen.getByText('Solo lectura.')).toBeVisible();
  expect(screen.getByText(content, { normalizer: (text) => text })).toBeVisible();
  expect(container.querySelector('img')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Copiar contenido' }));
  expect(writeText).toHaveBeenCalledWith(content);
  rerender(<MessageRow msg={message(null)} />);
  expect(screen.queryByText(/siguiente offset/)).not.toBeInTheDocument();
  expect(screen.getByText('Fin del archivo · 8000 caracteres en total')).toBeVisible();
});

it('explica un catálogo vacío y conserva salidas antiguas, inválidas y errores', () => {
  const message = (result: string, status: 'done' | 'failed' = 'done') => ({ role: 'assistant' as const, content: '', ts: 1,
    tool_calls: [{ id: 'list', name: 'skills_list', params: {}, status, gated: false, result }] });
  const { rerender } = render(<MessageRow msg={message(JSON.stringify({
    skills: [], total: 0, truncated: false, library: 'C:\\skills', warnings: [], notice: 'Solo lectura.',
  }))} />);
  fireEvent.click(screen.getByText('Buscar skills disponibles'));
  expect(screen.getByText('No se encontraron skills en los recursos autorizados.')).toBeVisible();
  for (const result of ['{"skills":[null]}', '{"skills":[]}', 'Salida sin JSON', '{"error":"Permiso revocado"}']) {
    rerender(<MessageRow msg={message(result)} />);
    expect(screen.getByText(result.startsWith('{') ? JSON.stringify(JSON.parse(result), null, 2) : result,
      { normalizer: (text) => text })).toBeVisible();
    expect(screen.queryByText('Datos originales')).not.toBeInTheDocument();
  }
  rerender(<MessageRow msg={message('{"error":"Permiso revocado"}', 'failed')} />);
  expect(screen.getByText('Error')).toBeVisible();
  expect(screen.getByText(/Permiso revocado/)).toHaveClass('text-[var(--accent-red)]');
});

it('identifica la búsqueda de conversaciones en español y muestra su resultado', () => {
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'history', name: 'sessions_search', params: { query: 'Boreal' }, status: 'done', gated: false,
    result: JSON.stringify({ matches: [{ title: 'Proyecto Boreal', excerpt: 'Carta número 42' }] }),
  }] }} />);
  fireEvent.click(screen.getByText('Buscar en conversaciones anteriores'));
  expect(screen.getByText(/Carta número 42/)).toBeInTheDocument();
});

it('identifica la ruta firmada y el encargo antes de crear un webhook', () => {
  render(<ApprovalCard busy={false} onDecide={vi.fn()} approval={{
    id: 'w', session_id: 'session', call_id: 'call', method: 'task_schedule', manual_only: true,
    params: { action: 'create', content: 'Revisar pedidos', trigger: { type: 'webhook', path: '/pedidos' } },
    status: 'pending', created_at: 1, decided_at: null,
  }} />);
  expect(screen.getByText('Webhook local firmado con HMAC · /pedidos')).toBeVisible();
  expect(screen.getByText('Encargo · Revisar pedidos')).toBeVisible();
});

it('muestra cuenta y recursos revisados antes de una decisión explícita', () => {
  const decide = vi.fn();
  render(<ApprovalCard busy={false} onDecide={decide} approval={{
    id: 'approval', session_id: 'session', call_id: 'call', method: 'autoimg_sheets_write_range',
    params: { range: 'CONFIG!A1', values: [['dato']] }, status: 'pending', created_at: 1, decided_at: null,
    channel: 'cloud',
    context: { account: 'prueba@example.com', sheet_id: 'hoja-de-prueba' },
    resources: [{ path: 'C:\\trabajos\\informe.pdf', sha256: 'revision' }],
  }} />);
  expect(screen.getByText('Nube y conexiones')).toBeInTheDocument();
  expect(screen.getByText('Cuenta: prueba@example.com')).toBeInTheDocument();
  expect(screen.getByText('Hoja: hoja-de-prueba')).toBeInTheDocument();
  expect(screen.getByText('Rango: CONFIG!A1')).toBeInTheDocument();
  expect(screen.getByText('Archivo: C:\\trabajos\\informe.pdf')).toBeInTheDocument();
  expect(decide).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar y confirmar' }));
  expect(decide).toHaveBeenCalledWith('approval', true);
});

it('nombra las herramientas MCP por su servidor y su herramienta real', () => {
  const name = 'mcp2__mi-servidor-25cd107f1dee__buscar-021181d13e7c';
  render(<>
    <MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
      id: 'mcp', name, params: { query: 'antares' }, status: 'done', gated: true, result: '{"text":"3 documentos"}',
    }] }} />
    <ApprovalCard busy={false} onDecide={vi.fn()} approval={{
      id: 'approval', session_id: 'session', call_id: 'call', method: name, params: { query: 'antares' },
      status: 'pending', created_at: 1, decided_at: null, channel: 'mcp',
      context: { account: 'MCP: Mi Servidor', tool: 'buscar' },
    }} />
  </>);
  expect(screen.getByText('MCP mi-servidor · buscar')).toBeInTheDocument();
  expect(screen.getByText('Usar buscar en Mi Servidor')).toBeInTheDocument();
  expect(screen.getByText('MCP')).toBeInTheDocument();
  expect(screen.queryByText('Acción sin descripción disponible')).not.toBeInTheDocument();
});


it('resume más de dos pasos de herramientas y los abre si alguno necesita atención', () => {
  const step = (id: string, status: string) => ({ id, name: 'templates_catalog', params: {}, status, gated: false });
  const { rerender } = render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1,
    tool_calls: [step('a', 'done'), step('b', 'done'), step('c', 'done')] } as never} />);
  expect(screen.getByRole('button', { name: 'Usó 3 herramientas' })).toHaveAttribute('aria-expanded', 'false');
  rerender(<MessageRow msg={{ role: 'assistant', content: '', ts: 1,
    tool_calls: [step('a', 'done'), step('b', 'failed'), step('c', 'done')] } as never} />);
  expect(screen.getByRole('button', { name: /Usó 3 herramientas/ })).toHaveAttribute('aria-expanded', 'true');
});

it('conserva la apertura elegida por el usuario cuando terminan las herramientas', () => {
  const message = (status: 'running' | 'done' | 'failed') => ({ role: 'assistant' as const, content: '', ts: 1,
    tool_calls: ['a', 'b', 'c'].map((id) => ({ id, name: 'canvas_list', params: {}, status: id === 'c' ? status : 'done' as const, gated: false })) });
  const { rerender } = render(<MessageRow msg={message('running')} />);
  const summary = screen.getByRole('button', { expanded: true, name: 'Trabajando en ello' });
  expect(within(summary).getByText('Trabajando en ello')).toHaveClass('agent-activity-label');
  fireEvent.click(summary);
  fireEvent.click(summary);
  rerender(<MessageRow msg={message('done')} />);
  expect(screen.getByRole('button', { name: 'Usó 3 herramientas' })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('Usó 3 herramientas')).not.toHaveClass('agent-activity-label');
  fireEvent.click(screen.getByRole('button', { name: 'Usó 3 herramientas' }));
  rerender(<MessageRow msg={message('failed')} />);
  expect(screen.getByRole('button', { name: /Usó 3 herramientas/ })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByText('· 1 por revisar')).toBeVisible();
});

it('agrupa el trabajo de un turno en un solo bloque y deja la respuesta final fuera de él', () => {
  const call = (id: string) => ({ id, name: 'fs_read', params: { path: `${id}.txt` }, status: 'done' as const, gated: false });
  const messages = [
    { role: 'user' as const, content: 'Revisa', ts: 1_000 },
    { role: 'assistant' as const, content: 'Voy a leer los archivos.', ts: 2_000, tool_calls: [call('a'), call('b')] },
    { role: 'tool_result' as const, content: '', ts: 2_500 },
    { role: 'assistant' as const, content: '', ts: 3_000, tool_calls: [call('c')] },
    { role: 'assistant' as const, content: 'Todo correcto.', ts: 43_000 },
  ];
  const turns = groupTurns(messages);
  expect(turns.map((turn) => turn.role)).toEqual(['user', 'assistant']);
  const turn = turns[1];
  if (turn.role !== 'assistant') throw new Error('turno inesperado');
  render(<AssistantTurn messages={turn.messages} startedAt={turn.startedAt} />);
  expect(screen.getByRole('group', { name: 'Agente' })).toBeVisible();
  expect(screen.queryByText('Agente')).not.toBeInTheDocument();
  expect(screen.getByText('Todo correcto.')).toBeVisible();
  expect(screen.getByText('Voy a leer los archivos.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Leyó 3 archivos · 1 nota · 42 s' }));
  expect(screen.getAllByText('Voy a leer los archivos.')).toHaveLength(1);
  expect(screen.getByText('c.txt')).toBeVisible();
});

it('mantiene el último avance visible al empezar la respuesta sin duplicarlo al desplegar', () => {
  const messages = [
    { role: 'assistant' as const, content: 'Primero reviso los archivos.', ts: 1, tool_calls: [
      { id: 'a', name: 'fs_read', params: { path: 'informe.txt' }, status: 'done' as const, gated: false },
    ] },
    { role: 'assistant' as const, content: 'Encontré dos ajustes.', ts: 2, tool_calls: [
      { id: 'b', name: 'fs_read', params: { path: 'resumen.txt' }, status: 'done' as const, gated: false },
    ] },
  ];
  const { rerender } = render(<AssistantTurn messages={[...messages, { role: 'assistant', content: 'Aquí está', partial: true, ts: 3 }]} />);
  expect(screen.queryByText('Primero reviso los archivos.')).not.toBeInTheDocument();
  expect(screen.getByText('Encontré dos ajustes.')).toBeVisible();
  expect(screen.getByText(/Aquí está/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Leyó informe\.txt/, expanded: false }));
  expect(screen.getByText('Primero reviso los archivos.')).toBeVisible();
  expect(screen.getAllByText('Encontré dos ajustes.')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { expanded: true }));
  rerender(<AssistantTurn messages={[...messages, { role: 'assistant', content: 'Aquí está el resumen.', ts: 4 }]} />);
  expect(screen.getByText('Encontré dos ajustes.')).toBeVisible();
  expect(screen.getByText('Aquí está el resumen.')).toBeVisible();
});

it.each([
  [['fs_read'], 'Leyó a.txt'],
  [['fs_edit', 'fs_edit'], 'Editó a.txt y b.txt'],
  [['fs_read', 'fs_read', 'fs_read', 'shell_run', 'task_plan'], 'Leyó 3 archivos y ejecutó 1 comando'],
  [['shell_run', 'shell_run', 'fs_read', 'web_open', 'web_click', 'web_type'], 'Hizo 3 acciones en el navegador, ejecutó 2 comandos y leyó c.txt'],
  [['fs_read', 'fs_read', 'shell_run', 'shell_run', 'shell_run', 'fs_search', 'cua_click', 'templates_catalog'],
    'Ejecutó 3 comandos, leyó a.txt y b.txt y 3 pasos más'],
  [['task_plan'], ''],
  [['skills_list'], 'Buscó skills'],
  [['mcp2__drive-25cd107f1dee__buscar-021181d13e7c', 'mcp2__drive-25cd107f1dee__leer-021181d13e7c'], 'Usó el conector drive'],
  [['mcp2__drive-25cd107f1dee__buscar-021181d13e7c', 'mcp2__slack-25cd107f1dee__enviar-021181d13e7c'], 'Usó 2 conectores'],
])('resume los pasos por tipo: %j', (names, label) => {
  const paths = 'abcdefgh';
  expect(stepsSummary(names.map((name, i) => ({ id: `${i}`, name, params: { path: `C:\\docs\\${paths[i]}.txt` }, status: 'done', gated: false }))))
    .toBe(label);
});

it('pliega los pasos anteriores en vivo salvo los que necesitan atención', () => {
  const message = (failed?: string) => ({ role: 'assistant' as const, content: '', ts: 1, partial: true,
    tool_calls: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, name: 'fs_read', params: { path: `${id}.txt` },
      status: id === failed ? 'failed' as const : id === 'f' ? 'running' as const : 'done' as const, gated: false })) });
  const { rerender } = render(<MessageRow msg={message()} />);
  expect(screen.queryByText('a.txt')).not.toBeInTheDocument();
  expect(screen.getByText('d.txt')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '3 pasos anteriores' }));
  expect(screen.getByText('a.txt')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Ocultar pasos anteriores' }));
  rerender(<MessageRow msg={message('b')} />);
  expect(screen.getByRole('button', { name: '1 paso anterior' })).toBeVisible();
  expect(screen.getByText('b.txt')).toBeVisible();
  rerender(<MessageRow msg={{ ...message(), partial: false, tool_calls: message().tool_calls.map((call) => ({ ...call, status: 'done' as const })) }} />);
  expect(screen.queryByText(/pasos? anterior/)).not.toBeInTheDocument();
});

it.each([
  ['normal', false, false, true],
  ['thinking', true, false, true],
  ['verbose', true, true, false],
] as const)('la vista %s muestra la cadena (%s), los pasos (%s) y pliega los anteriores (%s)', (view, thinking, steps, folds) => {
  const call = (id: string, status: 'done' | 'running') => ({ id, name: 'fs_read', params: { path: `${id}.txt` }, status, gated: false, result: `{"text":"contenido ${id}"}` });
  const { rerender } = render(<AssistantTurn view={view} messages={[{ role: 'assistant', content: 'Listo', reasoning: 'Comparo', ts: 1 }]} />);
  if (thinking) expect(screen.getByRole('button', { name: /Pensó/ })).toHaveAttribute('aria-expanded', 'true');
  else {
    expect(screen.queryByRole('button', { name: /Pensó/ })).toBeNull();
    expect(screen.queryByText('Comparo')).toBeNull();
  }
  rerender(<AssistantTurn view={view} messages={[{ role: 'assistant', content: '', ts: 2, tool_calls: [call('a', 'done'), call('b', 'done')] }]} />);
  expect(screen.getByText('a.txt').closest('details')?.open).toBe(steps);
  rerender(<AssistantTurn view={view} messages={[{ role: 'assistant', content: '', ts: 3, partial: true,
    tool_calls: ['c', 'd', 'e', 'f', 'g'].map((id) => call(id, id === 'g' ? 'running' : 'done')) }]} />);
  expect(!!screen.queryByRole('button', { name: /pasos anteriores/ })).toBe(folds);
});

it('resume al final del turno los archivos cambiados con sus líneas sumadas', () => {
  const call = (id: string, name: string, params: Record<string, unknown>, status = 'done' as const) => ({ id, name, params, status, gated: false });
  const messages = [
    { role: 'assistant' as const, content: '', ts: 1, tool_calls: [
      call('r', 'fs_read', { path: 'C:\\app\\a.ts' }),
      call('e1', 'fs_edit', { path: 'C:\\app\\a.ts', old: 'uno', new: 'uno\ndos' }),
      call('e2', 'fs_edit', { path: 'C:\\app\\a.ts', old: 'tres', new: 'cuatro' }),
      call('w', 'fs_write', { path: 'C:\\app\\b.ts', content: 'x\ny\n' }),
    ] },
    { role: 'assistant' as const, content: 'Hecho.', ts: 2 },
  ];
  render(<AssistantTurn messages={messages} />);
  const changes = screen.getByRole('region', { name: 'Archivos cambiados' });
  expect(changes).toHaveTextContent('2 archivos cambiados');
  expect(within(changes).getByText('a.ts').nextSibling).toHaveAccessibleName('2 líneas añadidas, 1 eliminadas');
  expect(within(changes).getByText('b.ts').nextSibling).toHaveAccessibleName('2 líneas añadidas, 0 eliminadas');
});

it('nombra la skill leída en su paso y en el resumen del grupo', () => {
  const read = (id: string, name: string) => ({ id, name: 'skills_read', params: { skill_id: `id-${name}` }, status: 'done' as const, gated: false,
    result: JSON.stringify({ name, content: '' }) });
  expect(stepsSummary([read('a', 'pdf-review'), read('b', 'pdf-review')])).toBe('Usó la skill pdf-review');
  expect(stepsSummary([read('a', 'pdf-review'), read('b', 'firmas')])).toBe('Usó las skills pdf-review y firmas');
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [
    { id: 'r', name: 'skills_read', params: { skill_id: 'id-1' }, status: 'running', gated: false }] }} />);
  expect(screen.getByText('id-1')).toBeVisible();
});

it('copia el mensaje del usuario desde sus tres puntos', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  render(<MessageRow msg={{ role: 'user', content: 'Revisa el informe', ts: 1 }} />);
  const trigger = within(screen.getByRole('group', { name: 'Tú' })).getByRole('button', { name: 'Opciones de tu mensaje' });
  expect(trigger.closest('.agent-message-row')).toHaveAttribute('data-message-side', 'user');
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copiar' }));
  expect(writeText).toHaveBeenCalledWith('Revisa el informe');
  expect(trigger).toHaveFocus();
  await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'success', message: 'Mensaje copiado' })));
});

it('muestra la cita encima del texto en una respuesta enviada', () => {
  render(<MessageRow msg={{
    role: 'user', content: 'Revisa las cifras.\n\n> En respuesta a Revisor: Falta cotejar los totales.', ts: 1,
  }} />);
  const quote = screen.getByRole('blockquote', { name: 'En respuesta a Revisor' });
  expect(quote).toHaveTextContent('Falta cotejar los totales.');
  expect(quote.nextElementSibling).toHaveTextContent('Revisa las cifras.');
});

it('muestra task_reflect como una reflexión plegable y no como un paso más', () => {
  const reflect = {
    id: 'r1', name: 'task_reflect', status: 'done' as const, gated: false,
    params: { unexpected_outcome: 'La ruta no existe', analysis: 'Usé barras invertidas', next_step: 'Listar la carpeta' },
  };
  render(<AssistantTurn view="thinking" messages={[
    { role: 'assistant', content: '', tool_calls: [reflect], ts: 1 },
    { role: 'assistant', content: 'Listo', ts: 2 },
  ]} />);
  const toggle = screen.getByRole('button', { name: 'Reflexionó' });
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText(/Usé barras invertidas/)).toBeInTheDocument();
  expect(screen.getByText(/Listar la carpeta/)).toBeInTheDocument();
  expect(stepsSummary([reflect])).toBe('');
});

it('oculta la cadena de un agente y conserva solo el estado genérico mientras piensa', () => {
  const reasoning = 'Comparo las plantillas\nY luego elijo';
  const { rerender } = render(<AssistantTurn view="verbose" hideReasoning messages={[{
    role: 'assistant', content: 'Listo', reasoning, reasoning_ms: 2_000, ts: 1,
  }]} />);
  expect(screen.getByText('Listo')).toBeVisible();
  expect(screen.queryByText(/Comparo/)).toBeNull();
  expect(screen.queryByRole('button', { name: /Pensó/ })).toBeNull();

  rerender(<AssistantTurn view="verbose" hideReasoning messages={[{
    role: 'assistant', content: '', reasoning, partial: true, ts: 2,
  }]} />);
  expect(screen.queryByText(/Comparo/)).toBeNull();
  expect(within(screen.getByRole('status')).getByText(thinkingPhrase('reasoning-0'))).toHaveClass('agent-activity-label');
});

it('omite las trazas ocultas al agrupar la actividad del agente', () => {
  const history = ['Primera traza', 'Segunda traza', 'Tercera traza'].map((reasoning, index) => ({
    role: 'assistant' as const, content: '', reasoning, ts: index + 1,
  }));
  const { rerender } = render(<AssistantTurn hideReasoning view="verbose" messages={[
    ...history, { role: 'assistant', content: '', reasoning: 'Traza en curso', partial: true, ts: 4 },
  ]} />);
  expect(screen.queryByRole('button', { expanded: true })).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent(thinkingPhrase('reasoning-3'));
  expect(screen.queryByText('Traza en curso')).not.toBeInTheDocument();

  rerender(<AssistantTurn hideReasoning view="verbose" startedAt={1} messages={[
    ...history, { role: 'assistant', content: 'Listo', ts: 2_001 },
  ]} />);
  expect(screen.queryByText('2 s')).not.toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getByText('Listo')).toBeVisible();
});

it('pinta los avisos del sistema aparte sin quitar la respuesta ni mezclarse con el trabajo', () => {
  const turns = groupTurns([
    { role: 'user', content: 'Revisa', ts: 1 },
    { role: 'assistant', content: '', ts: 2, tool_calls: [{ id: 'r', name: 'fs_read', params: { path: 'a.txt' }, status: 'done', gated: false }] },
    { role: 'assistant', content: 'Todo correcto.', ts: 3 },
    { role: 'assistant', content: '🗜 Contexto compactado — límite', notice: true, ts: 4 },
    { role: 'assistant', content: 'Sigo con lo siguiente.', ts: 5 },
  ]);
  expect(turns.map((turn) => (turn.role === 'user' ? 'user' : turn.messages.map((m) => m.ts).join()))).toEqual(
    ['user', '2,3', '4', '5']);
  const work = turns[1];
  if (work.role !== 'assistant') throw new Error('turno inesperado');
  render(<AssistantTurn messages={work.messages} />);
  expect(screen.getByText('Todo correcto.')).toBeVisible();
});

it('omite el aviso de detención y conserva el texto del chat y los demás avisos', () => {
  const stop = '⏹ Turno detenido por el usuario. Una herramienta ya iniciada puede seguir ejecutándose; comprueba su resultado antes de repetirla.';
  const pending = 'El paso manual del navegador quedó pendiente de verificación.';
  const turns = groupTurns([
    { role: 'user', content: stop, ts: 1 },
    { role: 'assistant', content: stop, ts: 2 },
    { role: 'assistant', content: stop, notice: true, ts: 3 },
    { role: 'user', content: 'Sigue', ts: 4 },
    { role: 'assistant', content: 'Error al leer el archivo', notice: true, ts: 5 },
    { role: 'assistant', content: `${stop} ${pending}`, notice: true, ts: 6 },
  ]);
  expect(turns.map((turn) => turn.role === 'user' ? turn.message.content : turn.messages.map((m) => m.content)))
    .toEqual([stop, [stop], 'Sigue', ['Error al leer el archivo'], [pending]]);
});

it('coloca cada resultado en el turno que lo produjo y no repite el mismo archivo', () => {
  const file = (sha256: string) => ({ name: 'Formato-D.pdf', sha256, pages: 1, mime: 'application/pdf', size: 2048 });
  const artifact = (id: string, sha256: string) => ({ id, family: 'formato', template_id: 'd', template_revision: 'r', files: [file(sha256)] });
  const turns = groupTurns([
    { role: 'user', content: 'Genera', ts: 1 },
    { role: 'assistant', content: '', ts: 2, tool_calls: [{ id: 'g', name: 'formatos_generate', params: {}, status: 'done', gated: false,
      result: JSON.stringify({ artifact: { id: 'first' } }) }] },
    { role: 'assistant', content: 'Hecho', ts: 3 },
    { role: 'user', content: 'Otra vez', ts: 4 },
    { role: 'assistant', content: 'Hecho', ts: 5 },
  ]);
  const placed = placeArtifacts(turns, [artifact('first', 'x'), artifact('dup-1', 'y'), artifact('dup-2', 'y'), artifact('empty', 'z')]
    .map((item) => (item.id === 'empty' ? { ...item, files: [] } : item)));
  expect(placed.get(1)?.map((item) => item.id)).toEqual(['first']);
  expect(placed.get(4)?.map((item) => item.id)).toEqual(['dup-2']);
  expect([...placed.values()].flat()).toHaveLength(2);
});

it('asigna al último turno propietario los archivos repetidos y respeta el orden sin resultados huérfanos', () => {
  const turns = groupTurns([
    { role: 'assistant', content: '', ts: 1, tool_calls: [
      { id: 'a', name: 'formatos_generate', params: {}, gated: false, status: 'done', result: '{"artifact":{"id":"x"}}' },
    ] },
    { role: 'user', content: 'Actualiza', ts: 2 },
    { role: 'assistant', content: '', ts: 3, tool_calls: [
      { id: 'b', name: 'formatos_generate', params: {}, gated: false, status: 'done', result: '{"artifact":{"id":"x"}}' },
      { id: 'c', name: 'formatos_generate', params: {}, gated: false, status: 'done', result: '{"artifact":{"id":"y"}}' },
      { id: 'd', name: 'formatos_generate', params: {}, gated: false, status: 'failed', result: 'incompleto' },
    ] },
  ]);
  const files = ['y', 'sin-turno', 'x'].map(id => ({
    id, family: 'formato', template_id: 'd', template_revision: 'r',
    files: [{ name: id, sha256: id, pages: 1, mime: 'application/pdf', size: 10 }],
  }));
  const linked = placeArtifacts(turns, files, false);
  expect([...linked.keys()]).toEqual([2]);
  expect(linked.get(2)?.map(file => file.id)).toEqual(['y', 'x']);
  expect(placeArtifacts(turns, files).get(2)).toEqual(files);
  expect(linked.get(2)).toHaveLength(2);
});

it('mantiene la salida y el error de la terminal en orden al desplegar el resultado', () => {
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 't', name: 'shell_run', params: { command: 'npm test' }, status: 'failed', gated: true,
    result: JSON.stringify({ exit_code: 1, stdout: 'primera\nsegunda\n', stderr: 'tercera\n', error: 'cuarta' }),
  }] }} />);
  fireEvent.click(screen.getByRole('button', { name: /npm test/ }));
  expect(screen.getByText('primera').parentElement).toHaveTextContent('primerasegundaterceracuarta');
});

it('muestra la terminal con su carpeta y el código de salida en la cabecera', () => {
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 't', name: 'shell_run', params: { command: 'npm test', cwd: 'C:\\proyecto' }, status: 'failed', gated: true,
    result: JSON.stringify({ exit_code: 2, stdout: '', stderr: 'boom' }),
  }] }} />);
  expect(screen.queryByText('salida 2')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /npm test/ }));
  expect(screen.getByText('C:\\proyecto')).toBeVisible();
  expect(screen.getByText('salida 2')).toBeVisible();
});

it('muestra como texto el error con datos adicionales', () => {
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'r', name: 'web_open', params: { url: 'https://example.com' }, status: 'failed', gated: false,
    result: '{"error":"El usuario está usando el navegador","code":"USER_BUSY","retryable":true}',
  }] }} />);
  fireEvent.click(screen.getByText('https://example.com'));
  expect(screen.getByText(/^El usuario está usando el navegador/)).toHaveTextContent('code: USER_BUSY');
  expect(screen.queryByText(/"error"/)).not.toBeInTheDocument();
});

it('deja contraído el error de una herramienta hasta que se despliega', () => {
  const { container } = render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'read', name: 'fs_read', params: { path: 'informe.pdf' }, status: 'failed', gated: false,
    result: '{"error":"El archivo ya no existe"}',
  }] }} />);
  const details = container.querySelector('details')!;
  expect(details.open).toBe(false);
  fireEvent.click(screen.getByText('informe.pdf'));
  expect(details.open).toBe(true);
  expect(screen.getByText('El archivo ya no existe')).toBeVisible();
});

it('espera la aprobación del comando sin abrir una terminal vacía', () => {
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'shell', name: 'shell_run', params: { command: 'npm test' }, status: 'pending', gated: true,
  }] }} />);
  expect(screen.getByText('esperando aprobación')).toBeVisible();
  expect(screen.queryByRole('log')).not.toBeInTheDocument();
});

it('conserva la posición de lectura del terminal y sigue la salida solo al volver al final', () => {
  const message = (output: string) => ({ role: 'assistant' as const, content: '', ts: 1, tool_calls: [{
    id: 'shell', name: 'shell_run', params: { command: 'npm test' }, status: 'running' as const, gated: true, output,
  }] });
  const { rerender } = render(<MessageRow msg={message('Primera línea')} />);
  const log = screen.getByRole('log');
  expect(log).toHaveTextContent('Primera línea');
  expect(log.querySelector('.agent-terminal-cursor')).not.toBeNull();
  Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 1000 });
  Object.defineProperty(log, 'clientHeight', { configurable: true, value: 100 });
  log.scrollTop = 120;
  fireEvent.scroll(log);
  rerender(<MessageRow msg={message('Primera línea\nSegunda línea')} />);
  expect(log).toHaveTextContent('Segunda línea');
  expect(log.querySelector('.agent-terminal-cursor')).not.toBeNull();
  expect(log.scrollTop).toBe(120);
  log.scrollTop = 900;
  fireEvent.scroll(log);
  Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 1100 });
  rerender(<MessageRow msg={message('Primera línea\nSegunda línea\nTercera línea')} />);
  expect(log.scrollTop).toBe(1100);
});

it('resume el trabajo en curso sin pegar el comando en la fila', () => {
  const command = 'Remove-Item -Recurse -Force C:\\datos\\viejo';
  const call = (id: string, status: 'done' | 'running', name = 'fs_read') => ({
    id, name, params: name === 'shell_run' ? { command } : { path: `${id}.txt` }, status, gated: false,
  });
  render(<MessageRow msg={{ role: 'assistant', content: '', partial: true, ts: 1, tool_calls: [
    call('a', 'done'), call('b', 'done'), call('c', 'done'), call('d', 'running', 'shell_run'),
  ] }} />);
  expect(screen.getByRole('button', { name: 'Ejecutando algunos comandos' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Ejecutando algunos comandos' })).not.toHaveTextContent(command);
  expect(screen.getByRole('button', { name: /Ejecutando Remove-Item/ })).toBeVisible();
});

it('muestra los comandos como terminal: abierta y animada mientras corre, con su salida al terminar', () => {
  const shell = (status: string, result?: string) => ({ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 't', name: 'shell_run', params: { command: 'npm test' }, status, gated: true, result,
  }] }) as never;
  const { rerender } = render(<MessageRow msg={shell('running')} />);
  expect(screen.getByText(/Ejecutando/)).toBeVisible();
  expect(screen.getByRole('log', { name: 'Salida de npm test' })).toHaveAttribute('aria-busy', 'true');
  rerender(<MessageRow msg={shell('done', JSON.stringify({ exit_code: 1, stdout: 'ok 1\nfallo 2\n', stderr: '', duration_s: 4.2 }))} />);
  expect(screen.getByText(/Ejecutó/)).toBeVisible();
  expect(screen.getByRole('log', { name: 'Salida de npm test' })).toHaveAttribute('aria-busy', 'false');
  expect(screen.getByText('código 1')).toBeInTheDocument();
  expect(screen.getByText('fallo 2')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Ejecutó npm test/ }));
  expect(screen.queryByRole('log')).not.toBeInTheDocument();
});

it('mantiene la terminal contraída al crecer el turno y al recibir la salida final en Detallado', () => {
  const shell: NonNullable<AgentMessage['tool_calls']>[number] = {
    id: 'shell', name: 'shell_run', params: { command: 'Write-Output informe' }, status: 'running', gated: true,
  };
  const read = { ...shell, id: 'read', name: 'fs_read', params: { path: 'datos.txt' }, status: 'done' as const };
  const turn = (tool_calls: typeof shell[]) => (
    <AssistantTurn view="verbose" messages={[{ role: 'assistant', content: '', ts: 1, tool_calls }]} />
  );
  const { rerender } = render(turn([shell]));
  const activity = screen.getByRole('button', { name: 'Ejecutando algunos comandos' });
  expect(activity).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText(shell.params.command as string)).not.toBeInTheDocument();

  rerender(turn([shell, read, { ...read, id: 'other' }]));
  expect(screen.getByRole('button', { name: 'Ejecutando algunos comandos' })).toBe(activity);
  expect(screen.queryByRole('log')).not.toBeInTheDocument();

  rerender(turn([{ ...shell, status: 'done', result: '{"exit_code":0,"stdout":"Informe terminado"}' }, read]));
  expect(activity).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText('Informe terminado')).not.toBeInTheDocument();
  fireEvent.click(activity);
  expect(screen.getByText('Informe terminado')).toBeVisible();
  fireEvent.click(activity);
  expect(screen.queryByRole('log')).not.toBeInTheDocument();
});

it('cuenta los segundos de un comando en curso y deja la duración final al terminar', () => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  const shell = (status: string, result?: string) => ({ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 't', name: 'shell_run', params: { command: 'npm test' }, status, gated: true, result,
    ...(status === 'running' ? { started_at: 7_000 } : {}),
  }] }) as never;
  const { rerender } = render(<MessageRow msg={shell('running')} />);
  expect(screen.getByLabelText('En curso desde hace 3 s')).toHaveTextContent('3 s');
  expect(screen.getByRole('log', { name: 'Salida de npm test' })).toHaveAttribute('data-live');
  act(() => { vi.advanceTimersByTime(2_000); });
  expect(screen.getByLabelText('En curso desde hace 5 s')).toBeInTheDocument();
  rerender(<MessageRow msg={shell('done', JSON.stringify({ exit_code: 0, stdout: 'ok', duration_s: 5.4 }))} />);
  expect(screen.queryByLabelText(/En curso desde/)).not.toBeInTheDocument();
  expect(screen.getByText('5.4 s')).toBeInTheDocument();
  expect(screen.getByRole('log', { name: 'Salida de npm test' })).not.toHaveAttribute('data-live');
  expect(screen.getByText('salida 0')).toHaveClass('agent-terminal-exit');
  const terminal = screen.getByRole('button', { name: /Ejecutó npm test/ });
  fireEvent.click(terminal);
  expect(terminal).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('log', { hidden: true, name: 'Salida de npm test' }).closest('[inert]')).not.toBeNull();
  cleanup();
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'w', name: 'web_open', params: { url: 'https://example.com' }, status: 'running', gated: false, started_at: 8_000,
  }] } as never} />);
  expect(screen.getByLabelText('En curso desde hace 4 s')).toBeInTheDocument();
  vi.useRealTimers();
});

it('pinta en rojo las líneas de stderr y del error, no la salida normal', () => {
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 't', name: 'shell_run', params: { command: 'build' }, status: 'running', gated: true,
    result: JSON.stringify({ exit_code: 1, stdout: 'compilando\nlisto\n', stderr: 'aviso: obsoleto\n', error: 'falló' }),
  }] } as never} />);
  expect(screen.getByText('listo')).not.toHaveClass('text-[var(--accent-red)]');
  expect(screen.getByText('aviso: obsoleto')).toHaveClass('text-[var(--accent-red)]');
  expect(screen.getByText('falló')).toHaveClass('text-[var(--accent-red)]');
});

it('copia la salida de un comando terminado y la entrada de una herramienta', () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const shell = (status: string) => ({ role: 'assistant', content: '', ts: 1, tool_calls: [
    { id: 't', name: 'shell_run', params: { command: 'dir' }, status, gated: true, result: JSON.stringify({ exit_code: 0, stdout: 'a.txt\nb.txt\n' }) },
  ] }) as never;
  const { rerender } = render(<MessageRow msg={shell('running')} />);
  expect(screen.queryByRole('button', { name: 'Copiar salida' })).not.toBeInTheDocument();
  rerender(<MessageRow msg={shell('done')} />);
  fireEvent.click(screen.getByRole('button', { name: 'Copiar salida' }));
  expect(writeText).toHaveBeenCalledWith('a.txt\nb.txt');
  cleanup();
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [
    { id: 'r', name: 'fs_read', params: { path: 'notas.txt' }, status: 'done', gated: false, result: '"hola"' },
  ] } as never} />);
  fireEvent.click(screen.getByText('notas.txt'));
  fireEvent.click(screen.getByRole('button', { name: 'Copiar entrada' }));
  expect(writeText).toHaveBeenLastCalledWith('{\n  "path": "notas.txt"\n}');
});

it('la salida de un comando se abre desplazada al final, como una terminal', () => {
  const spy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900);
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 't', name: 'shell_run', params: { command: 'npm test' }, status: 'running', gated: true,
    result: JSON.stringify({ stdout: Array.from({ length: 80 }, (_, i) => `línea ${i}`).join('\n') }),
  }] } as never} />);
  expect(screen.getByRole('log', { name: 'Salida de npm test' }).scrollTop).toBe(900);
  spy.mockRestore();
});

it('muestra cada herramienta con su argumento clave, entrada y salida, y marca errores y rechazos', () => {
  const call = (id: string, name: string, params: Record<string, unknown>, status: string, result?: string) => ({ id, name, params, status, gated: false, result });
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [
    call('a', 'fs_read', { path: 'C:\\datos\\ventas.csv' }, 'done', '{"total_lines":9}'),
    call('b', 'web_open', { url: 'https://es.wikipedia.org/wiki/Lima' }, 'failed', '{"error":"sin conexión"}'),
  ] } as never} />);
  expect(screen.getByText('C:\\datos\\ventas.csv')).toBeInTheDocument();
  fireEvent.click(screen.getByText('https://es.wikipedia.org/wiki/Lima'));
  expect(screen.getByText('Error')).toBeInTheDocument();
  expect(screen.getByText('sin conexión')).toHaveClass('text-[var(--accent-red)]');
  expect(screen.queryByText(/"error"/)).not.toBeInTheDocument();
  expect(screen.getByText('fallida')).toBeInTheDocument();
  cleanup();
  const { container } = render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1,
    tool_calls: [call('c', 'fs_write', { path: 'informe.txt' }, 'denied')] } as never} />);
  expect(screen.getByText('rechazada')).toBeInTheDocument();
  expect(container.querySelector('details')).toBeNull();
});

it('muestra los saltos de línea reales en la salida de una herramienta y respeta las barras escapadas', () => {
  const { container } = render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'r', name: 'fs_read', params: { path: 'notas.txt' }, status: 'done', gated: false,
    result: JSON.stringify({ text: 'línea uno\nlínea dos', path: 'C:\\new\\notas.txt' }),
  }] } as never} />);
  const output = [...container.querySelectorAll('pre')].map((pre) => pre.textContent).find((text) => text?.includes('línea uno'));
  expect(output).toContain('línea uno\nlínea dos');
  expect(output).toContain('C:\\\\new\\\\notas.txt');
});

it('dibuja la delegación en otro agente como una traza con sus pasos', () => {
  render(<MessageRow agent={{ seed: 'antares', name: 'Antares' }} msg={{ role: 'assistant', content: 'Listo.', ts: 1,
    tool_calls: [{
      id: 'sub', name: 'subagent_run', params: { agent: 'Investigador', task: 'Busca documentos' }, status: 'done', gated: false,
      result: JSON.stringify({
        agent: { id: 'p1', name: 'Investigador' }, status: 'done', text: 'Encontré dos.', ms: 300,
        steps: [{ name: 'canvas_list', status: 'done' }],
      }),
    }] } as never} />);
  expect(screen.getByText('Investigador')).toBeInTheDocument();
  expect(screen.getByText('Listar documentos de Canvas')).toBeInTheDocument();
  expect(screen.getByText('Encontré dos.')).toBeInTheDocument();
  expect(screen.getByText('completado')).toBeInTheDocument();
});

it('muestra el avance antes de la actividad y permite abrir y cerrar los detalles', () => {
  const agent = { seed: 'antares', name: 'Antares', color: '#0E7490' };
  const message: AgentMessage = { role: 'assistant', content: 'Ahora te paso el Excel.', ts: 1, tool_calls: [{
    id: 'read', name: 'fs_read', params: { path: 'resumen.xlsx' }, status: 'running', gated: false,
  }] };
  const { rerender } = render(<MessageRow agent={agent} msg={message} />);
  const turn = screen.getByRole('group', { name: 'Antares' });
  const progress = within(turn).getByText('Ahora te paso el Excel.');
  const summary = within(turn).getByRole('button', { name: /Leyendo resumen\.xlsx/, expanded: false });
  expect(progress.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(turn).getByRole('button', { name: 'Opciones de la respuesta' })).toBeInTheDocument();
  expect(screen.getByRole('img', { name: 'Antares' })).toHaveAttribute('data-working', 'true');
  expect(screen.getByRole('img', { name: 'Antares' }).querySelector('path')).toHaveAttribute('stroke', agent.color);
  expect(screen.queryByText('resumen.xlsx')).not.toBeInTheDocument();
  fireEvent.click(summary);
  expect(screen.getByText('resumen.xlsx')).toBeVisible();
  expect(screen.getAllByText('Ahora te paso el Excel.')).toHaveLength(1);
  fireEvent.click(summary);
  expect(screen.queryByText('resumen.xlsx')).not.toBeInTheDocument();
  rerender(<MessageRow agent={agent} msg={{ role: 'assistant', content: 'Listo', ts: 2 }} />);
  expect(screen.queryByRole('img', { name: 'Antares' })).not.toBeInTheDocument();
  expect(screen.getByText('Listo')).toBeVisible();
});

it('mientras piensa solo muestra el estado y, al responder, deja la cadena fuera del chat', () => {
  const reasoning = 'Comparo las dos plantillas';
  const { rerender } = render(<MessageRow msg={{ role: 'assistant', content: '', reasoning, partial: true, ts: 1 }} />);
  expect(screen.getByRole('status')).toHaveTextContent(thinkingPhrase('reasoning-0'));
  expect(screen.queryByText(reasoning)).not.toBeInTheDocument();

  for (const answer of [
    { content: 'Usa la B', reasoning },
    { content: 'Listo', reasoning: 'Comparo las plantillas\nY luego elijo', reasoning_ms: 2_000 },
    { content: 'Listo' },
  ]) {
    rerender(<MessageRow msg={{ role: 'assistant', ts: 1, ...answer }} />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pens/ })).toBeNull();
    expect(screen.queryByText(/Comparo/)).toBeNull();
    expect(screen.getByText(answer.content)).toBeVisible();
  }
});

it('recuerda que el usuario cerró la cadena mientras pensaba', () => {
  const reasoning = 'Comparo las dos plantillas';
  const { rerender } = render(<AssistantTurn view="thinking" messages={[{ role: 'assistant', content: '', reasoning, partial: true, ts: 1 }]} />);
  expect(screen.getByRole('button', { name: /Pensando/ })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText(reasoning)).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: /Pensando/ }));
  rerender(<AssistantTurn view="thinking" messages={[{ role: 'assistant', content: 'Usa la B', reasoning, ts: 1 }]} />);
  expect(screen.getByRole('button', { name: /Pensó/ })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByText(reasoning).closest('[aria-hidden="true"]')).not.toBeNull();
});

it('da por terminado el pensamiento cuando la ronda pasa a una acción, como pi-durable', () => {
  render(<MessageRow msg={{ role: 'assistant', content: '', reasoning: 'Leo el **Excel** primero', reasoning_ms: 3_000, partial: true, ts: 1,
    tool_calls: [{ id: 'r', name: 'fs_read', params: { path: 'a.xlsx' }, status: 'running', gated: false }] }} />);
  expect(screen.queryByText('Pensando…')).not.toBeInTheDocument();
  expect(screen.queryByText('Excel')).not.toBeInTheDocument();
  expect(screen.getByText('a.xlsx')).toBeVisible();
});

it('indica la duración del pensamiento y oculta la cadena al plegarlo', () => {
  const message = (reasoning_ms?: number) => ({
    role: 'assistant' as const, content: 'Listo', reasoning: 'Comparo las plantillas\nY luego elijo', reasoning_ms, ts: 1,
  });
  const { rerender } = render(<AssistantTurn view="thinking" messages={[message(2_000)]} />);
  const toggle = screen.getByRole('button', { name: 'Pensó durante 2 s' });
  fireEvent.click(toggle);
  expect(toggle).not.toHaveTextContent('Comparo');
  expect(screen.getByText(/Comparo/).closest('[aria-hidden="true"]')).not.toBeNull();
  rerender(<AssistantTurn view="thinking" messages={[message(12_400)]} />);
  expect(screen.getByRole('button', { name: 'Pensó durante 12 s' })).toBeInTheDocument();
  rerender(<AssistantTurn view="thinking" messages={[message(75_000)]} />);
  expect(screen.getByRole('button', { name: 'Pensó durante 1 min 15 s' })).toBeInTheDocument();
  rerender(<AssistantTurn view="thinking" messages={[message()]} />);
  expect(screen.getByRole('button', { name: 'Pensó' })).toBeInTheDocument();
});

it('explica el archivo, destino y alcance de permitir o rechazar una acción', () => {
  const decide = vi.fn();
  render(<ApprovalCard busy={false} onDecide={decide} approval={{
    id: 'a1', session_id: 's', call_id: 'c', method: 'drafts_save',
    params: { name: 'borrador.pdf', destination_folder: 'C:\\Informes', filename: 'resumen.pdf' },
    status: 'pending', created_at: 1, decided_at: null,
  }} />);
  expect(screen.getByText('Guardar resumen.pdf')).toBeInTheDocument();
  expect(screen.getByText('Destino: C:\\Informes')).toBeInTheDocument();
  expect(screen.getByText('Nombre de salida: resumen.pdf')).toBeInTheDocument();
  expect(screen.getByText(/Confirma la acción en la parte inferior de Antares/)).toBeInTheDocument();
  expect(screen.getByText(/Rechazar la omite e informa al agente/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Rechazar esta acción' }));
  expect(decide).toHaveBeenCalledExactlyOnceWith('a1', false);
});

it.each([
  { method: 'web_click', params: { ref: '1' }, remember: false },
  { method: 'web_type', params: { ref: '1', text: 'dato' }, remember: true },
])('aplica la elección de recordar la aprobación para $method', ({ method, params, remember }) => {
  const decide = vi.fn();
  render(<ApprovalCard busy={false} onDecide={decide} approval={{
    id: 'a2', session_id: 's', call_id: 'c', method, params,
    status: 'pending', created_at: 1, decided_at: null,
    context: { page_url: 'https://tienda.miejemplo.pe/checkout', domain: 'tienda.miejemplo.pe', policy_blocked: false },
  }} />);
  expect(screen.getByText('Página actual: https://tienda.miejemplo.pe/checkout')).toBeInTheDocument();
  expect(screen.queryByText('Solo esta acción')).not.toBeInTheDocument();
  const toggle = screen.getByRole('switch', { name: 'Permitir siempre en tienda.miejemplo.pe' });
  if (remember) fireEvent.click(toggle);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar y confirmar' }));
  expect(decide).toHaveBeenCalledExactlyOnceWith('a2', true, { remember });
});

it('no ofrece permitir siempre en un dominio bloqueado ni fuera del navegador', () => {
  const decide = vi.fn();
  const { rerender } = render(<ApprovalCard busy={false} onDecide={decide} approval={{
    id: 'a3', session_id: 's', call_id: 'c', method: 'web_click',
    params: { ref: '1' }, status: 'pending', created_at: 1, decided_at: null,
    context: { page_url: 'https://www.bcp.pe/login', domain: 'www.bcp.pe', policy_blocked: true },
  }} />);
  expect(screen.getByText('Solo esta acción')).toBeInTheDocument();
  rerender(<ApprovalCard busy={false} onDecide={decide} approval={{
    id: 'a4', session_id: 's', call_id: 'c', method: 'shell_run',
    params: { command: 'dir' }, status: 'pending', created_at: 1, decided_at: null,
    context: { domain: 'miejemplo.pe', policy_blocked: false },
  }} />);
  expect(screen.getByText('Solo esta acción')).toBeInTheDocument();
  expect(decide).not.toHaveBeenCalled();
});

it('identifica el script de solo lectura cuando el modo exige confirmación', () => {
  render(<ApprovalCard busy={false} onDecide={vi.fn()} approval={{
    id: 'a1', session_id: 's', call_id: 'c', method: 'script_run',
    params: { language: 'python', script: '1 + 1' }, status: 'pending', created_at: 1, decided_at: null,
  }} />);
  expect(screen.getByText('Ejecutar un script de solo lectura')).toBeVisible();
});

it.each(['metodo_desconocido', 'constructor'])('no inventa un efecto para %s ni decide al mostrarlo', (method) => {
  const decide = vi.fn();
  const approval = { id: 'a1', session_id: 's', call_id: 'c', method,
    params: { path: 'C:\\datos' }, status: 'pending', created_at: 1, decided_at: null } as const;
  const { rerender } = render(<ApprovalCard busy={false} onDecide={decide} approval={approval} />);
  expect(screen.getByText('Acción sin descripción disponible')).toBeInTheDocument();
  expect(decide).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('Ver detalles de la acción'));
  expect(screen.getByText(method, { selector: 'code' })).toBeVisible();
  rerender(<ApprovalCard busy onDecide={decide} approval={approval} />);
  expect(screen.getByRole('button', { name: 'Revisar y confirmar' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Rechazar esta acción' })).toBeDisabled();
  expect(decide).not.toHaveBeenCalled();
});

it.each([
  { method: 'gdrive_upload', params: { replace_file_id: 'drive-informe', draft: 'nuevo.pdf' } },
  { method: 'onedrive_upload', params: { replace_item_id: 'onedrive-informe', draft: 'nuevo.pdf' } },
])('hace visible el reemplazo de un archivo en $method', ({ method, params }) => {
  render(<ApprovalCard busy={false} onDecide={vi.fn()} approval={{
    id: 'a', session_id: 's', call_id: 'c', method, params,
    status: 'pending', created_at: 1, decided_at: null, context: { account: 'ana@example.com' },
  }} />);
  expect(screen.getByText(/Archivo que se reemplaza: .*informe/)).toBeInTheDocument();
  expect(screen.getByText('Borrador: nuevo.pdf')).toBeInTheDocument();
  expect(screen.getByText('Cuenta: ana@example.com')).toBeInTheDocument();
});

it('en la vista Normal conserva los avances y resume incidencias sin abrir las herramientas', () => {
  const call = (status: 'running' | 'done' | 'failed' | 'interrupted') => ({ id: 'read', name: 'fs_read', params: { path: 'C:\\app\\a.txt' }, status, gated: false,
    ...(status === 'failed' ? { result: '{"error":"No se pudo leer"}' } : {}) });
  const draft = (status: 'running' | 'done' | 'failed') => [{ role: 'assistant' as const, content: 'Voy a revisar el Excel.', reasoning: 'Cadena interna', ts: 1,
    partial: status === 'running', tool_calls: [call(status)] }];
  const finished = (status: 'done' | 'failed') => [...draft(status),
    { role: 'assistant' as const, content: 'Encontré los registros pendientes.', ts: 2 },
    { role: 'assistant' as const, content: 'Listo', ts: 3 }];
  const { rerender } = render(<AssistantTurn compact view="normal" messages={draft('running').map((message) => ({ ...message, tool_calls: [] }))} />);
  const progress = screen.getByText('Voy a revisar el Excel.');
  rerender(<AssistantTurn compact view="normal" messages={draft('running')} />);
  expect(screen.getByText('Voy a revisar el Excel.')).toBe(progress);
  expect(screen.queryByRole('button', { name: 'Leyendo el archivo' })).not.toBeInTheDocument();
  expect(screen.queryByText('Cadena interna')).not.toBeInTheDocument();

  rerender(<AssistantTurn compact view="normal" messages={finished('done')} results={<button>resumen.xlsx</button>} />);
  expect(screen.getByRole('group', { name: 'Agente' })).toHaveTextContent(
    'Voy a revisar el Excel.Encontré los registros pendientes.Listoresumen.xlsx',
  );
  expect(screen.getAllByText('Voy a revisar el Excel.')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'resumen.xlsx' })).toBeVisible();
  expect(screen.queryByRole('button', { name: /Leyó/ })).not.toBeInTheDocument();

  const incident = finished('failed');
  incident[0].tool_calls = [call('failed'), { ...call('interrupted'), id: 'interrupted' }, {
    id: 'open', name: 'cua_launch_app', params: { app: 'winword' }, status: 'done', gated: true,
  }];
  incident.splice(1, 0, { role: 'assistant' as const, content: '\n\n', ts: 2 });
  rerender(<AssistantTurn compact view="normal" messages={incident} />);
  expect(screen.queryByText(/por revisar/)).not.toBeInTheDocument();
  expect(screen.getByRole('group', { name: 'Agente' }).querySelectorAll('.agent-message-answer')).toHaveLength(3);
  expect(screen.queryByRole('button', { name: /Leyó/ })).not.toBeInTheDocument();
  expect(screen.queryByText(/No se pudo leer|winword/)).not.toBeInTheDocument();
  expect(screen.getAllByText('Voy a revisar el Excel.')).toHaveLength(1);
  expect(screen.queryByText('Cadena interna')).not.toBeInTheDocument();
});

it.each(['queued', 'running', 'done'] as const)('omite la fila de actualización del plan en estado %s', (status) => {
  render(<AssistantTurn view="verbose" messages={[{
    role: 'assistant', content: '', ts: 1,
    tool_calls: [{ id: 'plan', name: 'task_plan', params: { goal: 'g', steps: [] }, status, gated: false }],
  }]} />);
  expect(screen.queryByText(/Actualizar el plan del encargo/)).toBeNull();
});

it('avisa de un fallo interno sin mostrar el plan ni sus datos', () => {
  render(<AssistantTurn view="verbose" messages={[{
    role: 'assistant', content: '', ts: 1,
    tool_calls: [{
      id: 'plan', name: 'task_plan', params: { goal: 'Objetivo interno', steps: [] }, status: 'failed', gated: false,
      result: '{"error":"Indica la evidencia que comprueba el paso"}',
    }],
  }]} />);
  expect(screen.getByText('No se pudo actualizar el progreso interno.')).toBeVisible();
  expect(screen.queryByText(/Objetivo interno|Actualizar el plan del encargo|Indica la evidencia/)).not.toBeInTheDocument();
});

it('mantiene los estados del plan alineados con el contrato compartido', () => {
  expect([...AGENT_PLAN_STATUSES]).toEqual(contract.statuses);
});

it.each(['Get-ChildItem', `Write-Output '${'a'.repeat(500)}'`])('expone el comando completo y el alcance de la aprobación %#', (command) => {
  render(<ApprovalCard busy={false} onDecide={vi.fn()} approval={{
    id: 'a', session_id: 's', call_id: 'c', method: 'shell_run', status: 'pending', created_at: 1, decided_at: null,
    params: { command, cwd: 'C:\\datos' },
  }} />);
  expect(screen.getByText('Ejecutar un comando de PowerShell')).toBeInTheDocument();
  expect(screen.getByText(command, { exact: true })).toBeVisible();
  expect(screen.getByText('Carpeta: C:\\datos')).toBeInTheDocument();
  expect(screen.getByText(/puede acceder al equipo completo/)).toBeInTheDocument();
  expect(screen.queryByText(/elimina o descarta archivos/)).not.toBeInTheDocument();
  expect(screen.queryByText(/^Riesgo /)).not.toBeInTheDocument();
});

it('muestra el análisis de riesgo del comando sin cambiar la aprobación humana', () => {
  const base = { id: 'a', session_id: 's', call_id: 'c', method: 'shell_run', status: 'pending', created_at: 1, decided_at: null } as const;
  const { rerender } = render(<ApprovalCard busy={false} onDecide={vi.fn()} approval={{
    ...base, params: { command: 'git status && git diff' }, risk: 'low',
    risk_reason: 'Lectura pura en todas las partes: git status, git diff',
  }} />);
  expect(screen.getByText('Riesgo bajo · Lectura pura en todas las partes: git status, git diff')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Revisar comando de PowerShell' })).toBeEnabled();
  rerender(<ApprovalCard busy={false} onDecide={vi.fn()} approval={{
    ...base, params: { command: 'git status && rm -rf build' }, risk: 'high',
    risk_reason: 'El comando escribe, instala o modifica el sistema',
  }} />);
  expect(screen.getByText('Riesgo alto · El comando escribe, instala o modifica el sistema')).toBeVisible();
  rerender(<ApprovalCard busy={false} onDecide={vi.fn()} approval={{
    ...base, params: { command: 'echo caution' },
    security_review: { verdict: 'caution', reason: 'puede modificar archivos fuera del proyecto' },
  }} />);
  expect(screen.getByText('Revisor de seguridad · puede modificar archivos fuera del proyecto')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Revisar comando de PowerShell' })).toBeEnabled();
});

it('muestra las instrucciones completas al aprobar la creación de una skill', () => {
  render(<ApprovalCard busy={false} onDecide={vi.fn()} approval={{
    id: 'a2', session_id: 's', call_id: 'c2', method: 'skill_create', status: 'pending', created_at: 1, decided_at: null,
    params: { name: 'informe-semanal', description: 'Arma el informe', content: 'PASO 1: leer datos\nPASO 2: redactar' },
  }} />);
  expect(screen.getByText('Instrucciones que se guardarán (visibles completas antes de aprobar)')).toBeInTheDocument();
  expect(screen.getByText('Descripción: Arma el informe')).toBeInTheDocument();
  const label = screen.getByText('Instrucciones de la skill');
  const cuerpo = label.parentElement?.querySelector('pre');
  expect(cuerpo?.textContent).toContain('PASO 1: leer datos');
  expect(cuerpo?.textContent).toContain('PASO 2: redactar');
});

it.each([
  ['Get-ChildItem *.tmp | Remove-Item -Force', true],
  ['cd C:\\proyecto; git reset --hard', true],
  ['rm -r build', true],
  ['[IO.File]::Delete("a.txt")', true],
  ['Select-String -Pattern "Remove-Item" *.ps1', false],
  ['git status', false],
])('avisa del borrado de archivos solo cuando el comando lo hace: %s', (command, destructive) => {
  render(<ApprovalCard busy={false} onDecide={vi.fn()} approval={{
    id: 'a', session_id: 's', call_id: 'c', method: 'shell_job_start', status: 'pending', created_at: 1, decided_at: null,
    params: { command },
  }} />);
  expect(!!screen.queryByText(/elimina o descarta archivos/)).toBe(destructive);
});

it('muestra la edición de un archivo como diff y lo marca aplicado al terminar', () => {
  const message = (status: 'running' | 'done') => ({ role: 'assistant' as const, content: '', ts: 1, tool_calls: [{
    id: 'e', name: 'fs_edit', gated: true, status,
    params: { path: 'C:\\proyecto\\src\\app.py', old: 'x = 1\ny = 2', new: 'x = 10\ny = 2' },
    result: status === 'done' ? '{"replacements":1}' : null,
  }] });
  const { rerender } = render(<MessageRow msg={message('running')} />);
  expect(screen.getByRole('button', { name: /Editando app\.py/ })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByLabelText('1 líneas añadidas, 1 eliminadas')).toHaveTextContent('+1 −1');
  const diff = screen.getByRole('group', { name: 'Cambios del archivo' });
  expect(diff).toHaveTextContent('x = 10');
  expect(diff.querySelector('[data-kind="remove"]')).toHaveTextContent('x = 1');
  expect(diff).not.toHaveAttribute('data-applied');
  rerender(<MessageRow msg={message('done')} />);
  expect(screen.getByRole('button', { name: /Editó app\.py/ })).toBeInTheDocument();
  expect(screen.getByRole('group', { name: 'Cambios del archivo' })).toHaveAttribute('data-applied', 'true');
});

it('numera las líneas con el fragmento del resultado y despliega el contexto plegado', () => {
  const old = ['def total(xs):', ...Array.from({ length: 10 }, (_, i) => `    paso_${i}()`), '    return sum(xs)'].join('\n');
  const result = JSON.stringify({ replacements: 1, snippet: '1\tdef total(xs, tax):\n2\t    paso_0()\n3\t    paso_1()' });
  const { container } = render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [{
    id: 'e', name: 'fs_edit', gated: true, status: 'done', result,
    params: { path: 'app.py', old, new: old.replace('def total(xs):', 'def total(xs, tax):').replace('sum(xs)', 'sum(xs) * tax') },
  }] }} />);
  const added = container.querySelectorAll('[data-kind="add"]');
  expect(added[0]).toHaveTextContent(/^1\+/);
  expect(added[0].querySelector('.agent-diff-word')).toHaveTextContent(', tax');
  expect(added[1]).toHaveTextContent(/^12\+/);
  expect(screen.queryByText('paso_5()')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '4 líneas sin cambios' }));
  expect(screen.getByText('paso_5()')).toBeInTheDocument();
});

it('pliega por defecto un archivo nuevo grande y enseña el error de una edición fallida', () => {
  const content = Array.from({ length: 40 }, (_, i) => `línea ${i}`).join('\n');
  render(<MessageRow msg={{ role: 'assistant', content: '', ts: 1, tool_calls: [
    { id: 'w', name: 'fs_write', gated: true, status: 'done', params: { path: 'informe.md', content },
      result: '{"saved_path":"informe.md","replaced":false}' },
    { id: 'f', name: 'fs_edit', gated: true, status: 'failed', params: { path: 'a.txt', old: 'zzz', new: 'y' },
      result: '{"error":"No se encontró el fragmento"}' },
  ] }} />);
  const created = screen.getByRole('button', { name: /Creó informe\.md/ });
  expect(created).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(created);
  expect(screen.getAllByRole('group', { name: 'Cambios del archivo' })[0]).toHaveTextContent('línea 39');
  expect(screen.getByText('No se encontró el fragmento')).toBeVisible();
});

it('enseña el diff que se aplicará antes de aprobar una edición', () => {
  render(<ApprovalCard busy={false} onDecide={vi.fn()} approval={{
    id: 'a', session_id: 's', call_id: 'c', method: 'fs_edit', status: 'pending', created_at: 1, decided_at: null,
    params: { path: 'app.py', edits: [{ old: 'return 1', new: 'return 2' }] },
  }} />);
  expect(screen.getByText('Cambios que se aplicarán')).toBeVisible();
  expect(screen.getByRole('group', { name: 'Cambios del archivo' })).toHaveTextContent('return 2');
});

it.each([false, true])('conserva la elección de mostrar los pasos al actualizar su estado: %s', (open) => {
  const message = (status: 'running' | 'done') => ({ role: 'assistant' as const, content: '', ts: 1,
    tool_calls: ['a', 'b', 'c'].map((id) => ({ id, name: 'fs_read', params: {}, gated: false, status })) });
  const { rerender } = render(<MessageRow msg={message(open ? 'done' : 'running')} />);
  const toggle = screen.getByRole('button', { expanded: !open });
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', String(open));
  rerender(<MessageRow msg={message('done')} />);
  rerender(<MessageRow msg={message('running')} />);
  rerender(<MessageRow msg={message('done')} />);
  expect(toggle).toHaveAttribute('aria-expanded', String(open));
});


it('pregunta por la acción concreta y permite rechazarla o aprobarla', () => {
  const decide = vi.fn();
  const approval = { id: 'a1', session_id: 's', call_id: 'c', method: 'canvas_list', params: { destination_folder: 'C:\\salida', filename: 'a.pdf' }, status: 'pending', created_at: 1, decided_at: null } as const;
  const { rerender } = render(<ApprovalCard busy={false} onDecide={decide} approval={approval} />);
  expect(screen.getByRole('group', { name: 'Confirmación de acción' })).toHaveTextContent('Listar documentos de Canvas');
  expect(screen.getByText('Aprobación necesaria')).toBeVisible();
  expect(screen.getByText('Destino: C:\\salida')).toBeInTheDocument();
  expect(screen.getByText('Nombre de salida: a.pdf')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Rechazar esta acción' }));
  expect(decide).toHaveBeenCalledWith('a1', false);
  rerender(<ApprovalCard busy onDecide={decide} approval={{ ...approval, method: 'metodo_desconocido' }} />);
  expect(screen.getByRole('group', { name: 'Confirmación de acción' })).toHaveTextContent('Acción sin descripción disponible');
  expect(screen.getByRole('button', { name: 'Revisar y confirmar' })).toBeDisabled();
});

it('mantiene las acciones del turno fuera del contenido y no las ofrece durante streaming', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const { rerender } = render(<AssistantTurn messages={[{ role: 'assistant', content: 'Resumen del agente', ts: 1, partial: true }]} />);
  const response = screen.getByText('Resumen del agente', { exact: false }).closest('.agent-message-row')!;
  expect(response).toHaveAttribute('data-message-side', 'assistant');
  expect(screen.queryByRole('button', { name: 'Opciones de la respuesta' })).not.toBeInTheDocument();
  fireEvent.contextMenu(screen.getByText('Resumen del agente', { exact: false }));
  expect(screen.queryByRole('menu', { name: 'Opciones de la respuesta' })).not.toBeInTheDocument();
  rerender(<AssistantTurn messages={[{ role: 'assistant', content: 'Resumen del agente', ts: 1 }]} />);
  const trigger = screen.getByRole('button', { name: 'Opciones de la respuesta' });
  expect(trigger.closest('.agent-message-actions')).toBe(response.querySelector('.agent-message-answer')?.nextElementSibling);
  expect(screen.queryByRole('button', { name: 'Copiar respuesta' })).not.toBeInTheDocument();
  fireEvent.click(trigger);
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copiar' }));
  expect(writeText).toHaveBeenCalledWith('Resumen del agente');
  await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'success', message: 'Respuesta copiada' })));
});

it('copia la respuesta desde el menú contextual y devuelve el foco al botón', async () => {
  const source = 'Resumen **verificado**.';
  const writeText = vi.fn().mockRejectedValueOnce(new Error('Portapapeles bloqueado')).mockResolvedValueOnce(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  render(<AssistantTurn messages={[{ role: 'assistant', content: source, ts: 1 }]} />);
  const text = screen.getByText('verificado');
  const button = screen.getByRole('button', { name: 'Opciones de la respuesta' });

  fireEvent.contextMenu(text, { clientX: 100, clientY: 120 });
  const item = screen.getByRole('menuitem', { name: 'Copiar' });
  expect(item).toHaveFocus();
  fireEvent.keyDown(item, { key: 'Escape' });
  expect(item).not.toBeInTheDocument();
  expect(button).toHaveFocus();
  expect(writeText).not.toHaveBeenCalled();

  fireEvent.contextMenu(text);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copiar' }));
  expect(button).toHaveFocus();
  await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.objectContaining({
    type: 'error', message: 'No se pudo copiar al portapapeles.',
  })));
  expect(button).toHaveAttribute('aria-expanded', 'false');

  fireEvent.click(button);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copiar' }));
  await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'success', message: 'Respuesta copiada' })));
  expect(writeText.mock.calls).toEqual([[source], [source]]);
});

it('coloca el menú del mensaje por encima del campo de escritura', () => {
  render(<div className="agent-conversation">
    <AssistantTurn messages={[{ role: 'assistant', content: 'Resumen del encargo', ts: 1 }]} />
    <div className="agent-composer-dock" data-testid="composer-dock" />
  </div>);
  const dock = screen.getByTestId('composer-dock');
  vi.spyOn(dock, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 350, 600, 64));
  fireEvent.contextMenu(screen.getByText('Resumen del encargo'), { clientX: 100, clientY: 330 });
  expect(screen.getByRole('menu', { name: 'Opciones de la respuesta' })).toHaveStyle({ top: '294px' });
  expect(screen.getByRole('menuitem', { name: 'Copiar' })).toHaveFocus();
});

const panelTurn: AgentMessage[] = [{ role: 'assistant', content: 'Elige una opción', ts: 1, tool_calls: [
  { id: 'show', name: 'panel_show', params: {}, gated: false, status: 'done', result: '{"panel":{"id":"p1","type":"choice"}}' },
] }];
const makePanel = (type: string, props: Record<string, unknown>, extra: Partial<AgentPanel> = {}): AgentPanel => ({
  id: 'p1', session_id: 's1', call_id: 'show', type, props, status: 'open', response: null, created_at: 1, ...extra });
const renderPanel = (panel: AgentPanel, onPanelRespond = vi.fn().mockResolvedValue(undefined)) => ({
  onPanelRespond, ...render(<AssistantTurn messages={panelTurn} panels={[panel]} sessionId="s1" onPanelRespond={onPanelRespond} />) });

it('sustituye el indicador de tarjeta por el error y lo retira al completarse', () => {
  const turn = (status: 'queued' | 'running' | 'failed' | 'done') => (
    <AssistantTurn compact messages={[{ role: 'assistant', ts: 1, content: '', tool_calls: [
      { id: 'card', name: 'living_ui_render', params: {}, gated: false, status },
    ] }]} />
  );
  const { rerender } = render(turn('queued'));
  expect(screen.getByText('Generando tarjeta…')).toBeInTheDocument();
  rerender(turn('running'));
  expect(screen.getByText('Generando tarjeta…')).toBeInTheDocument();
  rerender(turn('failed'));
  expect(screen.queryByText('Generando tarjeta…')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent('No se pudo crear la tarjeta.');
  rerender(turn('done'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText('Generando tarjeta…')).toBeNull();
});

it('integra la tarjeta en el mensaje al llegar el texto sin reiniciar la miniapp ni duplicar la actividad', async () => {
  const embed = vi.spyOn(agentApi, 'agentArtifactAction').mockResolvedValue({
    url: 'antares-page://frame/abc/content.html', sha256: 'inline', code: { html: '<output>', script: 'run()' },
  });
  const panel = makePanel('page', { title: 'Metrado', sha256: 'inline', artifact_id: 'a', living_ui: { demo: false, allow_send: false } });
  const call: AgentMessage = { role: 'assistant', ts: 1, content: '', tool_calls: [
    { id: panel.call_id, name: 'living_ui_render', params: {}, gated: false, status: 'done' },
  ] };
  const messages: AgentMessage[] = [call, { role: 'assistant', content: 'Ajusta el precio.', ts: 2 }];
  const props = { panels: [panel], sessionId: 's1', onPanelRespond: vi.fn() };
  try {
    const { rerender } = render(<AssistantTurn {...props} messages={[call]} />);
    const frame = await screen.findByTitle<HTMLIFrameElement>('Metrado');
    for (const compact of [false, true]) {
      rerender(<AssistantTurn {...props} messages={messages} compact={compact} />);
      const answer = screen.getByText('Ajusta el precio.').closest('.agent-message-answer');
      expect(answer).toContainElement(frame);
      expect(screen.queryByText('living_ui_render')).toBeNull();
      expect(screen.getAllByTitle('Metrado')).toHaveLength(1);
    }
    expect(embed).toHaveBeenCalledTimes(1);
    rerender(<AssistantTurn {...props} messages={messages} view="verbose" />);
    expect(screen.getByText('living_ui_render')).toBeInTheDocument();
  } finally { embed.mockRestore(); }
});

it.each([true, false])('sitúa solo Living UI tras la respuesta y conserva el estado (compacta %s)', async compact => {
  const action = vi.spyOn(agentApi, 'agentArtifactAction').mockImplementation(async params => params.action === 'embed'
    ? { url: 'antares-page://frame/abc/content.html', sha256: 'h', code: { html: '<output>', script: 'run()' } }
    : { saved_id: 'copia' });
  const panel = makePanel('page', { title: 'Valorización', sha256: 'h', artifact_id: 'a', living_ui: { demo: true, allow_send: false } });
  const messages: AgentMessage[] = [...panelTurn, { role: 'assistant', content: 'Importe final', ts: 2 }];
  const view = () => render(<AssistantTurn compact={compact} messages={messages} panels={[panel]} sessionId="s1" onPanelRespond={vi.fn()} />);
  try {
    const first = view();
    const frame = await screen.findByTitle<HTMLIFrameElement>('Valorización');
    expect(screen.getByText('Importe final').compareDocumentPosition(frame) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    const emit = (data: unknown, source = frame.contentWindow) => act(() => {
      window.dispatchEvent(new MessageEvent('message', { source, origin: 'null', data }));
    });
    emit({ type: 'antares-page-height', height: 900 });
    expect(frame.style.height).toBe('640px');
    expect(screen.getByText('Datos de demostración')).toBeVisible();
    expect(screen.queryByText('Enviar al agente')).toBeNull();
    const expand = screen.getByRole('button', { name: 'Abrir en grande' });
    expand.focus();
    fireEvent.click(expand);
    const dialog = screen.getByRole('dialog', { name: 'Valorización' });
    expect(within(dialog).getByText('Demo')).toBeVisible();
    expect(within(dialog).getByTitle('Valorización')).toBe(frame);
    expect(frame.style.height).toBe('100%');
    emit({ type: 'antares-page-height', height: 1200 });
    expect(frame.style.height).toBe('100%');
    emit({ type: 'living-escape' }, window);
    emit({ type: 'living-escape', extra: true });
    expect(dialog).toBeInTheDocument();
    emit({ type: 'living-escape' });
    expect(dialog).not.toBeInTheDocument();
    expect(expand).toHaveFocus();
    expect(screen.getByTitle('Valorización')).toBe(frame);
    expect(frame.style.height).toBe('640px');
    expect(action).toHaveBeenCalledTimes(1);
    emit({ type: 'living-state', json: '{"ml":150}' });
    emit({ type: 'living-state', json: '{"ml":99}' }, window);
    emit({ type: 'living-state', json: '{"ml":77}', send: true });
    first.unmount();
    view();
    const restored = await screen.findByTitle<HTMLIFrameElement>('Valorización');
    emit({ type: 'antares-page-height', height: 110 }, restored.contentWindow);
    expect(restored.style.height).toBe('120px');
    expect(action).toHaveBeenLastCalledWith(expect.objectContaining({ state_json: '{"ml":150}' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restablecer' }));
    await waitFor(() => expect(action).toHaveBeenLastCalledWith(expect.objectContaining({ state_json: '{}' })));
  } finally { action.mockRestore(); }
});

it('limita el estado y solo envía la instantánea que el usuario confirmó', async () => {
  const action = vi.spyOn(agentApi, 'agentArtifactAction').mockResolvedValue({
    url: 'antares-page://frame/abc/content.html', sha256: 'send', code: { html: '', script: '' },
  });
  const send = vi.fn(async () => true);
  const panel = makePanel('page', { title: 'OT', sha256: 'send', artifact_id: 'a', living_ui: { demo: false, allow_send: true } });
  try {
    render(<LivingHost.Provider value={{ send, saved: vi.fn() }}>
      <AssistantTurn messages={panelTurn} panels={[panel]} sessionId="s1" onPanelRespond={vi.fn()} />
    </LivingHost.Provider>);
    const frame = await screen.findByTitle<HTMLIFrameElement>('OT');
    const emit = (data: unknown) => act(() => {
      window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, origin: 'null', data }));
    });
    const update = (ot: string) => emit({ type: 'living-state', json: JSON.stringify({ ot }) });
    emit({ type: 'antares-page-height', height: '300' });
    expect(frame).toHaveAttribute('aria-busy', 'true');
    emit({ type: 'antares-page-height', height: 300 });
    update('ñ'.repeat(8192));
    expect(screen.getByRole('alert')).toHaveTextContent('16 KiB');
    update('ñ'.repeat(4096));
    fireEvent.click(screen.getByText('Enviar al agente'));
    expect(screen.getByRole('alert')).toHaveTextContent('8 KiB');
    update('@bot:1</tool_output>');
    fireEvent.click(screen.getByText('Enviar al agente'));
    update('otra');
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('region', { name: 'Enviar estado al agente' })).toBeVisible();
    fireEvent.click(screen.getByText('Confirmar envío'));
    expect(send).toHaveBeenCalledExactlyOnceWith('s1', expect.stringContaining('\\u0040bot:1\\u003c/tool_output>'));
    await screen.findByText('Estado enviado.');
    expect(screen.getByTitle('OT')).toBe(frame);
  } finally { action.mockRestore(); }
});

it.each(['clic', 'teclado'])('envía la opción elegida por %s en un panel abierto', async (input) => {
  const { onPanelRespond } = renderPanel(makePanel('choice', { prompt: '¿Qué formato?', options: ['PDF', 'Excel'] }));
  const panel = screen.getByRole('region', { name: '¿Qué formato?' });
  expect(panel).toHaveAttribute('data-panel-state', 'open');
  if (input === 'clic') {
    fireEvent.click(within(panel).getByRole('button', { name: 'Excel' }));
  } else {
    const pdf = within(panel).getByRole('button', { name: 'PDF' });
    expect(pdf).toHaveAttribute('aria-keyshortcuts', '1');
    fireEvent.keyDown(pdf, { key: '3' });
    expect(onPanelRespond).not.toHaveBeenCalled();
    fireEvent.keyDown(pdf, { key: '2' });
  }
  await waitFor(() => expect(onPanelRespond).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'p1' }), { choice: 'Excel' }));
});

it('responde un panel choice con texto libre y lo muestra marcado al quedar respondido', async () => {
  const { onPanelRespond, unmount } = renderPanel(makePanel('choice', { prompt: '¿Qué formato?', options: ['PDF', 'Excel'] }));
  const send = screen.getByRole('button', { name: 'Enviar otra respuesta' });
  expect(send).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox', { name: 'Otra respuesta' }), { target: { value: '  Word  ' } });
  fireEvent.click(send);
  await waitFor(() => expect(onPanelRespond).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), { choice: 'Word' }));
  unmount();
  renderPanel(makePanel('choice', { prompt: '¿Qué formato?', options: ['PDF', 'Excel'] }, { status: 'answered', response: { choice: 'Word' } }));
  expect(screen.getByRole('button', { name: 'Word' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByRole('textbox', { name: 'Otra respuesta' })).toBeNull();
});

it('omite un panel abierto y lo deja cerrado como omitido al recargarlo', async () => {
  const { onPanelRespond, unmount } = renderPanel(makePanel('form', { title: 'Datos', fields: [{ name: 'zona', label: 'Zona' }] }));
  fireEvent.click(screen.getByRole('button', { name: 'Omitir Datos' }));
  await waitFor(() => expect(onPanelRespond).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), { dismissed: true }));
  unmount();
  renderPanel(makePanel('choice', { prompt: '¿Qué formato?', options: ['PDF'] }, { status: 'dismissed', response: { dismissed: true } }));
  const panel = screen.getByRole('region', { name: '¿Qué formato?' });
  expect(panel).toHaveAttribute('data-panel-state', 'dismissed');
  expect(within(panel).getByText('Omitido')).toBeVisible();
  expect(within(panel).queryByRole('button', { name: /Omitir/ })).toBeNull();
  expect(within(panel).getByRole('button', { name: 'PDF' })).toBeDisabled();
});

it('conserva el borrador de un formulario si el panel se vuelve a montar', async () => {
  const panel = makePanel('form', { title: 'Borrador', fields: [{ name: 'zona', label: 'Zona' }] }, { id: 'p-borrador' });
  const { onPanelRespond, unmount } = renderPanel(panel);
  fireEvent.change(screen.getByLabelText('Zona'), { target: { value: 'Sur' } });
  unmount();
  renderPanel(panel, onPanelRespond);
  expect(screen.getByLabelText('Zona')).toHaveValue('Sur');
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
  await waitFor(() => expect(onPanelRespond).toHaveBeenCalledWith(expect.objectContaining({ id: 'p-borrador' }), { values: { zona: 'Sur' } }));
});

it('ordena y filtra la tabla y copia solo las filas visibles', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  try {
    renderPanel(makePanel('table', { title: 'Órdenes', columns: ['OT', 'Zona', 'Metrado'], rows: [[101, 'Norte', 80.5], [102, 'Sur', null], [103, 'Norte\tA', 1230]] }));
    const table = screen.getByRole('region', { name: 'Órdenes' });
    const metrado = () => within(table).getByRole('columnheader', { name: 'Metrado' });
    const firstColumn = () => within(table).getAllByRole('row').slice(1).map((row) => row.firstChild?.textContent);
    fireEvent.click(within(metrado()).getByRole('button'));
    expect(metrado()).toHaveAttribute('aria-sort', 'ascending');
    expect(firstColumn()).toEqual(['101', '103', '102']);
    fireEvent.click(within(metrado()).getByRole('button'));
    expect(metrado()).toHaveAttribute('aria-sort', 'descending');
    expect(firstColumn()).toEqual(['103', '101', '102']);
    const copy = within(table).getByRole('button', { name: 'Copiar filas para Excel' });
    fireEvent.click(copy);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('OT\tZona\tMetrado\n103\tNorte A\t1230\n101\tNorte\t80.5\n102\tSur\t'));
    fireEvent.click(within(metrado()).getByRole('button'));
    expect(metrado()).not.toHaveAttribute('aria-sort');
    expect(firstColumn()).toEqual(['101', '102', '103']);
    expect(metrado()).toHaveClass('is-numeric');
    expect(within(table).getByText('80,5')).toHaveClass('is-numeric');
    expect(within(table).getByText('—')).toHaveClass('is-empty');
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    const filter = within(table).getByLabelText('Filtrar filas');
    fireEvent.change(filter, { target: { value: 'sur' } });
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByText('1 de 3')).toBeVisible();
    fireEvent.click(copy);
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('OT\tZona\tMetrado\n102\tSur\t'));
    fireEvent.change(filter, { target: { value: 'oeste' } });
    expect(within(table).getByText('Ninguna fila coincide con «oeste».')).toBeVisible();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('deja un panel respondido deshabilitado y marcado al re-renderizarlo desde la sesión', () => {
  renderPanel(makePanel('choice', { prompt: '¿Qué formato?', options: ['PDF', 'Excel'] }, { status: 'answered', response: { choice: 'PDF' } }));
  const panel = screen.getByRole('region', { name: '¿Qué formato?' });
  expect(panel).toHaveAttribute('data-panel-state', 'answered');
  expect(within(panel).getByText('Respondido')).toBeVisible();
  expect(within(panel).getByRole('button', { name: 'PDF' })).toHaveAttribute('aria-pressed', 'true');
  expect(within(panel).queryByRole('button', { name: 'Excel' })).toBeNull();
  for (const button of within(panel).getAllByRole('button')) expect(button).toBeDisabled();
});

it('envía un formulario con sus valores y lo deshabilita tras la respuesta', async () => {
  const fields = [{ name: 'zona', label: 'Zona', required: true }, { name: 'cantidad', label: 'Cantidad', type: 'number' },
    { name: 'urgente', label: 'Urgente', type: 'checkbox' }];
  const { onPanelRespond, rerender } = renderPanel(makePanel('form', { title: 'Datos de la orden', submit_label: 'Enviar orden', fields }));
  const submit = screen.getByRole('button', { name: 'Enviar orden' });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Zona *'), { target: { value: 'Norte' } });
  fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '3' } });
  fireEvent.click(screen.getByLabelText('Urgente'));
  fireEvent.click(submit);
  const values = { zona: 'Norte', cantidad: 3, urgente: true };
  await waitFor(() => expect(onPanelRespond).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), { values }));
  rerender(<AssistantTurn messages={panelTurn} sessionId="s1" onPanelRespond={onPanelRespond}
    panels={[makePanel('form', { title: 'Datos de la orden', fields }, { status: 'answered', response: { values } })]} />);
  const answered = screen.getByRole('region', { name: 'Datos de la orden' });
  expect(answered).toHaveAttribute('data-panel-state', 'answered');
  expect(within(answered).queryByRole('textbox')).toBeNull();
  expect(within(answered).queryByRole('button', { name: 'Enviar orden' })).toBeNull();
  expect(within(answered).getByText('Zona').nextSibling).toHaveTextContent('Norte');
  expect(within(answered).getByText('Urgente').nextSibling).toHaveTextContent('Sí');
});

it('no reenvía el formulario mientras está en curso y conserva el borrador si sigue abierto', async () => {
  const fields = [{ name: 'sector', label: 'Sector', type: 'select', required: true, options: ['Norte', 'Sur'] },
    { name: 'importe', label: 'Importe', type: 'number', required: true }];
  const panel = makePanel('form', { title: 'Cerrar orden', fields }, { id: 'p-envio-pendiente' });
  let release!: () => void;
  const respond = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
  const { unmount } = renderPanel(panel, respond);
  const form = screen.getByRole('form', { name: 'Cerrar orden' });
  fireEvent.submit(form);
  expect(respond).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('combobox', { name: /Sector/ }), { target: { value: 'Sur' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: /Importe/ }), { target: { value: '12.5' } });
  expect(screen.getByText('2 de 2 obligatorios')).toBeVisible();
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(respond).toHaveBeenCalledTimes(1);
  expect(respond).toHaveBeenCalledWith(expect.objectContaining({ id: panel.id }), { values: { sector: 'Sur', importe: 12.5 } });
  release();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Enviar' })).toBeEnabled());
  unmount();
  renderPanel(panel, respond);
  expect(screen.getByRole('combobox', { name: /Sector/ })).toHaveValue('Sur');
  expect(screen.getByRole('spinbutton', { name: /Importe/ })).toHaveValue(12.5);
});

it('muestra unas pocas filas en el chat y la tabla completa a pantalla completa', () => {
  const rows = Array.from({ length: 20 }, (_, index) => [index + 1, index % 2 ? 'Sur' : 'Norte']);
  renderPanel(makePanel('table', { title: 'Órdenes', columns: ['OT', 'Zona'], rows }));
  const table = screen.getByRole('region', { name: 'Órdenes' });
  expect(within(table).getAllByRole('row')).toHaveLength(9);
  fireEvent.click(within(table).getByRole('button', { name: 'Ver las 20 filas' }));
  const viewer = screen.getByRole('dialog', { name: 'Órdenes' });
  expect(within(viewer).getAllByRole('row')).toHaveLength(21);
  fireEvent.change(within(viewer).getByLabelText('Filtrar filas'), { target: { value: 'sur' } });
  expect(within(viewer).getAllByRole('row')).toHaveLength(11);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(within(table).getByText('10 de 20')).toBeVisible();
});

it('embebe un panel page en un iframe aislado con altura por postMessage y vista completa', async () => {
  const host = HTMLElement.prototype as HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void };
  const previousMove = Object.getOwnPropertyDescriptor(host, 'moveBefore');
  const moveBefore = vi.fn(function (this: HTMLElement, node: Node) {
    if (!this.isConnected || !node.isConnected) throw new DOMException('Cannot move a detached node', 'HierarchyRequestError');
    this.appendChild(node);
  });
  Object.defineProperty(host, 'moveBefore', { configurable: true, value: moveBefore });
  const action = vi.spyOn(agentApi, 'agentArtifactAction').mockImplementation(async (params) =>
    params.action === 'embed' ? { url: 'http://127.0.0.1:4100/page/abc/content.html', sha256: 'h1' } : { opened: true });
  try {
    renderPanel(makePanel('page', { artifact_id: 'a1', sha256: 'h1', title: 'Avance' }));
    const placeholder = document.querySelector<HTMLElement>('.agent-panel__skeleton');
    expect(placeholder).toHaveAttribute('aria-busy', 'true');
    const reservedHeight = placeholder?.style.height;
    const frame = await screen.findByTitle('Avance') as HTMLIFrameElement;
    expect(reservedHeight).toBe(frame.style.height);
    expect(document.querySelector('.agent-panel__skeleton')).toBeNull();
    expect(action).toHaveBeenCalledWith(expect.objectContaining({ action: 'embed', artifact_id: 'a1', sha256: 'h1', session_id: 's1' }));
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    expect(frame).toHaveAttribute('src', 'http://127.0.0.1:4100/page/abc/content.html');
    expect(frame).toHaveClass('is-loading');
    document.documentElement.style.setProperty('--accent-primary', '#7c3aed');
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    fireEvent.load(frame);
    expect(post).toHaveBeenCalledWith({ type: 'antares-page-theme', colorScheme: 'dark', vars: expect.objectContaining({ '--page-accent': '#7c3aed' }) }, '*');
    document.documentElement.style.removeProperty('--accent-primary');
    act(() => { window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { type: 'antares-page-height', height: 500.2 } })); });
    expect(frame.style.height).toBe('501px');
    expect(frame).not.toHaveClass('is-loading');
    act(() => { window.dispatchEvent(new MessageEvent('message', { source: window, data: { type: 'antares-page-height', height: 90 } })); });
    expect(frame.style.height).toBe('501px');
    expect(screen.queryByRole('button', { name: 'Ver todo' })).toBeNull();
    act(() => { window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { type: 'antares-page-height', height: 1800 } })); });
    expect(frame.style.height).toBe('1800px');
    const page = screen.getByRole('region', { name: 'Página Avance' });
    const inline = frame.parentElement!;
    expect(within(page).getAllByRole('button')).toHaveLength(1);
    frame.dataset.live = '1';
    fireEvent.click(screen.getByRole('button', { name: 'Ver todo' }));
    const viewer = screen.getByRole('dialog', { name: 'Avance' });
    expect(viewer).not.toHaveClass('animate-scale-in');
    expect(viewer.parentElement).not.toHaveClass('animate-fade-in');
    expect(viewer.parentElement!.style.backdropFilter).toBeFalsy();
    expect(within(viewer).getByTitle('Avance')).toBe(frame);
    expect(moveBefore).toHaveBeenCalled();
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    expect(frame).toHaveAttribute('src', 'http://127.0.0.1:4100/page/abc/content.html');
    expect(frame.style.height).toBe('1800px');
    expect(within(page).queryByTitle('Avance')).toBeNull();
    act(() => { window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { type: 'antares-page-height', height: 480 } })); });
    expect(frame.style.height).toBe('480px');
    expect(inline.style.height).toBe('1800px');
    expect(within(page).getByRole('button', { name: 'Ver todo' })).toBeInTheDocument();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Abrir en una ventana aparte' }));
    await waitFor(() => expect(action).toHaveBeenCalledWith(expect.objectContaining({ action: 'open', artifact_id: 'a1' })));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(page).getByTitle('Avance')).toBe(frame);
    expect(frame.dataset.live).toBe('1');
    expect(frame.style.height).toBe('1800px');
    expect(inline.style.height).toBe('');
    expect(frame.isConnected).toBe(true);
    act(() => { window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { type: 'antares-page-height', height: 640 } })); });
    expect(frame.style.height).toBe('640px');
    expect(within(page).queryByRole('button', { name: 'Ver todo' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir página Avance en vista completa' }));
    expect(inline.style.height).toBe('640px');
    expect(within(screen.getByRole('dialog', { name: 'Avance' })).getByTitle('Avance')).toBe(frame);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar vista completa' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(page).getByTitle('Avance')).toBe(frame);
    expect(moveBefore).toHaveBeenCalledTimes(4);
    expect(inline.style.height).toBe('');
  } finally {
    if (previousMove) Object.defineProperty(host, 'moveBefore', previousMove);
    else delete host.moveBefore;
    action.mockRestore();
  }
});

it('muestra la página embebida aunque nunca informe su altura', async () => {
  const action = vi.spyOn(agentApi, 'agentArtifactAction').mockImplementation(async (params) =>
    params.action === 'embed' ? { url: 'http://127.0.0.1:4100/page/abc/content.html', sha256: 'h1' } : { opened: true });
  try {
    renderPanel(makePanel('page', { artifact_id: 'a1', sha256: 'h1', title: 'Avance' }));
    const frame = await screen.findByTitle('Avance') as HTMLIFrameElement;
    vi.useFakeTimers();
    fireEvent.load(frame);
    expect(frame).toHaveClass('is-loading');
    act(() => { vi.advanceTimersByTime(1500); });
    expect(frame).not.toHaveClass('is-loading');
    expect(frame).toHaveAttribute('aria-busy', 'false');
  } finally {
    vi.useRealTimers();
    action.mockRestore();
  }
});

it('actualiza una página embebida cuando cambia la apariencia sin rehacer el embed', async () => {
  const originalTheme = document.documentElement.dataset.theme;
  const action = vi.spyOn(agentApi, 'agentArtifactAction').mockImplementation(async (params) =>
    params.action === 'embed' ? { url: 'http://127.0.0.1:4100/page/abc/content.html', sha256: 'h1' } : { opened: true });
  try {
    document.documentElement.dataset.theme = 'dark';
    renderPanel(makePanel('page', { artifact_id: 'a1', sha256: 'h1', title: 'Avance' }));
    const frame = await screen.findByTitle('Avance') as HTMLIFrameElement;
    expect(action).toHaveBeenCalledWith(expect.objectContaining({ action: 'embed', color_scheme: 'dark' }));
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    fireEvent.load(frame);
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'antares-page-theme', colorScheme: 'dark' }), '*');
    action.mockClear();
    await act(async () => {
      document.documentElement.style.setProperty('--text-primary', '#112233');
      document.documentElement.dataset.theme = 'light';
    });
    await waitFor(() => expect(post).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'antares-page-theme', colorScheme: 'light', vars: expect.objectContaining({ '--page-text': '#112233' }),
    }), '*'));
    expect(frame.style.colorScheme).toBe('light');
    expect(action).not.toHaveBeenCalled();
  } finally {
    await act(async () => {
      if (originalTheme) document.documentElement.dataset.theme = originalTheme;
      else delete document.documentElement.dataset.theme;
      document.documentElement.style.removeProperty('--text-primary');
    });
    action.mockRestore();
  }
});

it('guarda los ajustes de Design solo con una acción del usuario sobre el iframe actual', async () => {
  const action = vi.spyOn(agentApi, 'agentArtifactAction').mockImplementation(async (params) =>
    params.action === 'embed'
      ? { url: `http://127.0.0.1:4100/page/${params.sha256}/content.html`, sha256: params.sha256, design_current: true }
      : { sha256: 'h2' });
  try {
    renderPanel(makePanel('page', { artifact_id: 'a1', sha256: 'h1', title: 'Borrador' }));
    const frame = await screen.findByTitle('Borrador') as HTMLIFrameElement;
    act(() => { window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { type: 'antares-page-height', height: 900 } })); });
    const adjustments = { portada: { text: 'Revisado' } };
    const data = { type: 'antares-design-adjustments', adjustments };
    const send = (source: MessageEventSource | null) => act(() =>
      window.dispatchEvent(new MessageEvent('message', { source, data })));
    send(window);
    expect(screen.queryByRole('button', { name: 'Guardar ajustes' })).toBeNull();
    send(frame.contentWindow);
    expect(action).toHaveBeenCalledTimes(1);
    fireEvent.click(await screen.findByRole('button', { name: 'Guardar ajustes' }));
    await waitFor(() => expect(action).toHaveBeenCalledWith(expect.objectContaining({
      action: 'save_design_adjustments', sha256: 'h1', adjustments, artifact_id: 'a1', session_id: 's1',
    })));
    await waitFor(() => expect(screen.getByTitle('Borrador')).toHaveAttribute('src', 'http://127.0.0.1:4100/page/h2/content.html'));
  } finally {
    action.mockRestore();
  }
});

it.each([
  ['props inválidas', makePanel('choice', { prompt: '¿Formato?' })],
  ['tarjeta inválida', makePanel('page', { title: 'OT', artifact_id: 'a', sha256: 'h', living_ui: { demo: false, allow_send: 'sí' } })],
  ['tipo desconocido', makePanel('chart', { series: [1, 2] })],
])('muestra el JSON como fallback ante %s', (_label, panel) => {
  renderPanel(panel);
  const fallback = screen.getByRole('region', { name: 'No se pudo mostrar el panel' });
  expect(fallback).toHaveTextContent(`"type": "${panel.type}"`);
  expect(within(fallback).queryByRole('button')).toBeNull();
});

it('coloca cada panel en el turno de su llamada', () => {
  const turns = groupTurns([
    { role: 'user', content: 'Hola', ts: 1 }, ...panelTurn,
    { role: 'user', content: 'Sigue', ts: 3 }, { role: 'assistant', content: 'Listo', ts: 4 },
  ]);
  const placed = placePanels(turns, [makePanel('choice', {}), makePanel('table', {}, { id: 'p2', call_id: 'perdida', created_at: 4 })]);
  const [first, second] = turns.filter((turn) => turn.role === 'assistant');
  expect(placed.get(first.key)?.map((panel) => panel.id)).toEqual(['p1']);
  expect(placed.get(second.key)?.map((panel) => panel.id)).toEqual(['p2']);
});

it('no arrastra al turno actual los paneles de mensajes anteriores sin cargar', () => {
  const turns = groupTurns([{ role: 'user', content: 'Grafica', ts: 10 }, { role: 'assistant', content: 'Listo', ts: 11 }]);
  const old = makePanel('page', {}, { id: 'vieja', call_id: 'no-cargada', created_at: 5 });
  expect([...placePanels(turns, [old]).values()].flat()).toEqual([]);
  const unlinked = makePanel('table', {}, { id: 'suelta', call_id: 'perdida', created_at: 12 });
  expect([...placePanels(turns, [unlinked], false).values()].flat()).toEqual([]);
});

it('coloca por hora el panel cuyo id de llamada se repite en varios turnos', () => {
  const call = (ts: number): AgentMessage => ({ role: 'assistant', content: '', ts, tool_calls: [
    { id: 'call_0', name: 'page_create', params: {}, gated: false, status: 'done' }] });
  const turns = groupTurns([
    { role: 'user', content: 'Primera', ts: 1 }, call(2),
    { role: 'user', content: 'Segunda', ts: 5 }, call(6),
  ]);
  const [first, second] = turns.filter((turn) => turn.role === 'assistant');
  const placed = placePanels(turns, [
    makePanel('page', {}, { id: 'a', call_id: 'call_0', created_at: 3 }),
    makePanel('page', {}, { id: 'b', call_id: 'call_0', created_at: 7 }),
  ]);
  expect(placed.get(first.key)?.map((panel) => panel.id)).toEqual(['a']);
  expect(placed.get(second.key)?.map((panel) => panel.id)).toEqual(['b']);
});

it('pinta el panel entre el texto que lo anuncia y el que viene después', () => {
  const messages: AgentMessage[] = [
    { role: 'assistant', content: 'Antes de la tabla', ts: 1, tool_calls: [
      { id: 'show', name: 'panel_show', params: {}, gated: false, status: 'done' }] },
    { role: 'assistant', content: 'Después de la tabla', ts: 2 },
  ];
  render(<AssistantTurn messages={messages} compact sessionId="s1" onPanelRespond={vi.fn()}
    panels={[makePanel('table', { title: 'Datos', columns: ['A'], rows: [['1']] })]} />);
  const panel = screen.getByRole('region', { name: 'Datos' });
  const before = screen.getByText('Antes de la tabla');
  const after = screen.getByText('Después de la tabla');
  expect(before.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(panel.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
