import { LazyMotion, domAnimation } from 'framer-motion';
import * as m from 'framer-motion/m';
import type { ComponentType } from 'react';

// Animación, variantes y salida sin el motor de layout y arrastre que `motion` incluye entero.
function animated<Props extends object>(Element: ComponentType<Props>) {
  return function AnimatedElement(props: Props) {
    return (
      <LazyMotion features={domAnimation}>
        <Element {...props} />
      </LazyMotion>
    );
  };
}

export const motion = {
  div: animated(m.div),
  footer: animated(m.footer),
  h2: animated(m.h2),
  nav: animated(m.nav),
  rect: animated(m.rect),
};
