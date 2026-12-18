import { useCallback, useEffect, useState, useTransition } from 'react';
import { AppWindow, ArrowUpRight } from 'lucide-react';
import { agentApi, type AgentPageArtifact } from '../../api/agentApi';
import { usePageActions } from './PageFrame';
import Button from '../ui/Button';

type Preview = { kind: 'loading' | 'unavailable' } | { kind: 'ready'; html: string };

export default function PageArtifactCard({ artifact, sessionId }: { artifact: AgentPageArtifact; sessionId: string }) {
  const { id, title, files } = artifact;
  const sha256 = files[0]?.sha256;
  const { request, open } = usePageActions(sessionId, id, sha256);
  const [busy, startOpening] = useTransition();
  const [visible, setVisible] = useState(typeof IntersectionObserver !== 'function');
  const [preview, setPreview] = useState<Preview>({ kind: 'loading' });
  const observe = useCallback((node: HTMLElement | null) => {
    if (!node || visible) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisible(true);
    }, { rootMargin: '400px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);
  useEffect(() => {
    if (!visible || !sha256) return;
    let active = true;
    setPreview({ kind: 'loading' });
    function show(html?: string) {
      if (active) setPreview(html ? { kind: 'ready', html } : { kind: 'unavailable' });
    }
    void agentApi.agentArtifactAction({ ...request, action: 'preview' }).then(result => show(result.html), () => show());
    return () => { active = false; };
  }, [sessionId, id, sha256, request.color_scheme, visible]);

  function thumbnail() {
    if (!sha256 || preview.kind === 'unavailable') return <div className="agent-page-card__placeholder">Vista previa no disponible</div>;
    if (preview.kind === 'ready') return <iframe title={`Miniatura de ${title}`} srcDoc={preview.html} sandbox="" tabIndex={-1} inert />;
    return <div className="agent-page-card__placeholder absolute inset-0"><span>{title}</span>
      <div className="agent-page-card__skeleton"><i /><i /><i /><i /><i /><i /></div>
    </div>;
  }
  function caption() { return busy ? 'Abriendo…' : sha256 ? 'Página interactiva' : 'Archivo no disponible'; }
  return <section ref={observe} aria-label={`Página ${title}`} className="agent-page-card">
    <div className="agent-page-card__heading">
      <span className="agent-page-card__icon" aria-hidden="true"><AppWindow size={20} /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base font-medium leading-relaxed text-[var(--text-primary)]">{title}</span>
        <span className="block text-sm leading-relaxed text-[var(--text-secondary)]">{caption()}</span>
      </span>
      <span className="agent-page-card__open" aria-hidden="true">Abrir <ArrowUpRight size={16} /></span>
    </div>
    <div className="agent-page-card__preview" aria-hidden="true">{thumbnail()}</div>
    <Button variant="none" size="none" className="agent-page-card__button" disabled={busy || !sha256} aria-busy={busy}
      aria-label={`Abrir página ${title}`} onClick={() => startOpening(async () => { await open(); })} />
  </section>;
}
