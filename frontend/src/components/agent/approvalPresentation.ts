import approvalCopy from '../../../../shared/agent-approval-copy.json';
import type { AgentApproval } from '../../api/agentApi';
import { channelLabel } from './channels';
import { fileChange, parseUnifiedDiff } from './diffLines';
import { METHOD_LABELS, methodLabel } from './methodLabels';

function textFact(label: string, value: unknown, limit?: number) {
  if (typeof value !== 'string') return null;
  return label + ': ' + value.slice(0, limit);
}

function routineApprovalFacts({ method, params }: AgentApproval) {
  if (method !== 'task_schedule' || params.action !== 'create') return [];
  const trigger = params.trigger as { type?: unknown; path?: unknown; pattern?: unknown } | undefined;
  const zone = typeof params.timezone === 'string' ? params.timezone : 'America/Lima';
  return [
    typeof params.content === 'string' && `Encargo · ${params.content}`,
    typeof params.condition === 'string' && `Solo si · ${params.condition}`,
    typeof params.agent === 'string' && `Agente · ${params.agent}`,
    typeof params.due_at === 'string' && `Inicio · ${params.due_at}`,
    typeof params.every_minutes === 'number' && `Intervalo · ${params.every_minutes} min`,
    typeof params.cron === 'string' && `Cron · ${params.cron} · ${zone}`,
    typeof params.at_local_time === 'string' && `Hora · ${params.at_local_time} · ${zone}`,
    trigger?.type === 'webhook' &&
      typeof trigger.path === 'string' &&
      `Webhook local firmado con HMAC · ${trigger.path}`,
    trigger?.type === 'file_changed' && typeof trigger.path === 'string' && `Carpeta · ${trigger.path}`,
    typeof trigger?.pattern === 'string' && `Archivos · ${trigger.pattern}`,
  ];
}

function credentialApprovalFacts({ method, params }: AgentApproval) {
  if (method === 'http_request') return [textFact('Método', params.method)];
  if (method !== 'lease_issue') return [];
  return [
    textFact('Secreto', params.secret_name),
    textFact('Host', params.host),
    textFact('Alcance', params.scope),
    typeof params.ttl_minutes === 'number' && `Caducidad: ${params.ttl_minutes} min`,
  ];
}

function approvalChannelForRules(approval: AgentApproval) {
  return approval.method === 'lease_issue' ? null : (approval.channel ?? null);
}

function approvalHint(approval: AgentApproval, appGrant: string | null) {
  if (approval.method === 'lease_issue') return 'Antares recordará este secreto y host';
  return appGrant ? 'Solo esta acción · o siempre en esta app' : 'Solo esta acción';
}

function approvalActionLabel(approval: AgentApproval) {
  if (approval.method === 'fs_write' || approval.method === 'fs_edit') return approvalCopy[approval.method];
  const { params, context } = approval;
  const label = Object.prototype.hasOwnProperty.call(METHOD_LABELS, approval.method)
    ? METHOD_LABELS[approval.method]
    : undefined;
  const filename = typeof params.filename === 'string' && params.filename ? params.filename : params.name;
  const mcpServer =
    typeof context?.account === 'string' && context.account.startsWith('MCP: ') ? context.account.slice(5) : null;
  return approval.method === 'drafts_save' && typeof filename === 'string'
    ? `Guardar ${filename}`
    : (label ??
        (mcpServer && typeof context?.tool === 'string'
          ? `Usar ${context.tool} en ${mcpServer}`
          : methodLabel(approval.method) !== approval.method
            ? methodLabel(approval.method)
            : undefined));
}

