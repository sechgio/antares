import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { afterFirstPaint } from '../../utils/afterFirstPaint';

type Props = {
  children: ReactNode | (() => ReactNode);
  fallback: ReactNode;
  immediate?: boolean;
};

export default function AfterFirstPaint({ children, fallback, immediate = false }: Props) {
  const [ready, setReady] = useState(() =>
    Boolean(performance.getEntriesByName?.('first-contentful-paint', 'paint').length),
  );
  useEffect(() => {
    if (!ready) return afterFirstPaint(() => setReady(true));
  }, [ready]);
  if (!ready && !immediate) return fallback;
  return <Suspense fallback={fallback}>{typeof children === 'function' ? children() : children}</Suspense>;
}
