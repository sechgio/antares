import type { AgentTask } from '../../api/agentApi';

const WEEKDAYS = ['D', 'L', 'Ma', 'Mi', 'J', 'V', 'S'];

export function calendarText({ calendar, timezone, window_minutes }: AgentTask): string {
  if (!calendar) return '';
  const zone = `${timezone}${window_minutes ? ` (ventana de ${window_minutes} min)` : ''}`;
  if ('cron' in calendar) return `Cron ${calendar.cron}, ${zone}`;
  const days = calendar.days_of_week;
  let label = 'Cada día';
  if (days && days.length < 7) {
    label = days.join(',') === '1,2,3,4,5' ? 'L-V' : days.map((day) => WEEKDAYS[day]).join(', ');
  }
  return `${label} ${calendar.at_local_time}, ${zone}`;
}
