// Solver analítico de resortes con masa 1: subamortiguado con stiffness/damping
// explícitos o crítico derivado de duration con bounce: 0.

export interface Transition {
  duration?: number;
  delay?: number;
  ease?: readonly number[] | string;
  type?: 'spring' | 'tween';
  bounce?: number;
  stiffness?: number;
  damping?: number;
  mass?: number;
}

// --- Resortes ----------------------------------------------------------------

// Solución analítica del resorte con masa 1: soporta el subamortiguado de
// stiffness/damping explícitos y el crítico derivado de duration con bounce: 0.
interface SpringChannel {
  pos: number;
  vel: number;
  unit: string;
  target: number;
  active: boolean;
  startAt: number;
}

interface SpringParams {
  omega0: number;
  zeta: number;
}

function springParams(transition: Transition): SpringParams {
  const stiffness = transition.stiffness ?? (transition.duration ? springOmega(transition.duration) ** 2 : 100);
  const mass = transition.mass ?? 1;
  const critical = 2 * Math.sqrt(stiffness * mass);
  const damping = transition.damping ?? (transition.stiffness !== undefined ? 10 : critical);
  const omega0 = Math.sqrt(stiffness / mass);
  return { omega0, zeta: damping / critical };
}

// Rigidez equivalente para asentarse (~2 %) en `duration` con amortiguamiento crítico.
function springOmega(duration: number) {
  return 5.83 / Math.max(duration, 0.01);
}

export class SpringRunner {
  private channels = new Map<string, SpringChannel>();
  private params: SpringParams = { omega0: 20, zeta: 1 };
  private rafId: number | null = null;
  private timerId: ReturnType<typeof setTimeout> | null = null;
  private lastTime = 0;

  constructor(
    private write: (prop: string, num: number, unit: string) => void,
    private onSettled: () => void,
  ) {}

  has(prop: string) {
    return this.channels.has(prop);
  }

  seed(prop: string, value: { num: number; unit: string }) {
    this.channels.set(prop, { pos: value.num, vel: 0, unit: value.unit, target: value.num, active: false, startAt: 0 });
    this.write(prop, value.num, value.unit);
  }

  retarget(prop: string, target: { num: number; unit: string }, transition: Transition) {
    this.params = springParams(transition);
    const delay = transition.delay ?? 0;
    let channel = this.channels.get(prop);
    if (!channel) {
      this.seed(prop, target);
      channel = this.channels.get(prop);
    }
    if (!channel) return;
    if (channel.target === target.num && channel.unit === target.unit) return;
    channel.target = target.num;
    channel.unit = target.unit;
    channel.active = true;
    channel.startAt = performance.now() + delay * 1000;
    this.start();
  }

  private stepChannel(channel: SpringChannel, dt: number) {
    const { omega0, zeta } = this.params;
    const displacement = channel.pos - channel.target;
    if (zeta < 1) {
      // Subamortiguado: x(t) = e^(−ζω₀t)·(A·cos ωd t + B·sen ωd t).
      const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
      const a = displacement;
      const b = (channel.vel + zeta * omega0 * a) / omegaD;
      const exp = Math.exp(-zeta * omega0 * dt);
      const cos = Math.cos(omegaD * dt);
      const sin = Math.sin(omegaD * dt);
      channel.pos = channel.target + exp * (a * cos + b * sin);
      channel.vel = -zeta * omega0 * exp * (a * cos + b * sin) + exp * (-a * omegaD * sin + b * omegaD * cos);
    } else {
      // Crítico o sobreamortiguado aproximado al crítico: x(t) = target + (A + B·t)·e^(−ω₀t).
      const a = displacement;
      const b = channel.vel + omega0 * a;
      const exp = Math.exp(-omega0 * dt);
      channel.pos = channel.target + (a + b * dt) * exp;
      channel.vel = (b - omega0 * (a + b * dt)) * exp;
    }
  }

  private start() {
    if (this.rafId !== null || this.timerId !== null) return;
    this.lastTime = performance.now();
    const step = (now: number) => {
      const dt = Math.min((now - this.lastTime) / 1000, 0.064);
      this.lastTime = now;
      let anyActive = false;
      let nextStart = Infinity;
      for (const [prop, channel] of this.channels) {
        if (!channel.active) continue;
        if (now < channel.startAt) {
          anyActive = true;
          nextStart = Math.min(nextStart, channel.startAt);
          continue;
        }
        this.stepChannel(channel, dt);
        const settled = Math.abs(channel.pos - channel.target) < 0.001 && Math.abs(channel.vel) < 0.001;
        if (settled) {
          channel.pos = channel.target;
          channel.vel = 0;
          channel.active = false;
        } else {
          anyActive = true;
        }
        this.write(prop, channel.pos, channel.unit);
      }
      if (!anyActive) {
        this.rafId = null;
        this.timerId = null;
        this.onSettled();
        return;
      }
      this.rafId = null;
      this.timerId = null;
      this.schedule(step);
    };
    this.schedule(step);
  }

  private schedule(step: (now: number) => void) {
    if (typeof requestAnimationFrame === 'function') {
      this.rafId = requestAnimationFrame(step);
    } else {
      this.timerId = setTimeout(() => step(performance.now() + 16), 16);
    }
  }

  stop() {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
    if (this.timerId !== null) clearTimeout(this.timerId);
    this.rafId = null;
    this.timerId = null;
  }
}
