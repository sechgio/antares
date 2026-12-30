import { useSyncExternalStore } from 'react';

const KEY = 'antares-agent-question-timeout';
export const QUESTION_SECONDS = 30;

function subscribe(refresh: () => void) {
  window.addEventListener(KEY, refresh);
  window.addEventListener('storage', refresh);
  return () => {
    window.removeEventListener(KEY, refresh);
    window.removeEventListener('storage', refresh);
  };
}

export function useQuestionTimeout() {
  return useSyncExternalStore(subscribe, () => localStorage.getItem(KEY) === '1');
}

export function setQuestionTimeout(enabled: boolean) {
  localStorage.setItem(KEY, enabled ? '1' : '0');
  window.dispatchEvent(new Event(KEY));
}
