import { expect, it } from 'vitest';
import { botActivityAge } from './AgentSidebarRows';

it('resume la actividad en minutos, horas, días, semanas y años', () => {
  const minute = 60_000;
  const day = 1440 * minute;
  expect(botActivityAge(0, 5 * minute)).toBe('5m');
  expect(botActivityAge(0, 3 * 60 * minute)).toBe('3h');
  expect(botActivityAge(0, 29 * day)).toBe('29d');
  expect(botActivityAge(0, 30 * day)).toBe('4sem');
  expect(botActivityAge(0, 400 * day)).toBe('1a');
});
