import { render, screen, waitFor } from '@testing-library/react';
import { AnimatePresence } from 'framer-motion';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { motion } from './motion';

function Panel({ open }: { open: boolean }) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          data-testid="panel"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.05 }}
        >
          Hola
        </motion.div>
      )}
    </AnimatePresence>
  );
}

it('anima la entrada y desmonta tras la animación de salida', async () => {
  const { rerender } = render(<Panel open />);
  await waitFor(() => expect(screen.getByTestId('panel').style.opacity).toBe('1'));
  rerender(<Panel open={false} />);
  expect(screen.getByTestId('panel')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByTestId('panel')).not.toBeInTheDocument());
  rerender(<Panel open />);
  await waitFor(() => expect(screen.getByTestId('panel').style.opacity).toBe('1'));
});

function WaitSwap({ view }: { view: string }) {
  return (
    <AnimatePresence mode="wait">
      <motion.div
        key={view}
        data-testid={`view-${view}`}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.05 }}
      >
        {view}
      </motion.div>
    </AnimatePresence>
  );
}

it('mode="wait" desmonta la vista saliente antes de montar la entrante', async () => {
  const { rerender } = render(<WaitSwap view="a" />);
  await waitFor(() => expect(screen.getByTestId('view-a').style.opacity).toBe('1'));
  rerender(<WaitSwap view="b" />);
  // Mientras sale "a", "b" todavía no existe.
  expect(screen.getByTestId('view-a')).toBeInTheDocument();
  expect(screen.queryByTestId('view-b')).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByTestId('view-b')).toBeInTheDocument());
  expect(screen.queryByTestId('view-a')).not.toBeInTheDocument();
});

function Collapse({ open }: { open: boolean }) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          data-testid="collapse"
          initial="collapsed"
          animate="open"
          exit="collapsed"
          variants={{
            open: { opacity: 1, transition: { duration: 0.05 } },
            collapsed: { opacity: 0, transition: { duration: 0.05 } },
          }}
        >
          contenido
        </motion.div>
      )}
    </AnimatePresence>
  );
}

it('resuelve variants por nombre y respeta initial={false} en el primer montaje', async () => {
  const { rerender } = render(<Collapse open />);
  // initial={false} en presence: el primer montaje aparece directo en "open".
  expect(screen.getByTestId('collapse').style.opacity).toBe('1');
  rerender(<Collapse open={false} />);
  await waitFor(() => expect(screen.queryByTestId('collapse')).not.toBeInTheDocument());
});

it('compone x/y/scale en un solo transform', async () => {
  render(
    <motion.div data-testid="card" initial={false} animate={{ x: '-50%', y: 10, scale: 0.96, opacity: 1 }}>
      card
    </motion.div>,
  );
  const transform = screen.getByTestId('card').style.transform;
  expect(transform).toContain('translateX(-50%)');
  expect(transform).toContain('translateY(10px)');
  expect(transform).toContain('scale(0.96)');
});

it('initial={false} monta directo en los valores de animate sin animación de entrada', () => {
  render(
    <motion.div data-testid="direct" initial={false} animate={{ opacity: 1, y: 0 }}>
      directo
    </motion.div>,
  );
  expect(screen.getByTestId('direct').style.opacity).toBe('1');
});

function ReopenPanel() {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button data-testid="toggle" onClick={() => setOpen((v) => !v)}>
        toggle
      </button>
      <Panel open={open} />
    </div>
  );
}

it('una reapertura rápida cancela la salida y conserva el elemento', async () => {
  render(<ReopenPanel />);
  await waitFor(() => expect(screen.getByTestId('panel').style.opacity).toBe('1'));
  screen.getByTestId('toggle').click();
  expect(screen.getByTestId('panel')).toBeInTheDocument();
  // Reabrir antes de que termine la salida.
  screen.getByTestId('toggle').click();
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(screen.getByTestId('panel')).toBeInTheDocument();
});
