import { useLayoutEffect, useRef, useState } from 'react';
import { frameDocument } from '../canvas/canvasFrame';

interface BoardThumbProps {
  html: string;
  w: number;
  h: number;
  title: string;
}

export default function BoardThumb({ html, w, h, title }: BoardThumbProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const fit = () => setScale(Math.min(box.clientWidth / w, box.clientHeight / h) || 0);
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [w, h]);
  return (
    <div ref={boxRef} className="ds-thumb" aria-hidden="true">
      <iframe
        title={title}
        tabIndex={-1}
        sandbox="allow-same-origin"
        srcDoc={frameDocument(html)}
        style={{ width: w, height: h, transform: `translate(-50%, -50%) scale(${scale})` }}
      />
    </div>
  );
}
