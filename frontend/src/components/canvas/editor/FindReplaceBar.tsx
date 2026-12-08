import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronUp, Lock, Search, X } from 'lucide-react';
import Button from '@/components/ui/Button';
import type { CanvasLayer } from '../types';
import { findTextMatches, replaceTextMatches, type TextMatch } from '../ops/findText';

interface FindReplaceBarProps {
  layers: CanvasLayer[];
  onReveal: (match: TextMatch) => void;
  onReplaceLayers: (layers: CanvasLayer[]) => void;
  onClose: () => void;
}

export default memo(function FindReplaceBar({ layers, onReveal, onReplaceLayers, onClose }: FindReplaceBarProps) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const revealedRef = useRef(false);

  const matches = useMemo(() => findTextMatches(layers, query, { matchCase }), [layers, query, matchCase]);
  const current = matches.length ? matches[Math.min(active, matches.length - 1)] : undefined;
  const replaceable = matches.filter((m) => !m.locked).length;

  useEffect(() => {
    setActive(0);
    revealedRef.current = false;
  }, [query, matchCase]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);

  const go = (index: number) => {
    if (!matches.length) return;
    const next = (index + matches.length) % matches.length;
    setActive(next);
    revealedRef.current = true;
    onReveal(matches[next]);
  };

  const replaceCurrent = () => {
    if (!current || current.locked) return;
    const { layers: next, replaced } = replaceTextMatches(layers, query, replacement, {
      matchCase,
      target: { layerId: current.layerId, occurrence: current.occurrence },
    });
    if (replaced) onReplaceLayers(next);
  };

  const replaceAll = () => {
    const { layers: next, replaced } = replaceTextMatches(layers, query, replacement, { matchCase });
    if (replaced) onReplaceLayers(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>, isReplace: boolean) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (isReplace && !e.shiftKey) {
      if (e.ctrlKey || e.metaKey) replaceAll();
      else replaceCurrent();
      return;
    }
    if (e.shiftKey) go(active - 1);
    else go(revealedRef.current ? active + 1 : active);
  };

  const counter = !query
    ? ''
    : matches.length
      ? `${Math.min(active, matches.length - 1) + 1} de ${matches.length}`
      : 'Sin resultados';

  return (
    <div className="canvas-find-bar" data-testid="canvas-find-bar" role="dialog" aria-label="Buscar y reemplazar">
      <div className="canvas-find-row">
        <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <input
          autoFocus
          className="canvas-find-input"
          placeholder="Buscar texto…"
          aria-label="Buscar texto"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => onKeyDown(e, false)}
        />
        <span className="canvas-find-count" aria-live="polite">
          {counter}
        </span>
        <Button
          variant="none"
          size="none"
          className="canvas-find-icon"
          aria-pressed={matchCase}
          data-active={matchCase || undefined}
          title="Distinguir mayúsculas"
          aria-label="Distinguir mayúsculas"
          onClick={() => setMatchCase((v) => !v)}
        >
          Aa
        </Button>
        <Button
          variant="none"
          size="none"
          className="canvas-find-icon"
          title="Anterior (Shift+Enter)"
          aria-label="Anterior"
          disabled={!matches.length}
          onClick={() => go(active - 1)}
        >
          <ChevronUp className="h-3.5 w-3.5" aria-hidden />
        </Button>
        <Button
          variant="none"
          size="none"
          className="canvas-find-icon"
          title="Siguiente (Enter)"
          aria-label="Siguiente"
          disabled={!matches.length}
          onClick={() => go(active + 1)}
        >
          <ChevronDown className="h-3.5 w-3.5" aria-hidden />
        </Button>
        <Button
          variant="none"
          size="none"
          className="canvas-find-icon"
          title="Cerrar (Esc)"
          aria-label="Cerrar"
          onClick={onClose}
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </div>
      <div className="canvas-find-row">
        <input
          className="canvas-find-input"
          placeholder="Reemplazar por…"
          aria-label="Reemplazar por"
          value={replacement}
          onChange={(e) => setReplacement(e.target.value)}
          onKeyDown={(e) => onKeyDown(e, true)}
        />
        <Button
          variant="none"
          size="none"
          className="canvas-find-action"
          disabled={!current || current.locked}
          onClick={replaceCurrent}
        >
          Reemplazar
        </Button>
        <Button variant="none" size="none" className="canvas-find-action" disabled={!replaceable} onClick={replaceAll}>
          Todo
        </Button>
      </div>
      {matches.length > 0 && (
        <div ref={listRef} className="canvas-find-list" role="listbox" aria-label="Resultados">
          {matches.map((m, i) => (
            <Button
              variant="none"
              size="none"
              key={`${m.layerId}:${m.occurrence}`}
              role="option"
              aria-selected={m === current}
              data-active={m === current || undefined}
              className="canvas-find-item"
              onClick={() => go(i)}
            >
              <span className="canvas-find-page">P{m.pageIndex + 1}</span>
              <span className="min-w-0 flex-1 truncate text-left">
                {m.before}
                <mark>{m.text}</mark>
                {m.after}
              </span>
              {m.locked && <Lock className="h-3 w-3 shrink-0" aria-label="Capa bloqueada" />}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
});
