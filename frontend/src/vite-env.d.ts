/// <reference types="vite/client" />

declare module '*ipc-method-catalog.json?renderer' {
  type Timeouts = typeof import('../../shared/ipc-method-catalog.json').timeouts;
  const catalog: {
    timeouts: Timeouts;
    methods: Record<string, { handler: string; timeout?: keyof Timeouts; idempotent?: boolean }>;
  };
  export default catalog;
}

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string;
  readonly VITE_SUPABASE_ANON_KEY: string;
  readonly VITE_JAMENDO_CLIENT_ID: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  __RUM_FORCE_SAMPLE?: boolean;
}
