function isElectronRenderer(): boolean {
  if (typeof window === 'undefined') return false;
  const w: unknown = window;
  if (typeof w !== 'object' || w === null || !('process' in w)) return false;
  const proc = w.process;
  if (!proc || typeof proc !== 'object' || !('type' in proc)) return false;
  return proc.type === 'renderer';
}

export default function ElectronOnlyNotice() {
  const isElectron = isElectronRenderer();
  const hasAPI = typeof window !== 'undefined' && !!window.electronAPI;

  return (
    <main className="flex h-dvh w-full items-center justify-center bg-[var(--bg-base)] px-6 text-[var(--text-primary)]">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold">Abre Antares desde la aplicacion de escritorio</h1>
        <p className="mt-3 text-base text-[var(--text-secondary)]">
          Esta interfaz necesita el puente de Electron para comunicarse con el backend.
        </p>
        <div className="mt-6 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)] p-4 text-left text-sm font-mono">
          <div className="mb-2 font-sans font-semibold text-[var(--text-primary)]">Diagnóstico:</div>
          <div>
            Es Electron:{' '}
            <span className={isElectron ? 'text-[var(--accent-green)]' : 'text-[var(--accent-red)]'}>
              {isElectron ? 'Sí' : 'No'}
            </span>
          </div>
          <div>
            electronAPI:{' '}
            <span className={hasAPI ? 'text-[var(--accent-green)]' : 'text-[var(--accent-red)]'}>
              {hasAPI ? 'Disponible' : 'No disponible'}
            </span>
          </div>
          <div className="mt-2 text-[var(--text-muted)]">
            {isElectron && !hasAPI && 'El preload script no se ejecutó correctamente.'}
            {!isElectron && 'Abriendo desde navegador, no desde Electron.'}
          </div>
        </div>
      </div>
    </main>
  );
}
