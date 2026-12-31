'use strict';

const { createHash } = require('node:crypto');
const path = require('node:path');

function makeBridge() {
  const state = { approvals: new Map(), seq: 0, dispatches: [], undoCalls: [] };
  const bridge = async (method, params) => {
    switch (method) {
      case 'agent_internal_path_status':
        if (params.path !== 'acceso.txt') throw new Error('Ruta no autorizada');
        return { exists: true, type: 'file' };
      case 'agent_internal_tools':
        return {
          tools: [
            {
              name: 'fs_read',
              description: 'Lee un archivo',
              gated: false,
              kind: 'backend',
              module: 'computer',
              inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
            },
            {
              name: 'fs_write',
              description: 'Escribe un archivo',
              gated: true,
              kind: 'backend',
              module: 'computer',
              inputSchema: {
                type: 'object',
                properties: { path: { type: 'string' }, content: { type: 'string' }, overwrite: { type: 'boolean', description: 'Permite reemplazar el archivo' } },
              },
            },
            ...['shell_run', 'shell_job_start'].map((name) => ({
              name,
              description: 'Ejecuta un comando',
              gated: true,
              kind: 'backend',
              module: 'computer',
              inputSchema: { type: 'object', properties: { command: { type: 'string', description: 'Comando de PowerShell' } } },
            })),
          ],
        };
      case 'agent_internal_provider':
        return {
          provider: 'faux',
          style: 'openai_chat',
          base_url: 'http://x',
          api_key: 'k',
          auth_type: 'api_key',
          extra_headers: {},
          default_model: 'faux-1',
        };
      case 'agent_internal_approval_ensure': {
        let found = [...state.approvals.values()].find((a) => a.call_id === params.call_id);
        if (!found) {
          found = {
            id: `ap-${++state.seq}`,
            fingerprint: JSON.stringify(params.params),
            batch: params.batch?.map(item => ({ call_id: item.id, params: item.arguments,
              fingerprint: JSON.stringify(item.arguments), resources: [{ path: item.arguments.path }] })),
            session_id: params.session_id,
            call_id: params.call_id,
            method: params.method,
            params: params.params,
            status: 'pending',
            channel: params.channel || null,
            source: null,
            created_at: Date.now(),
            decided_at: null,
            ...(params.method === 'fs_write' ? { resources: [{ path: params.params.path, exists: false }] } : {}),
          };
          state.approvals.set(found.id, found);
        }
        return { approval: { ...found }, temporary_active: !!state.temporary && params.temporary_eligible === true };
      }
      case 'agent_internal_approval_status': {
        const approval = state.approvals.get(params.approval_id);
        return { approval: approval ? { ...approval } : null };
      }
      case 'agent_internal_approval_decide': {
        const approval = state.approvals.get(params.approval_id);
        if (!approval || approval.status !== 'pending') throw new Error('Aprobación inexistente o ya decidida');
        approval.status = params.approve ? 'approved' : 'denied';
        approval.source = params.source || 'manual';
        approval.selected = params.selected;
        approval.reason = params.reason;
        approval.decided_at = Date.now();
        return { approval: { ...approval } };
      }
      case 'agent_internal_approvals_pending':
        return {
          approvals: [...state.approvals.values()].filter(
            (a) => a.session_id === params.session_id && a.status === 'pending',
          ),
        };
      case 'agent_internal_approvals_deny_session': {
        const denied = [];
        for (const approval of state.approvals.values()) {
          if (approval.session_id === params.session_id && approval.status === 'pending') {
            approval.status = 'denied';
            approval.source = 'cancel';
            denied.push(approval.id);
          }
        }
        return { denied };
      }
      case 'agent_internal_dispatch': {
        const approval = params.approval_id ? state.approvals.get(params.approval_id) : null;
        if (params.meta) {
          const record = {
            session_id: params.session_id,
            call_id: params.call_id,
            method: params.name,
            channel: params.channel || (approval && approval.channel) || null,
            approval_source: (approval && approval.source) || 'none',
            op_id: `op-${params.call_id}`,
            status: 'running',
            result: null,
          };
          state.dispatches.push(record);
          return { execute: 'meta', dispatch: record };
        }
        const written = params.name === 'fs_write' && {
          saved_path: path.resolve(params.params.path),
          criterion: 'file_content',
          sha256: createHash('sha256').update(params.params.content).digest('hex'),
          verified: true,
        };
        const record = {
          session_id: params.session_id,
          call_id: params.call_id,
          method: params.name,
          channel: params.channel || (approval && approval.channel) || null,
          approval_source: (approval && approval.source) || 'none',
          status: 'succeeded',
          result: JSON.stringify({ ok: true, tool: params.name, ...written }),
          ...(params.name === 'fs_write' ? { undo: { available: true, kind: 'delete' } } : {}),
        };
        state.dispatches.push(record);
        return { result: record.result, dispatch: record };
      }
      case 'agent_internal_dispatch_result': {
        const record = state.dispatches.find((d) => d.session_id === params.session_id && d.call_id === params.call_id);
        return { result: record ? record.result : null };
      }
      case 'agent_internal_dispatch_cancel':
        return { cancelled: false };
      case 'agent_internal_dispatch_finish': {
        const record = state.dispatches.find((d) => d.op_id === params.op_id);
        if (!record) throw new Error(`dispatch_finish sin reserva: ${params.op_id}`);
        record.status = 'succeeded';
        record.result = params.result;
        return { result: params.result };
      }
      case 'agent_internal_effects':
        if (state.receiptsError) throw state.receiptsError;
        return {
          dispatches: state.dispatches
            .filter((d) => d.session_id === params.session_id)
            .map(({ result, ...rest }) => rest),
        };
      case 'agent_internal_effect_undo':
        state.undoCalls.push(params);
        return { undone: true, call_id: params.call_id, path: 'C:\\tmp\\archivo.txt' };
      case 'agent_internal_mentions':
        return { modules: [], unknown: [], ambiguous: [] };
      case 'agent_internal_memory_context':
        return { context: '', items: [] };
      case 'agent_internal_artifacts':
        return { artifacts: [], questions: [], context: { files: [], accounts: [] } };
      case 'agent_internal_activity':
        return { attention: {} };
      case 'agent_internal_grants_add':
        return { granted: [], rejected: [] };
      case 'agent_internal_grants_revoke':
        return { revoked: 0 };
      case 'agent_internal_grant_remove':
        return { removed: 0 };
      default:
        throw new Error(`bridge desconocido: ${method}`);
    }
  };
  return { bridge, state };
}

module.exports = makeBridge;
