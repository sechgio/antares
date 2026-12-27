import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import { WithHoverTooltip } from '@/components/ui/HoverTooltip';

export type MascotMovement = 'static' | 'walk';
type MascotState = 'idle' | 'walking' | 'reacting' | 'clicked';
type Position = { x: number; y: number };
type Direction = 1 | -1;
type Walk = { animation: Animation; fromX: number; toX: number; duration: number };

const SPRITE_W = 192;
const SPRITE_H = 208;
const SPRITE_COLUMNS = 8;
const DRAG_THRESHOLD_PX = 5;
const WALK_SPEED_PX_PER_MS = 12 / 130;
const MEAN_WALK_MS = 6500;
const MIN_WALK_MS = 1000;
const EDGE_TURN_PX = 100;

function maxX(scale: number) {
  return Math.max(window.innerWidth - SPRITE_W * scale, 0);
}

function clampPosition(x: number, y: number, scale: number) {
  return {
    x: Math.min(Math.max(x, 0), maxX(scale)),
    y: Math.min(Math.max(y, 0), Math.max(window.innerHeight - SPRITE_H * scale, 0)),
  };
}

function loadSavedPosition(scale: number) {
  const savedX = localStorage.getItem('petdex_pos_x');
  const savedY = localStorage.getItem('petdex_pos_y');
  if (savedX !== null && savedY !== null) {
    return clampPosition(Number(savedX), Number(savedY), scale);
  }
  return clampPosition(window.innerWidth - SPRITE_W * scale - 20, window.innerHeight - SPRITE_H * scale - 30, scale);
}

function savePosition(x: number, y: number) {
  localStorage.setItem('petdex_pos_x', String(Math.round(x)));
  localStorage.setItem('petdex_pos_y', String(Math.round(y)));
}

function toTransform(position: Position) {
  return `translate3d(${position.x}px, ${position.y}px, 0)`;
}

function walkX(walk: Walk) {
  const progress = Math.min(Number(walk.animation.currentTime ?? 0) / walk.duration, 1);
  return walk.fromX + (walk.toX - walk.fromX) * progress;
}

function randomWalkMs() {
  return Math.max(-Math.log(1 - Math.random()) * MEAN_WALK_MS, MIN_WALK_MS);
}

function randomIdleMs() {
  return (Math.floor(Math.random() * 20) + 15) * 130;
}

function isReacting(state: MascotState) {
  return state === 'reacting' || state === 'clicked';
}

function pauseWalkingState(state: MascotState, setState: (state: MascotState) => void) {
  if (state === 'walking') setState('idle');
}

function restartWalking(walking: boolean, restart: () => void) {
  if (walking) restart();
}

