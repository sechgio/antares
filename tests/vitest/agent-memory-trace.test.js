import { describe, expect, it } from 'vitest';
import loop from '../../electron/agent-loop.js';
import capture from '../../electron/agent-memory-capture.js';
import policy from '../../electron/agent-session-memory.js';
import trace from '../../electron/agent-memory-trace.js';

const { envelopeToolResults } = loop;
const { allowsMemory, traceRequest } = trace;

describe('memoria consultada', () => {
  const context = { id: 'a', version: 1, confidence: 'inferred', via: 'context' };
  const search = { id: 'b', version: 2, confidence: 'confirmed', via: 'search' };
  const result = {
    role: 'toolResult',
    toolName: 'memory_search',
    toolCallId: 'search',
    content: [{ type: 'text', text: JSON.stringify({ items: [{ ...search, content: 'Referencia sintética' }] }) }],
  };
  const message = { role: 'user', content: 'Busca la referencia.' };

  it('limita las herramientas sin ampliar permisos y excluye la captura incluso tras reactivar', () => {
    const session = { id: 's', memory_mode: 'read-only' };
    const read = trace.filterMemoryTools(session, name => name !== 'memory_explain', []);
    expect(read('memory_search')).toBe(true);
    expect(read('memory_explain')).toBe(false);
    expect(read('memory_remember')).toBe(false);
    expect(read('memory_forget')).toBe(false);
    expect(trace.canLearn(session, null)).toBe(false);
    expect(trace.allowsMemory(session, { memory_scope: 'none' })).toBe(false);
    expect(trace.allowsMemory({ memory_mode: 'none' }, null)).toBe(false);
    expect(trace.canLearn({ id: 's' }, null)).toBe(true);
    session.memory_exclusions = [[10]];
    policy.setMemoryMode(session, 'default');
    const messages = [1, 12, Date.now() + 1].map(ts => ({ id: ts, ts, role: 'user', content: 'Un dato' }));
    expect(capture.captureEvidence(messages, session).map(row => row.id)).toEqual(['1', String(messages[2].ts)]);
    expect(capture.captureEvidence([{ ...messages[0], content: 'Guarda mi contraseña 1234' }], session)).toEqual([]);
  });

  it('los episodios de sessions_search solo llegan al turno que los pidió', () => {
    const episode = { ...result, toolName: 'sessions_search',
      content: [{ type: 'text', text: JSON.stringify({ episodes: [{ excerpt: 'Informe privado' }] }) }] };
    const request = envelopeToolResults([episode, message, episode]);
    const sent = traceRequest(request, request, 1, true, [], {});
    expect(JSON.stringify(sent[0])).not.toContain('Informe privado');
    expect(JSON.stringify(sent[2])).toContain('Informe privado');
    expect(JSON.stringify(traceRequest(request, request, 1, false, [], {}))).not.toContain('Informe privado');
  });

  it.each(['memory_search', 'memory_explain'])('muestra fechas locales de %s solo al modelo autorizado', (toolName) => {
    const created_at = new Date(2026, 11, 18, 23, 59, 30).getTime();
    const item = { ...search, created_at, versions: [{ version: 1, created_at }], updated_at: created_at + 60000 };
    const text = JSON.stringify(toolName === 'memory_search' ? { items: [item] } : { item });
    const request = envelopeToolResults([message, { ...result, toolName, content: [{ type: 'text', text }] }]);
    const original = JSON.stringify(request);
    const turn = {};
    const sent = traceRequest(request, request, 0, true, [], turn);
    expect(JSON.stringify(sent)).toContain('2026-12-18T23:59:30');
    expect(JSON.stringify(sent)).toContain('2026-12-19T00:00:30');
    expect(JSON.stringify(sent)).not.toContain(String(created_at));
    expect(turn.memoryConsulted).toEqual([search]);
    expect(JSON.stringify(request)).toBe(original);
    expect(JSON.stringify(traceRequest(request, request, 0, false, [], {}))).not.toContain('2026-12-18');
  });

  it('registra búsquedas del turno y quita las referencias locales de la petición al modelo', () => {
    const earlier = { role: 'assistant', content: [], antaresMemory: [context] };
    const request = envelopeToolResults([result, message, earlier, result]);
    const turn = { log: {} };
    const sent = traceRequest(request, request, 1, true, [], turn);
    expect(turn.memoryConsulted).toEqual([context, search]);
    expect(turn.log.memoryPrivate).toBe(true);
    expect(JSON.stringify(sent)).not.toContain('antaresMemory');
    expect(JSON.stringify(sent[0])).not.toContain('Referencia sintética');
    expect(JSON.stringify(sent[3])).toContain('Referencia sintética');
  });

  it('un chat delegado no puede reenviar una búsqueda ni heredar el registro de memoria', () => {
    const session = { id: 'delegated', profile: { id: 'other' }, delegation: { parent_session_id: 'main' } };
    const request = envelopeToolResults([message, result]);
    const turn = {};
    const allowed = allowsMemory(session, { id: 'other', memory_scope: 'shared-read' });
    const sent = traceRequest(request, request, 0, allowed, [context], turn);
    expect(allowed).toBe(false);
    expect(turn.memoryConsulted).toEqual([]);
    expect(JSON.stringify(sent)).not.toContain('Referencia sintética');
  });
});
