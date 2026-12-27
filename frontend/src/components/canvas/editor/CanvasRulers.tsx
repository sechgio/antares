import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { CanvasGuide } from '../types';
import { MM_TO_PX } from '../ops/drawHelpers';
import { screenChromePx } from '../ops/textTypography';
import { clampGuidePos, createGuide, formatGapMm, isGuideRemovalPoint } from '../ops/guides';
import { createGestureRaf } from '../ops/gestureRaf';
import { createPointerGestureSession } from '../ops/pointerGestureSession';
import { snapGuidePosition, snapThresholdMm, type SnapRails } from '../ops/selectionTransform';

const RULER = 20;

interface CanvasRulersProps {
  zoom: number;
  pan: { x: number; y: number };
  camera?: {
    subscribe: (listener: (zoom: number, pan: { x: number; y: number }) => void) => () => void;
  };
  pageWidthMm: number;
  pageHeightMm: number;
  pageIndex: number;
  snapRails?: SnapRails;
  onCreateGuide: (guide: CanvasGuide) => void;
  onCommitGuideCreate?: (guide: CanvasGuide) => void;
  onCancelCreate?: (id: string) => void;
  onGuideMeasure?: (measurement: { axis: CanvasGuide['axis']; posMm: number } | null) => void;
}

export function MeasurementBadge({
  label,
  style,
  testId = 'canvas-measurement-badge',
  danger = false,
  accent = false,
  zoom = 1,
}: {
  label: string;
  style?: CSSProperties;
  testId?: string;
  danger?: boolean;
  accent?: boolean;
  zoom?: number;
}) {
  const bg = danger ? 'var(--cv-danger)' : accent ? 'var(--cv-accent)' : 'var(--cv-accent-2)';
  return (
    <div
      data-testid={testId}
      style={{
        background: bg,
        color: '#fff',
        fontSize: screenChromePx(11, zoom),
        padding: `${screenChromePx(2, zoom)}px ${screenChromePx(6, zoom)}px`,
        borderRadius: screenChromePx(4, zoom),
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
        pointerEvents: 'none',
        lineHeight: 1.4,
        ...style,
      }}
    >
      {label}
    </div>
  );
}

export function GuidePositionChip({
  x,
  y,
  label,
  danger = false,
}: {
  x: number;
  y: number;
  label: string;
  danger?: boolean;
}) {
  return (
    <MeasurementBadge
      testId="canvas-guide-chip"
      label={label}
      danger={danger}
      accent={!danger}
      style={{
        position: 'fixed',
        left: x + 12,
        top: y + 12,
        zIndex: 80,
      }}
    />
  );
}

