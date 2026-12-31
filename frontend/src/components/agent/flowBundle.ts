import { z } from 'zod';
import { credential, local } from '../../../../shared/agent-portable-text.json';
import type { AgentProfile, AgentSkill, AgentTask } from '../../api/agentApi';

const privateData = new RegExp(
  [
    credential,
    local,
    String.raw`@|[a-z]:[\\/]|\\\\|(?:\+?\d[ ()-]*){8,}|(?:clave|secreto|contraseña|token)\s+\S+|[a-z0-9_-]{36,}`,
  ].join('|'),
  'i',
);
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((value) => !privateData.test(value.normalize('NFKC')));
const routine = z
  .strictObject({
    content: text(4000).nonempty(),
    condition: text(2000).nonempty().optional(),
    every_minutes: z.number().int().min(1).max(525600).optional(),
    cron: z
      .string()
      .max(100)
      .regex(/^[0-9*, /-]+$/)
      .optional(),
    event: z
      .string()
      .max(50)
      .regex(/^[a-z_]+$/)
      .optional(),
  })
  .refine((item) => [item.cron, item.every_minutes, item.event].filter(Boolean).length === 1);
const skill = z.strictObject({
  name: text(64).regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/),
  description: text(1024).nonempty(),
  body: text(16000)
    .nonempty()
    .refine((value) => !/<script|<tool_output|\x60{3}/i.test(value)),
});
const schema = z.strictObject({
  format: z.literal('antares-flow/v1'),
  agent: z.strictObject({
    name: text(60).nonempty(),
    description: text(200),
    instructions: text(16000),
    start_step: text(2000).optional(),
    close_step: text(2000).optional(),
  }),
  skills: z.array(text(120).nonempty()).max(100),
  definitions: z.array(skill).max(100).optional(),
  routines: z.array(routine).max(100),
});

export type Flow = z.infer<typeof schema>;
type Profile = Pick<
  AgentProfile,
  'name' | 'description' | 'instructions' | 'skill_ids' | 'flow_routines' | 'start_step' | 'close_step'
>;
type Schedule = Pick<AgentTask, 'content' | 'condition' | 'calendar' | 'interval_ms' | 'trigger'>;

function portableSchedule({ content, condition, interval_ms, calendar, trigger }: Schedule) {
  const base = { content, condition };
  if (trigger) return { ...base, event: trigger.type };
  if (!calendar) return { ...base, every_minutes: interval_ms / 60000 };
  if ('cron' in calendar) return { ...base, cron: calendar.cron };
  const [hour, minute] = calendar.at_local_time.split(':').map(Number);
  return { ...base, cron: [minute, hour, '*', '*', calendar.days_of_week?.join(',') || '*'].join(' ') };
}

export function parseFlow(raw: string) {
  if (new TextEncoder().encode(raw).length > 65536) throw new Error('El flujo supera los 64 KiB.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('El flujo debe ser un JSON válido.');
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    const field = result.error.issues[0]?.path.join('.') || 'formato';
    throw new Error('Revisa ' + field + '. Hay datos privados o un campo no admitido.');
  }
  const definitions = result.data.definitions ?? [];
  if (
    new Set(result.data.skills).size !== result.data.skills.length ||
    definitions.some((item) => !result.data.skills.includes(item.name)) ||
    new Set(definitions.map((item) => item.name)).size !== definitions.length
  )
    throw new Error('Revisa las skills del flujo.');
  return result.data;
}

export function makeFlow(profile: Profile, available: AgentSkill[], tasks: Schedule[]): Flow {
  const { name, description, instructions, start_step, close_step } = profile;
  const skills = (profile.skill_ids ?? []).map((id) => {
    const skill = available.find((item) => item.id === id && item.review_status !== 'pending');
    if (!skill) throw new Error('Falta una skill aprobada en la biblioteca.');
    return skill.name;
  });
  return parseFlow(
    JSON.stringify({
      format: 'antares-flow/v1',
      agent: { name, description, instructions, start_step, close_step },
      skills,
      routines: uniqueRoutines([...(profile.flow_routines ?? []), ...tasks.map(portableSchedule)]),
    }),
  );
}

function uniqueRoutines(routines: Flow['routines']) {
  const unique = new Map(routines.map((item) => [routineKey(item), item]));
  return [...unique.values()];
}

export function routineKey(item: Flow['routines'][number]) {
  return JSON.stringify([item.content, item.condition, item.event, item.every_minutes, item.cron]);
}

export function bindSkill(name: string, available: AgentSkill[]) {
  const matches = available.filter((item) => item.name === name && item.review_status !== 'pending');
  if (matches.length !== 1)
    throw new Error('Instala y aprueba una única skill llamada «' + name + '» antes de importar.');
  return matches[0].id;
}

export function bindSkills(flow: Flow, available: AgentSkill[]) {
  return flow.skills.map((name) => bindSkill(name, available));
}
