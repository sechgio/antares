import type { CSSProperties } from 'react';
import type { CanvasLayer } from '../types';
import type { resolveBooleanRender } from '../ops/booleanOps';
import { mmToScreenPx } from '../ops/drawHelpers';
import { fieldDesignLabel } from '../ops/inlineEdit';
import { isTextualLayerType, isVectorShapeLayerType } from '../layerKinds';
import { cssDeclarationsToStyle, DEFAULT_LAYER_FONT, DEFAULT_LINE_HEIGHT } from '../ops/layerPaint';
import { imageContentInlineStyle } from '../ops/layerStyle';
import { parseTableData } from '../ops/tableData';
import { getBlobUrl } from '../utils/imageBlobStore';

const imgStyleCache = new WeakMap<CanvasLayer['cssVars'], CSSProperties>();

function imgStyleFromCssVars(cssVars: CanvasLayer['cssVars']): CSSProperties {
  const cached = imgStyleCache.get(cssVars);
  if (cached) return cached;
  const style: CSSProperties = {
    ...cssDeclarationsToStyle(imageContentInlineStyle(cssVars).split(';')),
    imageRendering: 'auto',
  };
  imgStyleCache.set(cssVars, style);
  return style;
}

function textStyle(layer: CanvasLayer, lineHeight: string): CSSProperties {
  const textAlign = layer.cssVars['--text-align'];
  return {
    width: '100%',
    lineHeight,
    whiteSpace: 'pre-wrap',
    fontFamily: layer.cssVars['--font-family'] || DEFAULT_LAYER_FONT,
    fontSize: 'inherit',
    color: 'inherit',
    textAlign: (textAlign as CSSProperties['textAlign']) || 'left',
    fontStyle: (layer.cssVars['--font-style'] as CSSProperties['fontStyle']) || undefined,
    textDecoration: (layer.cssVars['--text-decoration'] as CSSProperties['textDecoration']) || undefined,
    letterSpacing: layer.cssVars['--letter-spacing'] || 'normal',
    textTransform: (layer.cssVars['--text-transform'] as CSSProperties['textTransform']) || undefined,
  };
}

function tableContent(layer: CanvasLayer, scale: number) {
  const tablePreview = parseTableData(layer.meta?.rowsData);
  return (
    <table
      data-testid="canvas-table-preview"
      style={{
        width: '100%',
        height: '100%',
        borderCollapse: 'collapse',
        tableLayout: 'fixed',
        fontSize: 'inherit',
        color: 'inherit',
        pointerEvents: 'none',
      }}
    >
      <tbody>
        {tablePreview.cells.map((row, ri) => (
          <tr key={ri}>
            {row.map((cell, ci) => (
              <td
                key={ci}
                style={{
                  border: `1px solid ${layer.cssVars['--border-color'] || '#cbd5e1'}`,
                  padding: `${Math.max(1, scale)}px ${Math.max(2, 2 * scale)}px`,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function placeholder(label: string, scale: number) {
  return (
    <span
      style={{
        width: '100%',
        textAlign: 'center',
        fontSize: 10 * scale,
        color: '#94a3b8',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      }}
    >
      {label}
    </span>
  );
}

export function renderLayerContent(
  layer: CanvasLayer,
  scale: number,
  lineSvg: string,
  booleanRender: ReturnType<typeof resolveBooleanRender> | null,
) {
  if (isVectorShapeLayerType(layer.type)) return null;
  const lineHeight = layer.cssVars['--line-height'] || DEFAULT_LINE_HEIGHT;
  let label: string;
  switch (layer.type) {
    case 'boolean':
      if (booleanRender)
        return (
          <div
            data-testid="canvas-boolean-stack"
            style={{
              position: 'relative',
              width: '100%',
              height: '100%',
              isolation: 'isolate',
              pointerEvents: 'none',
            }}
          >
            {booleanRender.order.map((item) => (
              <div
                key={item.layerId}
                data-boolean-operand={item.layerId}
                style={{
                  position: 'absolute',
                  left: mmToScreenPx(item.offsetXMm, scale),
                  top: mmToScreenPx(item.offsetYMm, scale),
                  width: mmToScreenPx(item.widthMm, scale),
                  height: mmToScreenPx(item.heightMm, scale),
                  backgroundColor: item.inverted
                    ? '#000000'
                    : item.backgroundColor || layer.cssVars['--background-color'] || '#ffffff',
                  clipPath: item.clipPath,
                  mixBlendMode: (item.blendMode as CSSProperties['mixBlendMode']) || undefined,
                  opacity: item.inverted ? 1 : undefined,
                }}
              />
            ))}
          </div>
        );
      label = '';
      break;
    case 'image': {
      const imageSrc = layer.value ? getBlobUrl(layer.value) : '';
      if (imageSrc)
        return (
          <img
            src={imageSrc}
            alt=""
            draggable={false}
            decoding="async"
            loading="lazy"
            style={imgStyleFromCssVars(layer.cssVars)}
          />
        );
      label = layer.value ? '' : 'Imagen';
      break;
    }
    case 'line':
      return (
        <div
          data-testid="canvas-line-svg"
          style={{ width: '100%', height: '100%', pointerEvents: 'none' }}
          dangerouslySetInnerHTML={{ __html: lineSvg }}
        />
      );
    case 'checkbox':
      return (
        <div
          data-testid="canvas-checkbox-mark"
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontWeight: 700,
            fontSize: 'inherit',
            color: 'inherit',
            boxSizing: 'border-box',
            pointerEvents: 'none',
          }}
        >
          {layer.meta?.checked ? '✓' : ''}
        </div>
      );
    case 'signature':
      return (
        <div
          data-testid="canvas-signature-preview"
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'flex-end',
            padding: `${Math.max(1, scale)}px`,
            boxSizing: 'border-box',
            color: 'inherit',
            pointerEvents: 'none',
          }}
        >
          <div
            style={{
              borderTop: '1px solid currentColor',
              paddingTop: `${Math.max(1, scale)}px`,
              fontSize: 'inherit',
              textAlign: 'center',
            }}
          >
            {layer.value || 'Firma'}
          </div>
        </div>
      );
    case 'table':
      return tableContent(layer, scale);
    case 'logo':
      return placeholder(layer.meta?.side === 'right' ? 'Logo R' : 'Logo L', scale);
    case 'imageSlot':
      return placeholder(`Foto ${(layer.meta?.index ?? 0) + 1}`, scale);
    case 'grid':
      return placeholder(`Grid ${layer.meta?.cols ?? 2}×${layer.meta?.rows ?? 2}`, scale);
    case 'group':
      label = 'Grupo';
      break;
    case 'component':
      label = layer.meta?.instanceOf ? 'Instancia' : 'Componente';
      break;
    case 'field':
      label = fieldDesignLabel(layer);
      break;
    default:
      label = layer.value || layer.name;
  }
  return isTextualLayerType(layer.type) ? (
    <span style={textStyle(layer, lineHeight)}>{label}</span>
  ) : (
    <span style={{ width: '100%', lineHeight, whiteSpace: 'pre-wrap' }}>{label}</span>
  );
}
