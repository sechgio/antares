import {
  Children,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type Key,
  type ReactElement,
  type ReactNode,
} from 'react';
import { SpringRunner, type Transition } from './motion-spring';

export type { Transition } from './motion-spring';

// Motor de animación propio: tweens por transiciones CSS, resortes por rAF y presencia
// para montar/desmontar. Cubre el subconjunto que usa la app (enter/exit, variants,
// height auto, x/y/scale, springs críticos) sin el motor de layout y arrastre.

export type AnimationTarget = Record<string, number | string | Transition | undefined> & {
  transition?: Transition;
};
export type TargetOrName = AnimationTarget | string;
export type Variants = Record<string, AnimationTarget>;

const MOTION_PROP_KEYS = new Set(['initial', 'animate', 'exit', 'transition', 'variants']);
const TRANSFORM_PROPS = new Set(['x', 'y', 'scale', 'rotate']);
const UNITLESS_PROPS = new Set(['opacity', 'scale']);

function isTransformProp(prop: string, isSvg: boolean) {
  if (isSvg) return prop === 'scale';
  return TRANSFORM_PROPS.has(prop);
}

function unitFor(prop: string, parsed: string) {
  if (parsed) return parsed;
  if (UNITLESS_PROPS.has(prop)) return '';
  if (prop === 'rotate') return 'deg';
  return 'px';
}

function parseNumeric(value: number | string): { num: number; unit: string } | null {
  if (typeof value === 'number') return { num: value, unit: '' };
  const match = /^(-?[\d.]+)(px|%|em|rem)?$/.exec(value.trim());
  if (!match) return null;
  return { num: parseFloat(match[1]), unit: match[2] ?? '' };
}

const NAMED_EASINGS: Record<string, readonly number[]> = {
  linear: [0, 0, 1, 1],
  easeIn: [0.42, 0, 1, 1],
  easeOut: [0, 0, 0.58, 1],
  easeInOut: [0.42, 0, 0.58, 1],
};

function resolveEase(ease: readonly number[] | string | undefined): readonly number[] {
  if (!ease) return NAMED_EASINGS.easeInOut;
  if (typeof ease !== 'string') return ease;
  return NAMED_EASINGS[ease] ?? NAMED_EASINGS.easeInOut;
}

function isSpring(transition: Transition | undefined) {
  return transition?.type === 'spring';
}

function nextFrame(callback: () => void): () => void {
  if (typeof requestAnimationFrame === 'function') {
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(callback);
    });
    return () => {
      cancelAnimationFrame(outer);
      if (inner) cancelAnimationFrame(inner);
    };
  }
  const timer = setTimeout(callback, 32);
  return () => clearTimeout(timer);
}

// --- Transformación compuesta ------------------------------------------------

interface TransformState {
  x?: number | string;
  y?: number | string;
  scale?: number | string;
  rotate?: number | string;
}

// Mismo orden que framer: traslación, luego escala, luego rotación.
function composeTransform(state: TransformState): string {
  const parts: string[] = [];
  if (state.x !== undefined) parts.push(`translateX(${typeof state.x === 'number' ? `${state.x}px` : state.x})`);
  if (state.y !== undefined) parts.push(`translateY(${typeof state.y === 'number' ? `${state.y}px` : state.y})`);
  if (state.scale !== undefined) parts.push(`scale(${state.scale})`);
  if (state.rotate !== undefined)
    parts.push(`rotate(${typeof state.rotate === 'number' ? `${state.rotate}deg` : state.rotate})`);
  return parts.join(' ');
}

// --- Resolución de targets ----------------------------------------------------

function resolveTarget(
  target: TargetOrName | false | undefined,
  variants: Variants | undefined,
): { values: Record<string, number | string>; transition?: Transition } | null {
  if (!target) return null;
  const obj = typeof target === 'string' ? variants?.[target] : target;
  if (!obj) return null;
  const values: Record<string, number | string> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (key === 'transition') continue;
    if (typeof value === 'number' || typeof value === 'string') values[key] = value;
  }
  return { values, transition: obj.transition };
}

