import { useCallback } from 'react';
import { toIsoDateLocal } from '../../../utils/dates';

export function useOpenCreateForDate(
  onAddTask?: () => void,
  onAddTaskOnDate?: (date: string) => void,
) {
  return useCallback(
    (date: string | Date) => {
      if (onAddTaskOnDate) {
        onAddTaskOnDate(typeof date === 'string' ? date : toIsoDateLocal(date));
        return;
      }
      onAddTask?.();
    },
    [onAddTask, onAddTaskOnDate],
  );
}
