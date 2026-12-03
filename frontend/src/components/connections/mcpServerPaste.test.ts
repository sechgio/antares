import { describe, expect, it } from 'vitest';
import { draftError, draftSecrets, emptyDraft, nameFromCommand, nameFromUrl, parseServerPaste } from './mcpServerPaste';

describe('parseServerPaste', () => {
  it('una URL es un servidor remoto con nombre sacado del host', () => {
    expect(parseServerPaste('https://mcp.notion.com/mcp')).toEqual([
      { name: 'Notion', transport: 'http', url: 'https://mcp.notion.com/mcp', command: '', args: [], secrets: [] },
    ]);
  });

  it('un comando es un proceso local y respeta las comillas', () => {
    const [server] = parseServerPaste('npx -y @modelcontextprotocol/server-filesystem "C:/Mis documentos"');
    expect(server).toMatchObject({
      name: 'Filesystem',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', 'C:/Mis documentos'],
    });
  });

  it('el bloque mcpServers da un borrador por servidor con sus secretos', () => {
    const servers = parseServerPaste(
      JSON.stringify({
        mcpServers: {
          github: { command: 'npx', args: ['-y', 'server-github'], env: { GITHUB_TOKEN: 'abc' } },
          linear: { type: 'http', url: 'https://mcp.linear.app/mcp', headers: { Authorization: 'Bearer x' } },
        },
      }),
    );
    expect(servers.map((s) => [s.name, s.transport])).toEqual([
      ['github', 'stdio'],
      ['linear', 'http'],
    ]);
    expect(draftSecrets(servers[0])).toEqual({ GITHUB_TOKEN: 'abc' });
    expect(draftSecrets(servers[1])).toEqual({ Authorization: 'Bearer x' });
  });

  it('acepta el formato antiguo de un solo servidor con nombre', () => {
    const [server] = parseServerPaste(
      JSON.stringify({ name: 'Otro', transport: 'stdio', command: 'python', args: ['archivo con espacios.py'] }),
    );
    expect(server).toMatchObject({ name: 'Otro', transport: 'stdio', args: ['archivo con espacios.py'] });
  });

  it('explica lo que no reconoce', () => {
    expect(() => parseServerPaste('{ roto')).toThrow('El JSON no es válido');
    expect(() => parseServerPaste('{"mcpServers": {"x": {"args": []}}}')).toThrow('«x» necesita url o command');
    expect(() => parseServerPaste('{"mcpServers": {"x": {"command": "a", "env": {"K": 1}}}}')).toThrow(
      'env: el valor de K debe ser un texto',
    );
    expect(parseServerPaste('   ')).toEqual([]);
  });
});

describe('nombres y validación', () => {
  it('deriva nombres legibles', () => {
    expect(nameFromUrl('https://api.githubcopilot.com/mcp/')).toBe('Githubcopilot');
    expect(nameFromCommand('uvx', ['mcp-server-fetch'])).toBe('Fetch');
    expect(nameFromCommand('python', ['C:\\tools\\my_server.py'])).toBe('My Server');
  });

  it('señala el primer problema del borrador', () => {
    expect(draftError(emptyDraft())).toBe('Ponle un nombre al servidor');
    expect(draftError({ ...emptyDraft(), name: 'A', url: 'ftp://x' })).toBe('La URL debe empezar por https://');
    expect(draftError({ ...emptyDraft(), name: 'A', transport: 'stdio' })).toBe(
      'Indica el comando que arranca el servidor',
    );
    expect(
      draftError({ ...emptyDraft(), name: 'A', url: 'https://x.dev/mcp', secrets: [{ key: '', value: 'v' }] }),
    ).toBe('Cada cabecera necesita un nombre');
    expect(
      draftError({ ...emptyDraft(), name: 'A', url: 'https://x.dev/mcp', secrets: [{ key: '', value: '' }] }),
    ).toBeNull();
  });
});