function CanvasRulers({
  zoom,
  pan,
  camera,
  pageWidthMm,
  pageHeightMm,
  pageIndex,
  snapRails,
  onCreateGuide,
  onCommitGuideCreate,
  onCancelCreate,
  onGuideMeasure,
}: CanvasRulersProps) {
  const frameW = Math.round(pageWidthMm * MM_TO_PX * zoom);
  const frameH = Math.round(pageHeightMm * MM_TO_PX * zoom);
  const [createChip, setCreateChip] = useState<{ posMm: number; x: number; y: number } | null>(null);
  const [createPreview, setCreatePreview] = useState<CanvasGuide | null>(null);
  const topStripRef = useRef<HTMLDivElement>(null);
  const leftStripRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!camera) return;
    return camera.subscribe((_z, p) => {
      if (topStripRef.current) topStripRef.current.style.transform = `translateX(${Math.round(p.x)}px)`;
      if (leftStripRef.current) leftStripRef.current.style.transform = `translateY(${Math.round(p.y)}px)`;
    });
  }, [camera]);

  const ticksH = useMemo(() => {
    const stepMm = zoom >= 1.5 ? 5 : zoom >= 0.6 ? 10 : 20;
    let labelStepMm = stepMm * 2;
    while (labelStepMm * MM_TO_PX * zoom < 24 && labelStepMm < pageWidthMm) {
      labelStepMm *= 2;
    }
    const out: Array<{ mm: number; major: boolean; showLabel: boolean }> = [];
    for (let mm = 0; mm <= pageWidthMm + 0.01; mm += stepMm) {
      const major = mm % (stepMm * 2) === 0 || mm === 0 || Math.abs(mm - pageWidthMm) < 0.01;
      out.push({ mm, major, showLabel: major && (mm % labelStepMm === 0 || mm === 0 || Math.abs(mm - pageWidthMm) < 0.01) });
    }
    return out;
  }, [pageWidthMm, zoom]);

  const ticksV = useMemo(() => {
    const stepMm = zoom >= 1.5 ? 5 : zoom >= 0.6 ? 10 : 20;
    const out: Array<{ mm: number; major: boolean }> = [];
    for (let mm = 0; mm <= pageHeightMm + 0.01; mm += stepMm) {
      out.push({ mm, major: mm % (stepMm * 2) === 0 || mm === 0 || Math.abs(mm - pageHeightMm) < 0.01 });
    }
    return out;
  }, [pageHeightMm, zoom]);

  const originX = `calc(50% - ${RULER / 2 + frameW / 2}px)`;
  const originY = `calc(50% - ${RULER / 2 + frameH / 2}px)`;
  const panTransformX = `translateX(${Math.round(pan.x)}px)`;
  const panTransformY = `translateY(${Math.round(pan.y)}px)`;

  const pageLeftCss = `calc(50% + ${Math.round(pan.x)}px - ${frameW / 2}px)`;
  const pageTopCss = `calc(50% + ${Math.round(pan.y)}px - ${frameH / 2}px)`;

  const startCreate = (axis: CanvasGuide['axis'], e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const startClient = axis === 'x' ? e.clientX : e.clientY;
    const maxMm = axis === 'x' ? pageWidthMm : pageHeightMm;
    let created: CanvasGuide | null = null;
    let cancelled = false;

    const viewportEl = e.currentTarget.parentElement as HTMLElement | null;
    const viewport = viewportEl?.getBoundingClientRect();
    if (!viewport) return;

    const toMm = (client: number) => {
      if (axis === 'x') {
        const pageLeft = viewport.left + viewport.width / 2 + pan.x - frameW / 2;
        return (client - pageLeft) / (MM_TO_PX * zoom);
      }
      const pageTop = viewport.top + viewport.height / 2 + pan.y - frameH / 2;
      return (client - pageTop) / (MM_TO_PX * zoom);
    };

    const raf = createGestureRaf((ev: PointerEvent) => {
      if (cancelled) return;
      const rawPos = clampGuidePos(toMm(axis === 'x' ? ev.clientX : ev.clientY), maxMm);
      const pos = ev.ctrlKey || ev.metaKey || !snapRails
        ? rawPos
        : snapGuidePosition(axis, rawPos, snapRails, snapThresholdMm(zoom)).posMm;
      if (!created) {
        const delta = Math.abs((axis === 'x' ? ev.clientX : ev.clientY) - startClient);
        if (delta < 4) return;
        created = createGuide(axis, pos, pageIndex);
        onCreateGuide(created);
      } else {
        created = { ...created, posMm: pos };
        onCreateGuide(created);
      }
      setCreatePreview(created);
      setCreateChip({ posMm: created.posMm, x: ev.clientX, y: ev.clientY });
      onGuideMeasure?.(ev.altKey ? { axis, posMm: created.posMm } : null);
    });

    let session: ReturnType<typeof createPointerGestureSession>;
    session = createPointerGestureSession({
      onMove: (ev) => raf.schedule(ev),
      onEnd: (ev) => {
        raf.flush();
        setCreateChip(null);
        setCreatePreview(null);
        onGuideMeasure?.(null);
        if (!ev || cancelled || !created) return;
        const rect = viewportEl?.getBoundingClientRect();
        if (rect && isGuideRemovalPoint(axis, ev.clientX, ev.clientY, rect, RULER)) {
          onCancelCreate?.(created.id);
        } else {
          (onCommitGuideCreate ?? onCreateGuide)(created);
        }
      },
      onKeyDown: (ev) => {
        if (ev.key !== 'Escape') return;
        cancelled = true;
        if (created) onCancelCreate?.(created.id);
        created = null;
        session.abort();
      },
      onAbort: () => {
        raf.cancel();
        setCreateChip(null);
        setCreatePreview(null);
        onGuideMeasure?.(null);
      },
    });
  };

  return (
    <>
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: RULER,
          height: RULER,
          background: 'var(--cv-panel-elevated, #ffffff)',
          borderRight: '1px solid var(--cv-border, #e2e6eb)',
          borderBottom: '1px solid var(--cv-border, #e2e6eb)',
          zIndex: 60,
          pointerEvents: 'none',
        }}
      />

      <div
        data-testid="canvas-ruler-top"
        onPointerDown={(e) => startCreate('y', e)}
        style={{
          position: 'absolute',
          left: RULER,
          top: 0,
          right: 0,
          height: RULER,
          background: 'var(--cv-panel-elevated, #ffffff)',
          borderBottom: '1px solid var(--cv-border, #e2e6eb)',
          zIndex: 60,
          cursor: 'ns-resize',
          overflow: 'hidden',
        }}
      >
        <div ref={topStripRef} style={{ position: 'absolute', left: originX, top: 0, height: '100%', transform: panTransformX, pointerEvents: 'none' }}>
          {ticksH.map(({ mm: m, major, showLabel }) => (
            <div
              key={`h-${m}`}
              style={{
                position: 'absolute',
                left: m * MM_TO_PX * zoom,
                bottom: 0,
                width: 1,
                height: major ? 12 : 6,
                background: 'var(--cv-text-secondary, #5c6778)',
              }}
            >
              {showLabel && (
                <span
                  style={{
                    position: 'absolute',
                    top: 2,
                    left: 2,
                    fontSize: 9,
                    color: 'var(--cv-text-secondary, #5c6778)',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {m}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>

      <div
        data-testid="canvas-ruler-left"
        onPointerDown={(e) => startCreate('x', e)}
        style={{
          position: 'absolute',
          left: 0,
          top: RULER,
          bottom: 0,
          width: RULER,
          background: 'var(--cv-panel-elevated, #ffffff)',
          borderRight: '1px solid var(--cv-border, #e2e6eb)',
          zIndex: 60,
          cursor: 'ew-resize',
          overflow: 'hidden',
        }}
      >
        <div ref={leftStripRef} style={{ position: 'absolute', top: originY, left: 0, width: '100%', transform: panTransformY, pointerEvents: 'none' }}>
          {ticksV.map(({ mm: m, major }) => (
            <div
              key={`v-${m}`}
              style={{
                position: 'absolute',
                top: m * MM_TO_PX * zoom,
                right: 0,
                height: 1,
                width: major ? 12 : 6,
                background: 'var(--cv-text-secondary, #5c6778)',
              }}
            >
              {major && (
                <span
                  style={{
                    position: 'absolute',
                    left: 2,
                    top: 2,
                    fontSize: 9,
                    color: 'var(--cv-text-secondary, #5c6778)',
                    whiteSpace: 'nowrap',
                    writingMode: 'vertical-lr',
                    transform: 'rotate(180deg)',
                  }}
                >
                  {m}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>

      {createPreview &&
        (createPreview.axis === 'x' ? (
          <div
            data-testid="canvas-guide-create-preview"
            style={{
              position: 'absolute',
              left: `calc(${pageLeftCss} + ${createPreview.posMm * MM_TO_PX * zoom}px)`,
              top: pageTopCss,
              width: 1,
              height: frameH,
              background: 'var(--cv-accent)',
              pointerEvents: 'none',
              zIndex: 55,
            }}
          />
        ) : (
          <div
            data-testid="canvas-guide-create-preview"
            style={{
              position: 'absolute',
              top: `calc(${pageTopCss} + ${createPreview.posMm * MM_TO_PX * zoom}px)`,
              left: pageLeftCss,
              height: 1,
              width: frameW,
              background: 'var(--cv-accent)',
              pointerEvents: 'none',
              zIndex: 55,
            }}
          />
        ))}

      {createChip && <GuidePositionChip x={createChip.x} y={createChip.y} label={formatGapMm(createChip.posMm)} />}
    </>
  );
}

export default memo(CanvasRulers);

export const RULER_SIZE = RULER;
