import { describe, expect, it } from 'vitest';
import {
  buildLayerPaintStyle,
  cssDeclarationsToStyle,
  DEFAULT_LAYER_COLOR,
  DEFAULT_LAYER_FONT,
  keepSpreadOnlyShadows,
  scaleCssVarsForZoom,
} from '../ops/layerPaint';
import type { LayerCssVars } from '../types';

function vars(partial: Partial<LayerCssVars>): LayerCssVars {
  return { '--width': '10mm', '--height': '10mm', '--translate-x': '0mm', '--translate-y': '0mm', ...partial };
}

describe('scaleCssVarsForZoom', () => {
  it('returns the input unchanged when scale is 1', () => {
    const v = vars({ '--font-size': '11px', '--border-width': '1px' });
    expect(scaleCssVarsForZoom(v, 1)).toBe(v);
  });

  it('scales paint lengths while preserving colors, opacity and geometry', () => {
    const v = vars({
      '--font-size': '11px',
      '--border-width': '1px',
      '--filter-blur': '4px',
      '--border-radius': '10px',
      '--radius-tl': '2px',
      '--radius-tr': '3px',
      '--radius-br': '4px',
      '--radius-bl': '5px',
      '--border': '2px solid #000',
      '--box-shadow': '4px 4px 2px rgba(0,0,0,0.5)',
      '--background-color': '#ff0000',
      '--opacity': '50',
    });
    expect(scaleCssVarsForZoom(v, 2)).toEqual(vars({
      '--font-size': '22px',
      '--border-width': '2px',
      '--filter-blur': '8px',
      '--border-radius': '20px',
      '--radius-tl': '4px',
      '--radius-tr': '6px',
      '--radius-br': '8px',
      '--radius-bl': '10px',
      '--border': '4px solid #000',
      '--box-shadow': '8px 8px 4px rgba(0,0,0,0.5)',
      '--background-color': '#ff0000',
      '--opacity': '50',
    }));
  });
});

describe('cssDeclarationsToStyle', () => {
  it('converts valid declarations to camelCase and skips malformed entries', () => {
    expect(cssDeclarationsToStyle(['color:red', 'font-size:12px', 'nope', 'color:', ':red'])).toEqual({
      color: 'red',
      fontSize: '12px',
    });
  });
});

describe('buildLayerPaintStyle', () => {
  it('applies default --color, --font-family, --font-size when missing', () => {
    const style = buildLayerPaintStyle(vars({}));
    expect(style.color).toBe(DEFAULT_LAYER_COLOR);
    expect(style.fontFamily).toBe(DEFAULT_LAYER_FONT);
    expect(style.fontSize).toBe('11px');
  });

  it('keeps provided values instead of defaults', () => {
    const style = buildLayerPaintStyle(vars({ '--color': '#123456', '--font-family': 'serif', '--font-size': '20px' }));
    expect(style.color).toBe('#123456');
    expect(style.fontFamily).toBe('serif');
    expect(style.fontSize).toBe('20px');
  });

  it('merges the defaults option under the provided vars', () => {
    const style = buildLayerPaintStyle(vars({ '--color': '#abc' }), {
      defaults: { '--color': '#fallback', '--opacity': '80' } as LayerCssVars,
    });
    expect(style.color).toBe('#abc');
    expect(style.opacity).toBe('0.8');
  });

  it('scales the default font-size when scale > 1 (single-scale only)', () => {
    const style = buildLayerPaintStyle(vars({}), { scale: 2 });
    expect(style.fontSize).toBe('22px');
  });
});

describe('keepSpreadOnlyShadows', () => {
  it('keeps spread-only shadows and preserves the commas inside rgba()', () => {
    const combined = '0 10px 20px rgba(0,0,0,0.5), 0 0 0 2px #000000, 0 0 0 1px rgba(255,255,255,0.8)';
    expect(keepSpreadOnlyShadows(combined)).toBe('0 0 0 2px #000000, 0 0 0 1px rgba(255,255,255,0.8)');
  });

  it('returns empty when all shadows are blurred/offset', () => {
    expect(keepSpreadOnlyShadows('4px 4px 2px rgba(0,0,0,0.5)')).toBe('');
  });

  it('returns the shadow unchanged when it is already spread-only', () => {
    expect(keepSpreadOnlyShadows('0 0 0 3px rgba(255,0,0,1)')).toBe('0 0 0 3px rgba(255,0,0,1)');
  });

  it('returns empty for an empty string', () => {
    expect(keepSpreadOnlyShadows('')).toBe('');
  });
});
