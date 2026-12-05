import { describe, expect, it } from 'vitest';
import loop from '../../electron/agent-loop.js';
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
