import { useEffect, useState } from 'react';
import { agentApi, type AgentSkill } from '../../api/agentApi';
import Button from '../ui/Button';
import Textarea from '../ui/Textarea';
import Toggle from '../ui/Toggle';
import { CARD, HINT, Row, Section } from './AgentEditorParts';
import type { AgentProfile } from '../../api/agentApi';
import type { AgentProfileProposal } from './AgentProfileProposalCard';

function terms(text: string) {
  return new Set(
    text
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .match(/[\p{L}\d]{3,}/gu),
  );
}

function suggest(proposal: AgentProfileProposal, skills: AgentSkill[]) {
  if (proposal.skill_ids) return skills.filter((skill) => proposal.skill_ids?.includes(skill.id));
  const keywords = terms([proposal.name, proposal.description, proposal.instructions].join(' '));
  const ignore = new Set(['para', 'por', 'con', 'una', 'que', 'del', 'los', 'las', 'the', 'and', 'from', 'for']);
  return skills
    .map((skill) => ({
      skill,
      score: [...terms(skill.name + ' ' + skill.description)].filter((term) => keywords.has(term) && !ignore.has(term))
        .length,
    }))
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(({ skill }) => skill);
}

export function useProfileOptions(
  profile: AgentProfile | null,
  proposal: AgentProfileProposal | undefined,
  load: boolean,
) {
  const [start, setStart] = useState(profile?.start_step ?? '');
  const [close, setClose] = useState(profile?.close_step ?? '');
  const [folders, setFolders] = useState(profile?.folders ?? []);
  const [skills, setSkills] = useState<AgentSkill[] | null>(null);
  const [selection, setSelection] = useState<string[] | null | undefined>(profile?.skill_ids);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!load || skills) return;
    let active = true;
    agentApi
      .agentSkillsList()
      .then((result) => {
        if (active) {
          setSkills(
            result.skills.filter((skill) => skill.review_status !== 'pending' && /^[a-f0-9]{24}$/.test(skill.id)),
          );
          setFailed(false);
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [load, skills]);
  const suggested = proposal ? suggest(proposal, skills ?? []) : [];
  const selected = selection === undefined && proposal ? suggested.map((skill) => skill.id) : selection;
  const fields = {
    ...(start !== (profile?.start_step ?? '') && { start_step: start }),
    ...(close !== (profile?.close_step ?? '') && { close_step: close }),
    ...(selected !== undefined && { skill_ids: selected }),
    ...((folders.length || profile?.folders) && { folder_ids: folders.map((folder) => folder.id) }),
  };
  return {
    start,
    setStart,
    close,
    setClose,
    folders,
    setFolders,
    skills,
    failed,
    suggested,
    selected,
    setSelection,
    fields,
  };
}

type Options = ReturnType<typeof useProfileOptions>;

export function ProfileSteps({ options }: { options: Options }) {
  return (
    <Section title="Pasos opcionales">
      <label className="block text-sm">
        Inicio de cada conversación
        <Textarea
          rows={2}
          maxLength={2000}
          className="mt-1 w-full"
          value={options.start}
          onChange={(event) => options.setStart(event.target.value)}
          placeholder="Comprueba que estén los archivos de entrada."
        />
      </label>
      <label className="block text-sm">
        Cierre de cada turno con herramientas
        <Textarea
          rows={2}
          maxLength={2000}
          className="mt-1 w-full"
          value={options.close}
          onChange={(event) => options.setClose(event.target.value)}
          placeholder="Verifica los totales y enumera las diferencias."
        />
      </label>
    </Section>
  );
}

export function ProfileSkills({
  options,
  enabled,
  preview = false,
}: {
  options: Options;
  enabled: boolean;
  preview?: boolean;
}) {
  const { skills, selected, setSelection, failed, suggested } = options;
  const ids = selected ?? skills?.map((skill) => skill.id) ?? [];
  const visible = preview ? suggested : skills;
  if (failed) return <p className={HINT}>No se pudieron consultar las skills instaladas.</p>;
  if (!skills) return <p className={HINT}>Buscando skills…</p>;
  if (preview && !suggested.length)
    return <p className={HINT}>Sin sugerencias de skills. Puedes elegirlas en Permisos.</p>;
  return (
    <Section title={preview ? 'Skills sugeridas' : 'Skills habilitadas'}>
      {!enabled && <p className={HINT}>Activa la herramienta de lectura de skills en Permisos para usarlas.</p>}
      {!preview && (
        <Row label="Todas las disponibles" hint="Incluye las que instales después.">
          <Toggle
            aria-label="Todas las skills disponibles"
            checked={selected == null}
            onChange={(on) => setSelection(on ? null : [])}
          />
        </Row>
      )}
      <div className="max-h-52 overflow-y-auto">
        {visible?.map((skill) => (
          <Row key={skill.id} label={skill.name} hint={skill.description}>
            <Toggle
              aria-label={skill.name}
              checked={ids.includes(skill.id)}
              onChange={(on) => setSelection(on ? [...ids, skill.id] : ids.filter((id) => id !== skill.id))}
            />
          </Row>
        ))}
      </div>
      {!skills.length && <p className={HINT}>No hay skills instaladas y revisadas.</p>}
    </Section>
  );
}

export function ProfileFolders({ options }: { options: Options }) {
  const { folders, setFolders } = options;
  const [error, setError] = useState(false);
  async function choose() {
    setError(false);
    try {
      const { attachments } = await agentApi.agentAttach('folder');
      const folder = attachments[0];
      if (folder) setFolders((current) => [...current, { id: folder.id, path: folder.name }]);
    } catch {
      setError(true);
    }
  }
  return (
    <Section title="Carpetas y repositorios">
      <p className={HINT}>
        Se autorizan en chats nuevos. El último será la carpeta de trabajo. Para cambiar un chat existente, usa Archivos
        y accesos.
      </p>
      {folders.length > 0 && (
        <div className={CARD}>
          {folders.map((folder) => (
            <div key={folder.id} className="flex items-center justify-between gap-2 py-2">
              <span className="min-w-0 break-all text-sm">{folder.path}</span>
              <Button
                size="sm"
                variant="ghost"
                aria-label={'Quitar ' + folder.path}
                onClick={() => setFolders((current) => current.filter((item) => item.id !== folder.id))}
              >
                Quitar
              </Button>
            </div>
          ))}
        </div>
      )}
      {error && <p role="alert">No se pudo abrir el selector de carpetas.</p>}
      <Button size="sm" variant="secondary" disabled={folders.length >= 20} onClick={() => void choose()}>
        Añadir carpeta
      </Button>
    </Section>
  );
}