function approvalFacts(approval: AgentApproval, fileWrite: boolean, hasDraft: boolean) {
  const { params, context } = approval;
  return [
    ...credentialApprovalFacts(approval),
    ...routineApprovalFacts(approval),
    textFact('Elemento', params.id),
    textFact('Nombre', params.name),
    textFact('PDF', context?.filename),
    textFact('Impresora', params.printer_name),
    typeof params.copies === 'number' && `Copias: ${params.copies} · Páginas: ${String(params.pages || 'Todas')}`,
    textFact('Nombre de salida', params.filename),
    textFact('Borrador', params.draft),
    approval.method === 'gdrive_upload' && textFact('Archivo que se reemplaza', params.replace_file_id),
    approval.method === 'onedrive_upload' && textFact('Archivo que se reemplaza', params.replace_item_id),
    textFact('Destino', params.destination_folder),
    textFact('Carpeta remota', params.folder_id),
    textFact('Hoja de cálculo', params.spreadsheet_id),
    textFact('Elemento remoto', params.item_id),
    textFact('Pestaña', params.worksheet),
    textFact('Rango', params.range),
    textFact('Descripción', params.description, 300),
    textFact('Página', params.url),
    textFact('Carpeta', params.cwd),
    (!fileWrite || !approval.resources?.length) && textFact('Ruta', params.path),
    typeof params.target === 'string' &&
      `Abrir: ${params.target}${typeof params.args === 'string' ? ` ${params.args}` : ''}`,
    textFact('Ventana', params.title),
    textFact('Teclas', params.keys),
    textFact('Texto', params.text, 200),
    typeof params.x === 'number' && typeof params.y === 'number' && `Punto: (${params.x}, ${params.y})`,
    textFact('Elemento de la página', params.ref),
    typeof context?.page_url === 'string' && context.page_url !== params.url && `Página actual: ${context.page_url}`,
    !hasDraft && context?.account && `Cuenta: ${context.account}`,
    context?.sheet_id && `Hoja: ${context.sheet_id}`,
    context?.computer?.app && `Aplicación: ${context.computer.app}`,
    context?.computer?.window && `Ventana: ${context.computer.window}`,
    context?.computer?.element && `Elemento: ${context.computer.element}`,
    context?.subagent &&
      `Solicitada por el subagente: ${context.subagent}${context.subagent_role === 'worker' ? ' (worker)' : ''}`,
    ...(approval.resources ?? []).map((resource) => `Archivo: ${resource.path}`),
  ].filter((fact): fact is string => !!fact);
}

export function approvalPresentation(approval: AgentApproval, canSetRule: boolean) {
  const { params, context } = approval;
  const sendingMail = approval.method === 'mail_send';
  const sending = sendingMail || approval.method === 'slack_post';
  const grouped = !!approval.batch?.length;
  const shell = approval.method === 'shell_run' || approval.method === 'shell_job_start';
  const draft = sendingMail ? context?.mail_draft : undefined;
  const alwaysDomain =
    !approval.manual_only &&
    approval.method.startsWith('web_') &&
    context?.policy_blocked === false &&
    typeof context?.domain === 'string' &&
    context.domain
      ? context.domain
      : null;
  const appGrant = !approval.manual_only && typeof context?.computer?.app === 'string' ? context.computer.app : null;
  const action = approvalActionLabel(approval);
  const ruleChannel = approvalChannelForRules(approval);
  const channel = channelLabel(approval.channel);
  const fileWrite = ruleChannel === 'files' && (approval.method === 'fs_write' || approval.method === 'fs_edit');
  const facts = approvalFacts(approval, fileWrite, !!draft);
  const writeDiff = context?.write_diff;
  const change =
    ['fs_write', 'skill_create'].includes(approval.method) && writeDiff && !writeDiff.unchanged
      ? parseUnifiedDiff(writeDiff)
      : fileChange(approval.method, params);
  const ruleButtons = !sending && !grouped && canSetRule && !!ruleChannel && !!channel;
  const temporary =
    !!approval.temporary_scope && !approval.manual_only && !approval.security_review && !grouped && !sending;
  const allowRule =
    !approval.manual_only && ruleChannel !== 'terminal' && ruleChannel !== 'other' && ruleChannel !== 'mensajes';
  return {
    sendingMail,
    sending,
    grouped,
    shell,
    draft,
    alwaysDomain,
    appGrant,
    action,
    ruleChannel,
    channel,
    fileWrite,
    facts,
    ruleButtons,
    change,
    temporary,
    allowRule,
    hint: approvalHint(approval, appGrant),
    confirm: confirmationLabel({ shell, sending, grouped, fileWrite }),
  };
}

function confirmationLabel(mode: { shell: boolean; sending: boolean; grouped: boolean; fileWrite: boolean }) {
  if (mode.shell) return 'Revisar comando';
  if (mode.sending) return 'Enviar';
  if (mode.grouped) return 'Revisar selección';
  return mode.fileWrite ? 'Revisar cambios' : 'Revisar y confirmar';
}
