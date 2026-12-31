import { useState } from 'react';
import { InlineReview } from '../ui/Dialog';
import { ArrowDownToLine, Copy, FileInput, Plus } from 'lucide-react';
import { agentApi, type AgentProfile, type AgentSession } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import Textarea from '../ui/Textarea';
import { BOT_TEMPLATES } from './botTemplates';
import { bindSkill, bindSkills, makeFlow, parseFlow, routineKey, type Flow } from './flowBundle';

type Props = {
  profiles: AgentProfile[];
  sessions: AgentSession[];
  onCreated: (profile: AgentProfile) => void;
  newSession: (profile: AgentProfile) => Promise<string | null>;
};

async function exportProfile(profile: AgentProfile, sessions: AgentSession[]) {
  const [{ skills }, { tasks }] = await Promise.all([agentApi.agentSkillsList(), agentApi.agentTasksList()]);
  const sources = new Set(
    sessions
      .filter(
        (session) => session.profile?.id === profile.id && !session.incognito && !session.incognito_periods?.length,
      )
      .map((session) => session.id),
  );
  const routines = tasks.filter(
    (task) =>
      sources.has(task.session_id) &&
      task.status === 'pending' &&
      !task.procedure_trial &&
      !task.trial_id &&
      !task.field_report &&
      !task.target_session_id &&
      (task.calendar || task.interval_ms || task.trigger),
  );
  const flow = makeFlow(profile, skills, routines);
  const definitions = [];
  for (const id of profile.skill_ids ?? []) {
    const { review } = await agentApi.agentPortableSkill(id);
    if (review.portable_body && !review.pending)
      definitions.push({
        name: review.skill.name,
        description: review.skill.description,
        body: review.portable_body,
      });
  }
  const active = makeFlow({ ...profile, flow_routines: [] }, skills, routines).routines.map(routineKey);
  return { item: parseFlow(JSON.stringify({ ...flow, definitions })), active };
}

async function prepareImport(flow: Flow) {
  const library = flow.skills.length ? await agentApi.agentSkillsList() : null;
  if (library?.truncated)
    throw new Error('La lista de skills está incompleta. Revisa la biblioteca antes de importar.');
  const skills = [...(library?.skills ?? [])];
  const missing = [];
  for (const name of flow.skills) {
    const definition = flow.definitions?.find((item) => item.name === name);
    if (definition && !skills.some((skill) => skill.name === name)) {
      missing.push(definition);
      continue;
    }
    const id = bindSkill(name, skills);
    if (!definition) continue;
    const { review } = await agentApi.agentPortableSkill(id);
    if (review.pending || review.portable_body !== definition.body) {
      throw new Error('Ya existe otra versión de «' + definition.name + '». Revisa la skill en Complementos.');
    }
  }
  return { skills, missing };
}

async function install(flow: Flow) {
  const { skills, missing } = await prepareImport(flow);
  const created: string[] = [];
  try {
    for (const definition of missing) {
      const { skill } = await agentApi.agentSkillCreate(definition);
      skills.push(skill);
      created.push(skill.name);
    }
    return (
      await agentApi.agentProfileSave({
        ...flow.agent,
        flow_routines: flow.routines,
        starter: '',
        tools: [],
        skill_ids: bindSkills(flow, skills),
        memory_scope: 'none',
      })
    ).profile;
  } catch (err) {
    if (!created.length) throw err;
    const reason = errorMessage(err, 'No se pudo importar el flujo.');
    throw new Error(
      reason + ' Se crearon las siguientes skills: ' + created.join(', ') + '. Puedes reintentar la importación.',
    );
  }
}

function ImportWarning({ description, body }: { description: string; body: string }) {
  const text = description + '\n' + body;
  const app = /\b(Cursor|Claude Code|Codex|Windsurf|Copilot|VS Code|Gemini CLI|ChatGPT|Cline)\b/i.exec(text)?.[1];
  const permissions =
    /\b(permisos?|permissions?|sudo|administrador|administrator|allowed-tools|full access|grant access|acceso (total|completo)|autoriza\w*)\b/i.test(
      text,
    );
  if (!app && !permissions) return null;
  return (
    <p role="note" className="my-1 text-sm text-[var(--accent-yellow)]">
      {app && `Revisa las instrucciones para ${app} antes de importar. `}
      {permissions && 'Puede solicitar permisos. Importarla no concede accesos.'}
    </p>
  );
}

