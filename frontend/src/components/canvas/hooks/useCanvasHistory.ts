import { useCallback, useMemo, useRef, useState } from 'react';
import type { CanvasDocument } from '../types';
import {
  applyDocumentDiff,
  computeDocumentDiff,
  isHistoryStepDiff,
  type HistoryStep,
  type HistoryStepDiff,
} from '../utils/canvasDiff';

export const MAX_HISTORY = 30;
export const MAX_HISTORY_BYTES = 64 * 1024 * 1024;

const stepBytesCache = new WeakMap<object, number>();

function estimateStructuredBytes(value: unknown, seen = new Set<object>()): number {
  if (value === null) return 8;

  switch (typeof value) {
    case 'string':
      return value.length * 2 + 4;
    case 'number':
      return 32;
    case 'boolean':
      return 10;
    case 'bigint':
      return 32;
    case 'undefined':
    case 'function':
    case 'symbol':
      return 0;
    case 'object':
      break;
  }

  if (seen.has(value)) return 0;
  seen.add(value);

  if (Array.isArray(value)) {
    return 4 + value.reduce((total, item) => total + estimateStructuredBytes(item, seen), 0);
  }

  return Object.entries(value).reduce(
    (total, [key, item]) => total + key.length * 2 + 8 + estimateStructuredBytes(item, seen),
    4,
  );
}

