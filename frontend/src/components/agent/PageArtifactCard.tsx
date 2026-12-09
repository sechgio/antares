import { useEffect, useRef, useState } from 'react';
import { AppWindow, ArrowUpRight } from 'lucide-react';
import { agentApi, type AgentPageArtifact } from '../../api/agentApi';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';

type Preview = { kind: 'loading' } | { kind: 'ready'; html: string } | { kind: 'unavailable' };

function PageThumbnail({ preview, available, title }: { preview: Preview; available: boolean; title: string }) {
  if (!available || preview.kind === 'unavailable') {
    return <div className="agent-page-card__placeholder">Vista previa no disponible</div>;
  }
  if (preview.kind === 'ready') {
    return <iframe title={`Miniatura de ${title}`} srcDoc={preview.html} sandbox="" tabIndex={-1} inert />;
  }
  return <div className="agent-page-card__placeholder">
    <span>{title}</span>
    <div className="agent-page-card__skeleton"><i /><i /><i /><i /><i /><i /></div>
  </div>;
}

function pageCaption(busy: boolean, available: boolean) {
  if (busy) return 'Abriendo…';
  return available ? 'Página interactiva' : 'Archivo no disponible';
}

function pageAvailability(busy: boolean, sha256?: string) {
  return { disabled: busy || !sha256, caption: pageCaption(busy, !!sha256) };
}

export default function PageArtifactCard({ artifact, sessionId }: { artifact: AgentPageArtifact; sessionId: string }) {
  const card = useRef<HTMLElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview>({ kind: 'loading' });
  const [colorScheme, setColorScheme] = useState<'light' | 'dark'>(() => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  const { addToast } = useToast();
  const sha256 = artifact.files[0]?.sha256;
  useEffect(() => {
    if (!card.current || nearViewport) return;
    if (typeof IntersectionObserver !== 'function') {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNearViewport(true);
    }, { rootMargin: '400px 0px' });
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [nearViewport]);
  useEffect(() => {
    const observer = new MutationObserver(() => setColorScheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!nearViewport || !sha256) return;
    let active = true;
    setPreview({ kind: 'loading' });
    void agentApi.agentArtifactAction({ session_id: sessionId, artifact_id: artifact.id,
      file_index: 0, action: 'preview', sha256, color_scheme: colorScheme }).then((result) => {
      if (active) setPreview(result.html ? { kind: 'ready', html: result.html } : { kind: 'unavailable' });
    }, () => { if (active) setPreview({ kind: 'unavailable' }); });
    return () => { active = false; };
  }, [sessionId, artifact.id, sha256, colorScheme, nearViewport]);
  const open = async () => {
    setBusy(true);
    try {
      await agentApi.agentArtifactAction({ session_id: sessionId, artifact_id: artifact.id,
        file_index: 0, action: 'open', sha256, color_scheme: colorScheme });
    } catch (error) {
      addToast({ message: errorMessage(error, 'No se pudo abrir la página'), type: 'error' });
    } finally { setBusy(false); }
  };
  const availability = pageAvailability(busy, sha256);
  return (
    <section ref={card} aria-label={`Página ${artifact.title}`} className="agent-page-card">
      <div className="agent-page-card__heading">
        <span className="agent-page-card__icon" aria-hidden="true"><AppWindow size={20} /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-medium leading-relaxed text-[var(--text-primary)]">{artifact.title}</span>
          <span className="block text-sm leading-relaxed text-[var(--text-secondary)]">{availability.caption}</span>
        </span>
        <span className="agent-page-card__open" aria-hidden="true">Abrir <ArrowUpRight size={16} /></span>
      </div>
      <div className="agent-page-card__preview" aria-hidden="true">
        <PageThumbnail preview={preview} available={!!sha256} title={artifact.title} />
      </div>
      <Button variant="none" size="none" className="agent-page-card__button" disabled={availability.disabled} aria-busy={busy}
        aria-label={`Abrir página ${artifact.title}`} onClick={() => void open()} />
    </section>
  );
}