function Review({
  flow,
  created,
  busy,
  onImport,
  onActivate,
  activated,
}: {
  flow: Flow;
  created?: AgentProfile;
  busy: boolean;
  onImport: () => void;
  onActivate: (index: number) => void;
  activated: number[];
}) {
  return (
    <div className="space-y-3 break-words rounded-xl border border-[var(--border-subtle)] p-3">
      <h3 className="font-semibold">{flow.agent.name}</h3>
      <p className="whitespace-pre-wrap">
        {[flow.agent.description, flow.agent.instructions, flow.agent.start_step, flow.agent.close_step]
          .filter(Boolean)
          .join('\n')}
      </p>
      <p>Skills locales · {flow.skills.join(', ') || 'Ninguna'}</p>
      {flow.definitions?.map((skill) => (
        <div key={skill.name}>
          <strong>{skill.name}</strong>
          <ImportWarning {...skill} />
          <p>{skill.description}</p>
          <p className="whitespace-pre-wrap">{skill.body}</p>
        </div>
      ))}
      {created ? (
        <p role="status">Agente creado. Revisa sus permisos antes de activar rutinas.</p>
      ) : (
        <Button size="sm" disabled={busy} onClick={onImport}>
          <Plus size={14} />{' '}
          {flow.definitions?.length ? 'Aprobar skills e importar sin permisos' : 'Importar sin permisos'}
        </Button>
      )}
      {flow.routines.map((task, index) => (
        <div key={index} className="space-y-1 border-t border-[var(--border-subtle)] pt-2">
          <p className="font-medium">{task.event || task.cron || 'Cada ' + task.every_minutes + ' min'} · Lima</p>
          <p>{task.content}</p>
          {task.condition && <p>Condición · {task.condition}</p>}
          {task.event && <p>Configura este disparador en Rutinas con tus propios recursos.</p>}
          {created && !task.event && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || activated.includes(index)}
              onClick={() => onActivate(index)}
            >
              {activated.includes(index) ? 'Activa' : 'Activar rutina'}
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

export default function FlowGallery({ profiles, sessions, onCreated, newSession }: Props) {
  const [confirmCopy, setConfirmCopy] = useState(false);
  const [source, setSource] = useState('');
  const [flow, setFlow] = useState<Flow>();
  const [created, setCreated] = useState<AgentProfile>();
  const [session, setSession] = useState('');
  const [activated, setActivated] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const act = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err, 'No se pudo procesar el flujo.'));
    } finally {
      setBusy(false);
    }
  };
  const edit = (value: string) => {
    setSource(value);
    setFlow(undefined);
    setCreated(undefined);
    setSession('');
    setActivated([]);
    setError('');
    setCopied(false);
    setConfirmCopy(false);
  };
  const show = (item: Flow) => {
    edit(JSON.stringify(item, null, 2));
    setFlow(item);
  };
  const selectProfile = async (profile: AgentProfile) => {
    const { item, active } = await exportProfile(profile, sessions);
    show(item);
    if (profile.flow_routines?.length) {
      setCreated(profile);
      setActivated(item.routines.flatMap((task, index) => (active.includes(routineKey(task)) ? [index] : [])));
    }
  };
  const activate = async (index: number) => {
    if (!flow || !created) return;
    const task = flow.routines[index];
    const id = session || (await newSession(created));
    if (!id) throw new Error('Configura el proveedor para crear la sesión de la rutina.');
    setSession(id);
    const every = task.every_minutes;
    await agentApi.agentTasksSave({
      session_id: id,
      content: task.content,
      condition: task.condition,
      timezone: 'America/Lima',
      ...(every
        ? { every_minutes: every, due_at: new Date(Date.now() + every * 60000).toISOString() }
        : { cron: task.cron }),
    });
    setActivated((previous) => [...previous, index]);
  };
  return (
    <div className="space-y-4 text-sm">
      <p>
        Elige un flujo o pega su JSON. Revisa las instrucciones de las skills antes de aprobarlas. Las rutinas necesitan
        tu autorización.
      </p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {BOT_TEMPLATES.filter((item) => !item.routine_template)
          .slice(0, 4)
          .map((item) => (
            <Button
              key={item.name}
              disabled={busy}
              variant="secondary"
              className="h-auto flex-col items-start gap-1 whitespace-normal p-3 text-left"
              onClick={() =>
                void act(async () => show(makeFlow(item, [], [{ content: item.starter, interval_ms: 86400000 }])))
              }
            >
              <strong>{item.name}</strong>
              <span className="text-xs font-normal text-[var(--text-secondary)]">{item.description}</span>
            </Button>
          ))}
      </div>
      <details>
        <summary className="cursor-pointer font-medium">Mis flujos · revisar o exportar</summary>
        <div className="mt-2 flex flex-wrap gap-2">
          {profiles
            .filter((profile) => !profile.workflow_template && !profile.routine_template)
            .map((profile) => (
              <Button
                size="sm"
                variant="secondary"
                key={profile.id}
                disabled={busy}
                onClick={() => void act(() => selectProfile(profile))}
              >
                <ArrowDownToLine size={14} /> {profile.name}
              </Button>
            ))}
        </div>
        <p className="mt-2 text-xs">
          Incluye rutinas recurrentes y skills seleccionadas. Las skills con archivos auxiliares se vinculan por nombre.
          Omite cuentas, permisos, ubicaciones, historial y resultados.
        </p>
      </details>
      <Textarea
        aria-label="JSON del flujo"
        rows={4}
        value={source}
        disabled={busy}
        onChange={(event) => edit(event.target.value)}
        placeholder="Pega aquí un flujo para revisarlo"
        className="w-full font-mono text-xs"
      />
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy || !source.trim()}
          size="sm"
          variant="secondary"
          onClick={() => void act(async () => show(parseFlow(source)))}
        >
          <FileInput size={14} /> Revisar JSON
        </Button>
        {flow && (
          <Button disabled={busy} size="sm" variant="secondary" onClick={() => setConfirmCopy(true)}>
            <Copy size={14} /> {copied ? 'Copiado' : 'Copiar flujo revisado'}
          </Button>
        )}
      </div>
      {flow && confirmCopy && (
        <InlineReview labelledBy="flow-copy-heading" onClose={() => setConfirmCopy(false)}>
          <h3 id="flow-copy-heading" className="font-semibold">
            Copiar flujo revisado
          </h3>
          <p>
            El portapapeles incluirá las instrucciones del agente, {flow.skills.length}{' '}
            {flow.skills.length === 1 ? 'habilidad' : 'habilidades'} y {flow.routines.length}{' '}
            {flow.routines.length === 1 ? 'rutina' : 'rutinas'}.
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => setConfirmCopy(false)}>
              Cancelar
            </Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  setConfirmCopy(false);
                  await navigator.clipboard.writeText(JSON.stringify(flow, null, 2));
                  setCopied(true);
                })
              }
            >
              Copiar
            </Button>
          </div>
        </InlineReview>
      )}
      {error && (
        <p role="alert" className="text-[var(--accent-red)]">
          {error}
        </p>
      )}
      {flow && (
        <>
          <p className="text-xs text-[var(--text-secondary)]">
            Revisa nombres y datos de negocio antes de compartir. Puedes editar el JSON y volver a validarlo.
          </p>
          <Review
            flow={flow}
            created={created}
            busy={busy || confirmCopy}
            activated={activated}
            onActivate={(index) => void act(() => activate(index))}
            onImport={() =>
              void act(async () => {
                const profile = await install(flow);
                setCreated(profile);
                onCreated(profile);
              })
            }
          />
        </>
      )}
    </div>
  );
}
