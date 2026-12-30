import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/api';
import { aiProvidersApi, type AiProviderSpec } from '@/api/aiProvidersApi';
import type { DesignCanvasListItem, DesignCanvasTrashItem } from '@/api/designApi';
import { useDialog } from '@/hooks/useDialog';
import { useLocalStorageState } from '@/hooks/useLocalStorageState';
import { errorMessage } from '@/utils/errors';
import DesignHome from './studio/DesignHome';
import DesignStudio from './studio/DesignStudio';
import { discardUnusedSession, startProject, TRASH_DAYS, type ProjectModel } from './studio/designProject';
import './studio/studio.css';

type Route = { view: 'home' } | { view: 'project'; id: string };

interface DesignAppProps {
  active?: boolean;
  onConfigureProvider?: () => void;
  onOpenModule?: (module: string, id?: string) => void;
}

const parseModel = (raw: string): ProjectModel | null => {
  try {
    const parsed = JSON.parse(raw) as ProjectModel;
    return typeof parsed?.provider === 'string' ? parsed : null;
  } catch {
    console.warn('No se pudo restaurar el modelo del proyecto.');
    return null;
  }
};

const parseRoute = (raw: string): Route => {
  try {
    const parsed = JSON.parse(raw) as Route;
    if (parsed?.view === 'project' && typeof parsed.id === 'string') return parsed;
    return { view: 'home' };
  } catch {
    return { view: 'home' };
  }
};

export default function DesignApp({ active = true, onConfigureProvider, onOpenModule }: DesignAppProps) {
  const { confirm } = useDialog();
  const [route, setRoute] = useLocalStorageState<Route>('design.route', { parse: parseRoute, fallback: { view: 'home' } });
  const [providers, setProviders] = useState<AiProviderSpec[]>([]);
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [model, setModel] = useLocalStorageState<ProjectModel | null>('design.projectModel', {
    parse: parseModel,
    serialize: (value) => JSON.stringify(value),
    fallback: null,
  });
  const [canvases, setCanvases] = useState<DesignCanvasListItem[]>([]);
  const [trash, setTrash] = useState<DesignCanvasTrashItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setCanvases((await api.designCanvasList()).canvases ?? []);
    setTrash((await api.designCanvasTrash()).canvases ?? []);
  }, []);

  useEffect(() => {
    if (active && route.view === 'home') void refresh().catch((err) => setError(errorMessage(err, 'No se pudieron cargar los proyectos')));
  }, [active, route.view, refresh]);

  useEffect(() => {
    if (!active) return;
    void aiProvidersApi.aiProvidersList().then((res) => {
      const ready = (res.providers ?? []).filter((p) => p.configured && (!p.needs_key || p.has_key));
      setProviders(ready);
      setProvidersLoaded(true);
      setModel((current) => (current && ready.some((p) => p.id === current.provider)
        ? current
        : ready[0] ? { provider: ready[0].id, model: ready[0].default_model } : null));
    }, (err) => setError(errorMessage(err, 'No se pudieron cargar los proveedores')));
  }, [active, setModel]);

  const starting = useRef(false);
  const start = async (prompt: string, brief: string) => {
    if (!model || starting.current) return;
    starting.current = true;
    setBusy(true);
    setError(null);
    try {
      const { canvas } = await startProject(prompt, model, brief);
      setRoute({ view: 'project', id: canvas.id });
    } catch (err) {
      setError(errorMessage(err, 'No se pudo crear el proyecto'));
    } finally {
      starting.current = false;
      setBusy(false);
    }
  };

  const blank = async () => {
    setError(null);
    try {
      const { canvas } = await api.designCanvasCreateEmpty();
      setRoute({ view: 'project', id: canvas.id });
    } catch (err) {
      setError(errorMessage(err, 'No se pudo crear el lienzo'));
    }
  };

  const remove = async (item: DesignCanvasListItem) => {
    const ok = await confirm({
      title: 'Eliminar proyecto',
      description: `El lienzo «${item.name}» irá a la papelera, donde puedes recuperarlo durante ${TRASH_DAYS} días. La conversación con el agente sigue en Agentes.`,
      confirmLabel: 'Eliminar',
      type: 'destructive',
    });
    if (!ok) return;
    try {
      await api.designCanvasDelete(item.id);
      await discardUnusedSession(item.agentSessionId).catch(() => {
        setError('El proyecto está en la papelera, pero no se pudo limpiar su conversación vacía.');
      });
      await refresh();
    } catch (err) {
      setError(errorMessage(err, 'No se pudo eliminar el proyecto'));
    }
  };

  const restoreDeleted = async (item: DesignCanvasTrashItem) => {
    try {
      await api.designCanvasTrashRestore(item.id);
      await refresh();
    } catch (err) {
      setError(errorMessage(err, 'No se pudo restaurar el proyecto'));
    }
  };

  const purgeDeleted = async (item: DesignCanvasTrashItem) => {
    const ok = await confirm({
      title: 'Eliminar definitivamente',
      description: `Se borrarán «${item.name}», sus versiones y sus imágenes. No se puede deshacer.`,
      confirmLabel: 'Eliminar definitivamente',
      type: 'destructive',
    });
    if (!ok) return;
    try {
      await api.designCanvasTrashPurge(item.id);
      await refresh();
    } catch (err) {
      setError(errorMessage(err, 'No se pudo eliminar el proyecto'));
    }
  };

  const home = () => setRoute({ view: 'home' });

  if (route.view === 'project') {
    return (
      <DesignStudio
        key={route.id}
        canvasId={route.id}
        model={model}
        modelReady={providersLoaded}
        onBack={home}
        onConfigureProvider={onConfigureProvider}
        onOpenModule={onOpenModule}
      />
    );
  }
  return (
    <DesignHome
      providers={providers}
      model={model}
      onModelChange={setModel}
      canvases={canvases}
      busy={busy}
      error={error}
      onStart={(prompt, brief) => void start(prompt, brief)}
      onOpen={(id) => setRoute({ view: 'project', id })}
      onDelete={(item) => void remove(item)}
      trash={trash}
      onRestoreDeleted={(item) => void restoreDeleted(item)}
      onPurgeDeleted={(item) => void purgeDeleted(item)}
      onBlank={() => void blank()}
    />
  );
}
