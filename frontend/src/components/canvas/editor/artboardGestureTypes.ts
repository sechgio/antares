import type { MutableRefObject, RefObject } from 'react';
import type { CanvasGuide, CanvasLayer, CanvasPageSize } from '../types';
import type { PointerGestureOwner } from '../ops/pointerGestureSession';
import type { SmartGuide, RectMm } from '../ops/selectionTransform';

export type PointerDownEvent = Pick<PointerEvent, 'stopPropagation' | 'preventDefault' | 'clientX' | 'clientY'>;
export type SelectionPointerEvent = PointerDownEvent & Pick<PointerEvent, 'shiftKey'>;

export interface GestureRefs {
  frameRef: RefObject<HTMLDivElement | null>;
  zoomRef: MutableRefObject<number>;
  layersRef: MutableRefObject<CanvasLayer[]>;
  pointerGestures: PointerGestureOwner;
}

export interface LayerGesture extends GestureRefs {
  applyGestureLayers: (layers: CanvasLayer[]) => void;
  endGesture: () => void;
  abortGesturePreview: (restore?: { layers: CanvasLayer[]; ids: string[] }) => void;
}

export interface SnappingGesture extends LayerGesture {
  pinchGestureRef: MutableRefObject<boolean>;
  gestureDirtyRef: MutableRefObject<boolean>;
  pageSizeRef: MutableRefObject<CanvasPageSize>;
  manualGuidesRef: MutableRefObject<CanvasGuide[]>;
  pageMarginRef: MutableRefObject<number>;
  snapToGridRef: MutableRefObject<boolean>;
  gridSizeMmRef: MutableRefObject<number>;
  setGuidesIfChanged: (next: SmartGuide[]) => void;
  setGestureBbox: (box: RectMm | null) => void;
}
