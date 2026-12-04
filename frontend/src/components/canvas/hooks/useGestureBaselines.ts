import { useCallback, useEffect, useRef } from 'react';
import { cloneDocumentBaseline } from '../ops/document';
import { applyLivePanelLayerChange } from '../ops/gridLayout';
import { applyContainerLayoutPanelEffects } from '../ops/layerOps';
import { createGestureRaf } from '../ops/gestureRaf';
import { setActivePageLayers, syncImagesPerPage } from '../ops/pages';
import {
  bakeAllInstances,
  bakeInstanceOverrides,
  findComponentMaster,
  syncChangedMasters,
  syncComponentFromLayer,
} from '../ops/components';
import { syncLinkedStylesFromLayer } from '../ops/syncLinkedStyles';
import type { CanvasDocument, CanvasLayer } from '../types';
import type { CanvasHistoryHandle } from './useCanvasHistory';

interface UseGestureBaselinesOptions {
  history: CanvasHistoryHandle;
  pageIndex: number;
}

export function useGestureBaselines({ history, pageIndex }: UseGestureBaselinesOptions) {
  const gestureBaselineRef = useRef<CanvasDocument | null>(null);
  const panelBaselineRef = useRef<CanvasDocument | null>(null);
  const historyRef = useRef(history);
  const pageIndexRef = useRef(pageIndex);
  historyRef.current = history;
  pageIndexRef.current = pageIndex;

  const applyPanelLayerRef = useRef<(layer: CanvasLayer) => void>(() => {});
  applyPanelLayerRef.current = (layer: CanvasLayer) => {
    const hist = historyRef.current;
    const idx = pageIndexRef.current;
    if (!panelBaselineRef.current) {
      panelBaselineRef.current = cloneDocumentBaseline(hist.document, idx);
    }
    let nextLayer = layer;
    if (layer.meta?.instanceOf) {
      nextLayer = bakeInstanceOverrides(
        layer,
        findComponentMaster(hist.document.layers, layer.meta.instanceOf),
      );
    }
    const prev = hist.document.layers.find((l) => l.id === nextLayer.id);
    const layers = applyContainerLayoutPanelEffects(
      applyLivePanelLayerChange(hist.document.layers, prev, nextLayer),
      prev,
      nextLayer,
    );
    const styleSynced = syncLinkedStylesFromLayer({ ...hist.document, layers }, prev, nextLayer);
    const doc = syncComponentFromLayer(styleSynced, prev, nextLayer);
    hist.updateSilent(syncImagesPerPage(doc));
  };

  const panelRafRef = useRef(
    createGestureRaf((layer: CanvasLayer) => applyPanelLayerRef.current(layer)),
  );
  useEffect(() => () => panelRafRef.current.cancel(), []);

  const setPageLayersLive = useCallback(
    (layers: CanvasLayer[]) => {
      const current = history.documentRef.current;
      if (!gestureBaselineRef.current) {
        gestureBaselineRef.current = cloneDocumentBaseline(current, pageIndex);
      }
      const layered = setActivePageLayers(current, pageIndex, layers);

      if (layered === current) return;
      history.updateSilent(syncImagesPerPage(layered));
    },
    [history, pageIndex],
  );

  const commitPageLayersGesture = useCallback(() => {
    const baseline = gestureBaselineRef.current;
    if (!baseline) return;
    gestureBaselineRef.current = null;
    const current = history.documentRef.current;
    let doc = bakeAllInstances(current, baseline);
    doc = syncChangedMasters(doc, baseline);
    if (doc !== current) {
      history.updateSilent(syncImagesPerPage(doc));
    }
    history.commitFromBaseline(baseline);
  }, [history]);

  const onPanelChangeLive = useCallback((layer: CanvasLayer) => {

    if (!panelBaselineRef.current) {
      panelBaselineRef.current = cloneDocumentBaseline(
        historyRef.current.document,
        pageIndexRef.current,
      );
    }
    panelRafRef.current.schedule(layer);
  }, []);

  const onDocumentChangeLive = useCallback((document: CanvasDocument) => {
    const hist = historyRef.current;
    if (!panelBaselineRef.current) {
      panelBaselineRef.current = cloneDocumentBaseline(hist.document, pageIndexRef.current);
    }
    hist.updateSilent(document);
  }, []);

  const onPanelChangeLayersLive = useCallback((layers: CanvasLayer[]) => {
    const hist = historyRef.current;
    onDocumentChangeLive(syncImagesPerPage({ ...hist.document, layers }));
  }, [onDocumentChangeLive]);

  const onPanelCommitLive = useCallback(() => {
    panelRafRef.current.flush();
    const baseline = panelBaselineRef.current;
    if (!baseline) return;
    panelBaselineRef.current = null;
    history.commitFromBaseline(baseline);
  }, [history]);

  const cancelPageLayersGesture = useCallback(() => {
    const baseline = gestureBaselineRef.current;
    if (!baseline) return false;
    gestureBaselineRef.current = null;
    history.updateSilent(baseline);
    return true;
  }, [history]);

  return {
    panelBaselineRef,
    gestureBaselineRef,
    setPageLayersLive,
    commitPageLayersGesture,
    cancelPageLayersGesture,
    onPanelChangeLive,
    onDocumentChangeLive,
    onPanelChangeLayersLive,
    onPanelCommitLive,
  };
}