export function estimateStepBytes(step: HistoryStep): number {
  const cacheable = typeof step === 'object' && step !== null;
  const cached = cacheable ? stepBytesCache.get(step) : undefined;
  if (cached !== undefined) return cached;
  let bytes: number;
  try {
    const hasCustomSerializer = cacheable && typeof (step as { toJSON?: unknown }).toJSON === 'function';
    bytes = isHistoryStepDiff(step) && !hasCustomSerializer
      ? estimateStructuredBytes(step)
      : JSON.stringify(step).length * 2;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
  if (cacheable) stepBytesCache.set(step, bytes);
  return bytes;
}

export function estimateHistoryBytes(steps: HistoryStep[]): number {
  let total = 0;
  for (const step of steps) {
    const n = estimateStepBytes(step);
    if (!Number.isFinite(n)) return Number.POSITIVE_INFINITY;
    total += n;
  }
  return total;
}

export function trimHistoryByBudget(
  past: HistoryStep[],
  future: HistoryStep[],
  maxSteps: number = MAX_HISTORY,
  maxBytes: number = MAX_HISTORY_BYTES,
): { past: HistoryStep[]; future: HistoryStep[] } {
  let nextPast = past.slice(-maxSteps);
  let nextFuture = future.slice(-maxSteps);

  let bytes = estimateHistoryBytes(nextPast) + estimateHistoryBytes(nextFuture);
  while (bytes > maxBytes && (nextPast.length > 0 || nextFuture.length > 0)) {
    if (nextPast.length > 0) {
      bytes -= estimateStepBytes(nextPast[0]!);
      nextPast = nextPast.slice(1);
    } else {
      bytes -= estimateStepBytes(nextFuture[0]!);
      nextFuture = nextFuture.slice(1);
    }
  }

  return { past: nextPast, future: nextFuture };
}

export function useCanvasHistory(initial: CanvasDocument) {
  const [document, setDocumentState] = useState<CanvasDocument>(initial);
  const [past, setPast] = useState<HistoryStep[]>([]);
  const [future, setFuture] = useState<HistoryStep[]>([]);
  const [revision, setRevision] = useState(0);

  const documentRef = useRef(document);
  const pastRef = useRef(past);
  const futureRef = useRef(future);
  const revisionRef = useRef(revision);
  const hasUnsavedEditsRef = useRef(false);
  const persistedRevisionRef = useRef<number | null>(null);
  const [hasUnsavedEdits, setHasUnsavedEditsState] = useState(false);
  documentRef.current = document;
  pastRef.current = past;
  futureRef.current = future;
  revisionRef.current = revision;

  const markUnsaved = useCallback((dirty: boolean) => {
    if (hasUnsavedEditsRef.current !== dirty) {
      hasUnsavedEditsRef.current = dirty;
      setHasUnsavedEditsState(dirty);
    }
  }, []);

  const bumpRevision = useCallback(() => {
    const next = revisionRef.current + 1;
    revisionRef.current = next;
    setRevision(next);
  }, []);

  const pushDiffStep = useCallback((from: CanvasDocument, to: CanvasDocument): boolean => {
    const undoDiff = computeDocumentDiff(to, from);
    const redoDiff = computeDocumentDiff(from, to);
    if (Object.keys(undoDiff).length === 0 && Object.keys(redoDiff).length === 0) return false;
    const step: HistoryStepDiff = {
      type: 'diff',
      undoDiff,
      redoDiff,
    };
    const trimmed = trimHistoryByBudget(
      [...pastRef.current, step],
      [],
    );
    pastRef.current = trimmed.past;
    futureRef.current = trimmed.future;
    markUnsaved(true);
    setPast(trimmed.past);
    setFuture(trimmed.future);
    bumpRevision();
    return true;
  }, [bumpRevision, markUnsaved]);

  const setDocument = useCallback((next: CanvasDocument) => {
    const prev = documentRef.current;
    if (next === prev || !pushDiffStep(prev, next)) return;
    documentRef.current = next;
    setDocumentState(next);
  }, [pushDiffStep]);

  const replaceDocument = useCallback(function replaceDocument(next: CanvasDocument, unsaved = false) {
    const switching = next.id !== documentRef.current.id;
    pastRef.current = [];
    futureRef.current = [];
    documentRef.current = next;
    markUnsaved(unsaved);
    setPast([]);
    setFuture([]);
    setDocumentState(next);
    bumpRevision();
    persistedRevisionRef.current = switching && !unsaved ? revisionRef.current : null;
  }, [bumpRevision, markUnsaved]);

  const updateSilent = useCallback((next: CanvasDocument) => {
    if (next === documentRef.current) return;
    documentRef.current = next;
    setDocumentState(next);
    bumpRevision();
  }, [bumpRevision]);

  const commitFromBaseline = useCallback((baseline: CanvasDocument) => {
    pushDiffStep(baseline, documentRef.current);
  }, [pushDiffStep]);

  const undo = useCallback(() => {
    const p = pastRef.current;
    if (p.length === 0) return;
    const step = p[p.length - 1];
    const current = documentRef.current;
    const prev = isHistoryStepDiff(step) ? applyDocumentDiff(current, step.undoDiff) : step;

    const futureStep: HistoryStep = isHistoryStepDiff(step) ? step : current;

    const trimmed = trimHistoryByBudget(p.slice(0, -1), [...futureRef.current, futureStep]);
    pastRef.current = trimmed.past;
    futureRef.current = trimmed.future;
    documentRef.current = prev;

    markUnsaved(true);
    setPast(trimmed.past);
    setFuture(trimmed.future);
    setDocumentState(prev);
    bumpRevision();
  }, [bumpRevision, markUnsaved]);

  const redo = useCallback(() => {
    const f = futureRef.current;
    if (f.length === 0) return;
    const step = f[f.length - 1];
    const current = documentRef.current;
    const next = isHistoryStepDiff(step) ? applyDocumentDiff(current, step.redoDiff) : step;

    const pastStep: HistoryStep = isHistoryStepDiff(step) ? step : current;

    const trimmed = trimHistoryByBudget([...pastRef.current, pastStep], f.slice(0, -1));
    futureRef.current = trimmed.future;
    pastRef.current = trimmed.past;
    documentRef.current = next;

    markUnsaved(true);
    setFuture(trimmed.future);
    setPast(trimmed.past);
    setDocumentState(next);
    bumpRevision();
  }, [bumpRevision, markUnsaved]);

  const restoreHistory = useCallback(function restoreHistory(
    nextPast: HistoryStep[], nextFuture: HistoryStep[], persisted = persistedRevisionRef.current === revisionRef.current,
  ) {
    const trimmed = trimHistoryByBudget(nextPast || [], nextFuture || []);
    pastRef.current = trimmed.past;
    futureRef.current = trimmed.future;
    setPast(trimmed.past);
    setFuture(trimmed.future);
    bumpRevision();
    if (persisted) persistedRevisionRef.current = revisionRef.current;
  }, [bumpRevision]);

  const markSaved = useCallback(() => {
    markUnsaved(false);
  }, [markUnsaved]);

  const canUndo = past.length > 0;
  const canRedo = future.length > 0;

  const actions = useMemo(
    () => ({
      setDocument,
      replaceDocument,
      restoreHistory,
      updateSilent,
      commitFromBaseline,
      undo,
      redo,
      markSaved,
      isPersisted: () => persistedRevisionRef.current === revisionRef.current,
    }),
    [],
  );

  return useMemo(
    () => ({
      document,
      past,
      future,
      revision,
      canUndo,
      canRedo,
      hasUnsavedEdits,
      documentRef,
      revisionRef,
      hasUnsavedEditsRef,
      ...actions,
    }),
    [document, past, future, revision, hasUnsavedEdits],
  );
}

export type CanvasHistoryHandle = ReturnType<typeof useCanvasHistory>;