export default function PetMascot() {
  const [config, setConfig] = useState({
    enabled: false,
    spritesheetUrl: '',
    scale: 1.0,
    opacity: 100,
    movement: 'walk' as MascotMovement,
  });

  const [direction, setDirection] = useState<Direction>(-1);
  const [mascotState, setMascotState] = useState<MascotState>('idle');
  const [isDragging, setIsDragging] = useState(false);

  const stateRef = useRef<MascotState>('idle');
  const dirRef = useRef<Direction>(-1);
  const reactionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const behaviorTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const walkRef = useRef<Walk | null>(null);
  const isDraggingRef = useRef(false);
  const didDragRef = useRef(false);
  const pointerSessionRef = useRef(false);
  const pointerStartRef = useRef({ x: 0, y: 0 });
  const dragOffsetRef = useRef({ x: 0, y: 0 });
  const posRef = useRef<Position | null>(null);
  const configRef = useRef(config);
  const mascotRef = useRef<HTMLButtonElement | null>(null);

  const readPosition = useCallback((): Position => {
    if (!posRef.current) posRef.current = loadSavedPosition(1);
    return posRef.current;
  }, []);

  const writePosition = useCallback((next: Position) => {
    posRef.current = next;
    if (mascotRef.current) mascotRef.current.style.transform = toTransform(next);
  }, []);

  const setState = useCallback((next: MascotState) => {
    stateRef.current = next;
    setMascotState(next);
  }, []);

  const clearBehaviorTimer = useCallback(() => {
    if (behaviorTimeoutRef.current) clearTimeout(behaviorTimeoutRef.current);
    behaviorTimeoutRef.current = null;
  }, []);

  const stopWalkAnimation = useCallback(() => {
    const walk = walkRef.current;
    if (!walk) return;
    walkRef.current = null;
    walk.animation.onfinish = null;
    writePosition({ x: walkX(walk), y: readPosition().y });
    walk.animation.cancel();
  }, [readPosition, writePosition]);

  const startWalkAnimation = useCallback((requested: Direction) => {
    stopWalkAnimation();
    const element = mascotRef.current;
    if (!element || typeof element.animate !== 'function') return;

    const from = readPosition();
    const limit = maxX(configRef.current.scale);
    let dir = requested;
    if (dir === 1 && from.x >= limit - 1) dir = -1;
    else if (dir === -1 && from.x <= 1) dir = 1;

    const toX = dir === 1 ? limit : 0;
    const duration = Math.abs(toX - from.x) / WALK_SPEED_PX_PER_MS;
    if (duration < 1) return;

    dirRef.current = dir;
    setDirection(dir);
    const animation = element.animate(
      [{ transform: toTransform(from) }, { transform: toTransform({ x: toX, y: from.y }) }],
      { duration, easing: 'linear', fill: 'forwards' },
    );
    const walk = { animation, fromX: from.x, toX, duration };
    walkRef.current = walk;
    animation.onfinish = () => {
      if (walkRef.current === walk) startWalkAnimation(dir === 1 ? -1 : 1);
    };
  }, [readPosition, stopWalkAnimation]);

  const beginWalking = useMemo(() => {
    const pickDirection = (): Direction => {
      const x = readPosition().x;
      if (x < EDGE_TURN_PX) return 1;
      if (x > maxX(configRef.current.scale) - EDGE_TURN_PX) return -1;
      return Math.random() > 0.5 ? 1 : -1;
    };
    const idle = () => {
      stopWalkAnimation();
      setState('idle');
      behaviorTimeoutRef.current = setTimeout(() => walk(pickDirection()), randomIdleMs());
    };
    const walk = (dir: Direction) => {
      clearBehaviorTimer();
      setState('walking');
      startWalkAnimation(dir);
      behaviorTimeoutRef.current = setTimeout(idle, randomWalkMs());
    };
    return walk;
  }, [clearBehaviorTimer, readPosition, setState, startWalkAnimation, stopWalkAnimation]);

  const pauseBehavior = useCallback(() => {
    clearBehaviorTimer();
    stopWalkAnimation();
  }, [clearBehaviorTimer, stopWalkAnimation]);

  const resumeMovement = useCallback(() => {
    if (configRef.current.movement === 'walk') {
      beginWalking(dirRef.current);
      return;
    }
    pauseBehavior();
    setState('idle');
  }, [beginWalking, pauseBehavior, setState]);

  const loadConfig = useCallback(() => {
    const enabled = localStorage.getItem('petdex_enabled') === 'true';
    const spritesheetUrl = localStorage.getItem('petdex_pet_spritesheet') || 'https://assets.petdex.dev/pets/belayer-cat-7fa042c8b542/sprite.webp';
    const scale = Number(localStorage.getItem('petdex_scale')) || 1.0;
    const opacity = Number(localStorage.getItem('petdex_opacity')) || 100;
    const movement = (localStorage.getItem('petdex_movement') as MascotMovement) || 'walk';

    const next = { enabled, spritesheetUrl, scale, opacity, movement };
    configRef.current = next;
    setConfig(next);
    const currentPosition = readPosition();
    writePosition(clampPosition(currentPosition.x, currentPosition.y, scale));
  }, [readPosition, writePosition]);

  useEffect(() => {
    loadConfig();
    window.addEventListener('petdex-config-changed', loadConfig);
    return () => window.removeEventListener('petdex-config-changed', loadConfig);
  }, [loadConfig]);

  useLayoutEffect(() => {
    if (config.enabled) writePosition(readPosition());
  }, [config.enabled, config.scale, readPosition, writePosition]);

  useEffect(() => {
    if (!config.enabled) return;
    resumeMovement();
    return pauseBehavior;
  }, [config.enabled, config.movement, config.scale, pauseBehavior, resumeMovement]);

  useEffect(() => {
    const handleResize = () => {
      const walking = walkRef.current !== null;
      stopWalkAnimation();
      const current = readPosition();
      writePosition(clampPosition(current.x, current.y, configRef.current.scale));
      restartWalking(walking, () => startWalkAnimation(dirRef.current));
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [readPosition, startWalkAnimation, stopWalkAnimation, writePosition]);

  useEffect(() => () => {
    if (reactionTimeoutRef.current) clearTimeout(reactionTimeoutRef.current);
  }, []);

  const getRow = () => {
    if (mascotState === 'clicked') return 4;
    if (mascotState === 'reacting') return 3;
    if (mascotState === 'walking') return direction === 1 ? 1 : 2;
    return 0;
  };

  const react = (next: 'reacting' | 'clicked', durationMs: number) => {
    if (reactionTimeoutRef.current) clearTimeout(reactionTimeoutRef.current);
    pauseBehavior();
    setState(next);
    reactionTimeoutRef.current = setTimeout(() => {
      if (stateRef.current === next) resumeMovement();
    }, durationMs);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;

    pauseBehavior();
    pauseWalkingState(stateRef.current, setState);
    didDragRef.current = false;
    pointerSessionRef.current = true;
    pointerStartRef.current = { x: e.clientX, y: e.clientY };
    const start = readPosition();
    dragOffsetRef.current = { x: e.clientX - start.x, y: e.clientY - start.y };

    const handlePointerMove = (ev: PointerEvent) => {
      if (!pointerSessionRef.current) return;

      const dx = ev.clientX - pointerStartRef.current.x;
      const dy = ev.clientY - pointerStartRef.current.y;
      if (!isDraggingRef.current && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;

      if (!isDraggingRef.current) {
        isDraggingRef.current = true;
        setIsDragging(true);
        if (reactionTimeoutRef.current) clearTimeout(reactionTimeoutRef.current);
        setState('idle');
      }

      didDragRef.current = true;
      writePosition(clampPosition(
        ev.clientX - dragOffsetRef.current.x,
        ev.clientY - dragOffsetRef.current.y,
        configRef.current.scale,
      ));
    };

    const endPointerSession = () => {
      if (!pointerSessionRef.current) return;

      pointerSessionRef.current = false;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', endPointerSession);
      window.removeEventListener('pointercancel', endPointerSession);

      if (isDraggingRef.current) {
        isDraggingRef.current = false;
        setIsDragging(false);
        const final = readPosition();
        savePosition(final.x, final.y);
      }

      if (!isReacting(stateRef.current)) resumeMovement();
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', endPointerSession);
    window.addEventListener('pointercancel', endPointerSession);
  };

  const handleMouseEnter = () => {
    if (isDraggingRef.current || stateRef.current === 'clicked') return;
    react('reacting', 2000);
  };

  const handleClick = () => {
    if (didDragRef.current) {
      didDragRef.current = false;
      return;
    }
    react('clicked', 1500);
  };

  if (!config.enabled || !config.spritesheetUrl) return null;

  const activeRow = getRow();

  return (
    <WithHoverTooltip label="Arrastra para mover. Clic para saltar." placement="bottom">
      <button
        type="button"
        data-testid="pet-mascot-container"
        ref={mascotRef}
        className="z-float"
        onPointerDown={handlePointerDown}
        onMouseEnter={handleMouseEnter}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') didDragRef.current = false;
        }}
        onClick={handleClick}
        aria-label="Arrastra para mover. Clic para saltar."
        style={{
          position: 'fixed',
          left: 0,
          top: 0,
          width: `${SPRITE_W * config.scale}px`,
          height: `${SPRITE_H * config.scale}px`,
          cursor: isDragging ? 'grabbing' : 'grab',
          touchAction: 'none',
          overflow: 'hidden',
          opacity: config.opacity / 100,
          willChange: 'transform',
          userSelect: 'none',
        }}
      >
        <span
          style={{
            display: 'block',
            width: `${SPRITE_W}px`,
            height: `${SPRITE_H}px`,
            transform: `scale(${config.scale})`,
            transformOrigin: 'top left',
            pointerEvents: 'none',
          }}
        >
          <span
            key={activeRow}
            data-testid="pet-mascot-sprite"
            className="pet-mascot-frames"
            style={{
              display: 'block',
              width: `${SPRITE_W * SPRITE_COLUMNS}px`,
              height: `${SPRITE_H}px`,
              backgroundImage: `url(${config.spritesheetUrl})`,
              backgroundPosition: `0px -${activeRow * SPRITE_H}px`,
              backgroundRepeat: 'no-repeat',
              imageRendering: 'pixelated',
            }}
          />
        </span>
      </button>
    </WithHoverTooltip>
  );
}
