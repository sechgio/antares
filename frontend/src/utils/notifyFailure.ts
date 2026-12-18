type Listener = (message: string) => void;
const listeners = new Set<Listener>();

export function onFailure(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyFailure(message: string) {
  if (!listeners.size) console.error(message);
  for (const listener of listeners) listener(message);
}
