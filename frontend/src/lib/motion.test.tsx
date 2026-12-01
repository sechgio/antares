import { render, screen, waitFor } from '@testing-library/react';
import { AnimatePresence } from 'framer-motion';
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