function mergeTransition(base: Transition | undefined, override: Transition | undefined): Transition {
  return { ...base, ...override };
}

// --- Presencia ----------------------------------------------------------------

interface PresenceContextValue {
  exiting: boolean;
  initial: boolean;
  onExitComplete: () => void;
}

const PresenceContext = createContext<PresenceContextValue | null>(null);

export function useReducedMotion() {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = (event: MediaQueryList | MediaQueryListEvent) => setReduced(event.matches);
    update(query);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return reduced;
}

// --- Componente motion ----------------------------------------------------------

function createMotionComponent(tag: string, isSvg: boolean) {
  return function MotionElement(props: MotionProps) {
    const { initial, animate, exit, transition, variants, children } = props;
    const elementRef = useRef<HTMLElement | null>(null);
    const transformsRef = useRef<TransformState>({});
    const springRunnerRef = useRef<SpringRunner | null>(null);
    const mountedRef = useRef(false);
    const lastAppliedRef = useRef('');
    const heightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const springSettleResolveRef = useRef<(() => void) | null>(null);
    const presence = useContext(PresenceContext);

    const writeProp = (prop: string, value: number | string) => {
      const el = elementRef.current;
      if (!el) return;
      if (isTransformProp(prop, isSvg)) {
        transformsRef.current[prop as 'x' | 'y' | 'scale' | 'rotate'] = value;
        el.style.transform = composeTransform(transformsRef.current);
        return;
      }
      if (typeof value === 'number') {
        el.style.setProperty(prop, `${value}${unitFor(prop, '')}`);
      } else {
        el.style.setProperty(prop, value);
      }
    };

    const readCurrent = (prop: string): { num: number; unit: string } | null => {
      const el = elementRef.current;
      if (!el) return null;
      if (isTransformProp(prop, isSvg)) {
        const raw = transformsRef.current[prop as 'x' | 'y' | 'scale' | 'rotate'];
        if (raw === undefined) return null;
        const parsed = parseNumeric(raw);
        return parsed ? { num: parsed.num, unit: unitFor(prop, parsed.unit) } : null;
      }
      const inline = el.style.getPropertyValue(prop);
      if (!inline) return null;
      const parsed = parseNumeric(inline);
      return parsed ? { num: parsed.num, unit: unitFor(prop, parsed.unit) } : null;
    };

    const springWrite = (prop: string, num: number, unit: string) => {
      writeProp(prop, unit ? `${num}${unit}` : num);
    };

    const getSpringRunner = () => {
      if (!springRunnerRef.current) {
        springRunnerRef.current = new SpringRunner(springWrite, () => {
          const resolve = springSettleResolveRef.current;
          if (resolve) {
            springSettleResolveRef.current = null;
            resolve();
          }
        });
      }
      return springRunnerRef.current;
    };

    const applyInstant = (values: Record<string, number | string>) => {
      const el = elementRef.current;
      if (!el) return;
      el.style.transition = 'none';
      for (const [prop, value] of Object.entries(values)) writeProp(prop, value);
      void el.offsetWidth;
    };

    // Aplica el target con animación y devuelve los segundos hasta completarse.
    const applyAnimated = (values: Record<string, number | string>, merged: Transition): number => {
      const el = elementRef.current;
      if (!el) return 0;
      const memoKey = JSON.stringify([values, merged]);
      if (memoKey === lastAppliedRef.current) return (merged.duration ?? 0.3) + (merged.delay ?? 0);
      lastAppliedRef.current = memoKey;

      if (heightTimerRef.current) {
        clearTimeout(heightTimerRef.current);
        heightTimerRef.current = null;
      }

      if (isSpring(merged)) {
        el.style.transition = 'none';
        const runner = getSpringRunner();
        const duration = merged.duration ?? 0.5;
        for (const [prop, value] of Object.entries(values)) {
          const parsed = parseNumeric(value);
          if (!parsed) {
            writeProp(prop, value);
            continue;
          }
          const target = { num: parsed.num, unit: unitFor(prop, parsed.unit) };
          if (!runner.has(prop)) {
            const current = readCurrent(prop);
            if (current && Math.abs(current.num - target.num) > 0.001) {
              runner.seed(prop, current);
            }
          }
          runner.retarget(prop, target, merged);
        }
        return duration * 2;
      }

      springRunnerRef.current?.stop();
      const total = (merged.duration ?? 0.3) + (merged.delay ?? 0);
      const duration = `${merged.duration ?? 0.3}s`;
      const delay = `${merged.delay ?? 0}s`;
      const easing = `cubic-bezier(${resolveEase(merged.ease).join(',')})`;

      const cssProps = new Set<string>();
      for (const prop of Object.keys(values)) {
        cssProps.add(isTransformProp(prop, isSvg) ? 'transform' : prop);
      }
      el.style.transition = [...cssProps].map((p) => `${p} ${duration} ${easing} ${delay}`).join(', ');

      if (values.height === 'auto') {
        // height no transiciona a 'auto': se mide el contenido, se anima en px y al
        // terminar vuelve a 'auto' para que el contenido fluya si cambia de tamaño.
        const current = el.getBoundingClientRect().height;
        el.style.transition = 'none';
        el.style.height = `${current}px`;
        void el.offsetWidth;
        el.style.transition = [...cssProps].map((p) => `${p} ${duration} ${easing} ${delay}`).join(', ');
        el.style.height = `${el.scrollHeight}px`;
        for (const [prop, value] of Object.entries(values)) {
          if (prop !== 'height') writeProp(prop, value);
        }
        heightTimerRef.current = setTimeout(() => {
          heightTimerRef.current = null;
          const node = elementRef.current;
          if (node && node.style.height !== '0px') node.style.height = 'auto';
        }, total * 1000);
      } else {
        for (const [prop, value] of Object.entries(values)) writeProp(prop, value);
      }
      return total;
    };

    const resolvedAnimate = resolveTarget(animate, variants);

    useLayoutEffect(() => {
      const el = elementRef.current;
      if (!el) return;
      if (presence?.exiting) return;

      if (!mountedRef.current) {
        mountedRef.current = true;
        const initialResolved = resolveTarget(initial === false ? undefined : initial, variants);
        const skipEnter =
          initial === false || !initialResolved || (presence !== null && !presence.initial) || !resolvedAnimate;
        if (skipEnter) {
          if (resolvedAnimate) applyInstant(resolvedAnimate.values);
          return;
        }
        applyInstant(initialResolved.values);
        const cancel = nextFrame(() => {
          if (!presence?.exiting && resolvedAnimate) {
            applyAnimated(resolvedAnimate.values, mergeTransition(transition, resolvedAnimate.transition));
          }
        });
        return cancel;
      }

      if (resolvedAnimate) {
        applyAnimated(resolvedAnimate.values, mergeTransition(transition, resolvedAnimate.transition));
      }
    });

    const exitResolved = resolveTarget(exit, variants);
    const exiting = presence?.exiting ?? false;
    useEffect(() => {
      if (!exiting || !presence) return;
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
      if (!exitResolved) {
        presence.onExitComplete();
        return;
      }
      const merged = mergeTransition(transition, exitResolved.transition);
      lastAppliedRef.current = '';
      const total = applyAnimated(exitResolved.values, merged);
      if (isSpring(merged)) {
        springSettleResolveRef.current = () => presence.onExitComplete();
        exitTimerRef.current = setTimeout(
          () => {
            springSettleResolveRef.current = null;
            presence.onExitComplete();
          },
          Math.max(total, 1) * 1000,
        );
      } else {
        exitTimerRef.current = setTimeout(() => presence.onExitComplete(), Math.max(total, 0) * 1000 + 30);
      }
      return () => {
        if (exitTimerRef.current) {
          clearTimeout(exitTimerRef.current);
          exitTimerRef.current = null;
        }
        springSettleResolveRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [exiting]);

    useEffect(
      () => () => {
        if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
        if (heightTimerRef.current) clearTimeout(heightTimerRef.current);
        springRunnerRef.current?.stop();
      },
      [],
    );

    const domProps: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (!MOTION_PROP_KEYS.has(key)) domProps[key] = value;
    }

    const Tag = tag as 'div';
    return (
      <Tag ref={elementRef as never} {...domProps}>
        {children}
      </Tag>
    );
  };
}

interface MotionProps {
  initial?: TargetOrName | false;
  animate?: TargetOrName;
  exit?: TargetOrName;
  transition?: Transition;
  variants?: Variants;
  style?: CSSProperties;
  children?: ReactNode;
  [key: string]: unknown;
}

// --- AnimatePresence -----------------------------------------------------------

interface TrackedItem {
  key: Key;
  element: ReactElement;
  exiting: boolean;
  enterInitial: boolean;
}

function childKey(child: ReactElement, index: number): Key {
  return child.key ?? `index-${index}`;
}

export function AnimatePresence({
  children,
  initial = true,
  mode = 'sync',
}: {
  children: ReactNode;
  initial?: boolean;
  mode?: 'sync' | 'wait';
}) {
  const [, forceRender] = useReducer((x: number) => x + 1, 0);
  const itemsRef = useRef<TrackedItem[]>([]);
  const mountedRef = useRef(false);
  const pendingRef = useRef<ReactElement[] | null>(null);

  const incoming = Children.toArray(children).filter(isValidElement) as ReactElement[];

  const diffInto = (list: TrackedItem[], next: ReactElement[], deferAdds: boolean) => {
    const nextKeys = new Set(next.map((child, i) => childKey(child, i)));
    for (const item of list) {
      item.exiting = !nextKeys.has(item.key);
    }
    next.forEach((child, i) => {
      const key = childKey(child, i);
      const existing = list.find((entry) => entry.key === key);
      if (existing) {
        existing.element = child;
      } else if (!deferAdds) {
        list.push({ key, element: child, exiting: false, enterInitial: mountedRef.current ? true : initial });
      }
    });
  };

  // En modo wait las altas nuevas esperan a que terminen las salidas, incluidas las
  // que este mismo render empieza; de ahí que la decisión use las claves entrantes.
  const incomingKeys = new Set(incoming.map((child, i) => childKey(child, i)));
  const removalHappening = itemsRef.current.some((item) => item.exiting || !incomingKeys.has(item.key));
  if (mode === 'wait' && removalHappening && mountedRef.current) {
    pendingRef.current = incoming;
    diffInto(itemsRef.current, incoming, true);
  } else {
    pendingRef.current = null;
    diffInto(itemsRef.current, incoming, false);
  }

  useEffect(() => {
    mountedRef.current = true;
  }, []);

  const handleExitComplete = (key: Key) => {
    itemsRef.current = itemsRef.current.filter((item) => !(item.key === key && item.exiting));
    if (mode === 'wait' && pendingRef.current && !itemsRef.current.some((item) => item.exiting)) {
      diffInto(itemsRef.current, pendingRef.current, false);
      pendingRef.current = null;
    }
    forceRender();
  };

  return (
    <>
      {itemsRef.current.map((item) => (
        <PresenceContext.Provider
          key={item.key}
          value={{
            exiting: item.exiting,
            initial: item.enterInitial,
            onExitComplete: () => handleExitComplete(item.key),
          }}
        >
          {item.element}
        </PresenceContext.Provider>
      ))}
    </>
  );
}

export const motion = {
  div: createMotionComponent('div', false),
  footer: createMotionComponent('footer', false),
  h2: createMotionComponent('h2', false),
  nav: createMotionComponent('nav', false),
  rect: createMotionComponent('rect', true),
};
