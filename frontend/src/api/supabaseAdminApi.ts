type Invoke = NonNullable<Window['electronAPI']>['invoke'];

export function createSupabaseAdminFetch(supabaseUrl: string, invoke: Invoke): typeof fetch {
  const functionsUrl = new URL('functions/v1/', supabaseUrl.trim().replace(/\/?$/, '/')).href;
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const functionName = url.slice(functionsUrl.length);
    if (
      !url.startsWith(functionsUrl) ||
      (functionName !== 'admin-create-user' && functionName !== 'admin-delete-user')
    ) {
      return fetch(input, init);
    }

    const request = new Request(input, init);
    if (request.method !== 'POST') return fetch(input, init);
    const result = await invoke('supabase_admin_invoke', {
      function_name: functionName,
      authorization: request.headers.get('authorization'),
      api_key: request.headers.get('apikey'),
      client_info: request.headers.get('x-client-info') ?? '',
      body: await request.text(),
    });

    if (
      !result ||
      typeof result !== 'object' ||
      !('status' in result) ||
      typeof result.status !== 'number' ||
      !('body' in result) ||
      typeof result.body !== 'string'
    ) {
      throw new Error('Invalid Supabase admin response');
    }
    const headers = new Headers();
    if ('content_type' in result && typeof result.content_type === 'string') {
      headers.set('content-type', result.content_type);
    }
    if ('relay_error' in result && typeof result.relay_error === 'string') {
      headers.set('x-relay-error', result.relay_error);
    }
    const body = [204, 205, 304].includes(result.status) ? null : result.body;
    return new Response(body, { status: result.status, headers });
  };
}
