import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Plus, Sparkles } from 'lucide-react';
import { agentApi, type AgentSkill, type AgentSkillCreateParams, type AgentSkillReview, type SkillSuggestion } from '../../api/agentApi';
import SkillSuggestions from './SkillSuggestions';
import { parseUnifiedDiff } from '../agent/diffLines';
import { FileDiff } from '../agent/FileDiff';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import Input from '../ui/Input';
import Textarea from '../ui/Textarea';
import {
  CATALOG_GRID,
  CATALOG_PILL,
  CATALOG_ROW,
  CATALOG_WIDTH,
  CatalogHeader,
  CatalogToolbar,
  ChipRow,
  FilterChip,
  PILL_SOLID,
  RefreshButton,
  RowSkeletons,
  SearchField,
  SectionHeading,
} from './catalogParts';

const PROVENANCE_LABEL: Record<string, string> = {
  library: 'Biblioteca',
  profile: 'Perfil',
  shared: 'Compartida',
  external: 'Externa',
  workspace: 'Espacio de trabajo',
  attachment: 'Adjunto',
};

type SkillFilter = 'all' | 'pending' | 'approved';

const isPending = (skill: AgentSkill) => skill.review_status === 'pending';

let lastCounts: { all: number; pending: number; approved: number } | undefined;

function loadingGroups(filter: SkillFilter) {
  if (!lastCounts) return [{ count: 4 * Math.ceil(window.innerHeight / 54), heading: filter === 'all', action: filter !== 'approved' }];
  if (filter !== 'all' || !lastCounts.pending) {
    return [{ count: lastCounts[filter], heading: false, action: filter === 'pending' }];
  }
  return [
    { count: lastCounts.pending, heading: true, action: true },
    { count: lastCounts.approved, heading: true },
  ].filter(({ count }) => count > 0);
}

function groupSkills(visible: AgentSkill[], filter: SkillFilter, pendingCount: number) {
  if (filter === 'all' && pendingCount > 0) {
    return [
      { id: 'pending', label: 'Pendientes de revisión', items: visible.filter(isPending) },
      { id: 'active', label: 'Activas', items: visible.filter((skill) => !isPending(skill)) },
    ].filter((group) => group.items.length > 0);
  }
  const items = filter === 'all'
    ? visible
    : visible.filter((skill) => isPending(skill) === (filter === 'pending'));
  return items.length ? [{ id: 'all', label: null, items }] : [];
}

function emptySkillsMessage(hasSkills: boolean, query: string, filter: SkillFilter) {
  if (!hasSkills) return 'Todavía no hay habilidades instaladas.';
  if (query) return `Sin resultados para «${query}».`;
  return filter === 'pending' ? 'No hay habilidades pendientes de revisión.' : 'No hay habilidades activas.';
}

const TONES = ['--accent-blue', '--accent-green', '--accent-yellow', '--accent-red', '--accent-secondary'];

function initials(name: string) {
  const parts = name.split(/[-_\s]+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toUpperCase();
}

function SkillMark({ name, pending }: { name: string; pending: boolean }) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const tone = `var(${TONES[hash % TONES.length]})`;
  return (
    <span
      aria-hidden
      className="relative flex size-10 shrink-0 items-center justify-center rounded-xl text-sm font-semibold tracking-tight"
      style={{ color: tone, backgroundColor: `color-mix(in srgb, ${tone} 14%, transparent)` }}
    >
      {initials(name)}
      {pending && <span className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full bg-[var(--accent-yellow)] ring-2 ring-[var(--bg-base)]" />}
    </span>
  );
}

function sourceLabel(skill: AgentSkill) {
  return skill.provenance ? PROVENANCE_LABEL[skill.provenance] ?? skill.provenance : null;
}

function SkillRow({ skill, reviewBusy, opening, onOpen }: {
  skill: AgentSkill;
  reviewBusy: boolean;
  opening: boolean;
  onOpen: () => void;
}) {
  const pending = isPending(skill);
  const source = sourceLabel(skill);
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={pending && reviewBusy}
      title={skill.description}
      className={`group w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:cursor-default ${CATALOG_ROW}`}
    >
      <SkillMark name={skill.name} pending={pending} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base font-semibold leading-snug text-[var(--text-primary)]">{skill.name}</span>
        <span className="mt-0.5 block truncate text-xs text-[var(--text-muted)]">{skill.description}</span>
      </span>
      {pending ? (
        <span className={`${CATALOG_PILL} ${PILL_SOLID} !text-[var(--accent-yellow)] group-disabled:opacity-60`}>
          {opening ? 'Abriendo…' : 'Revisar'}
        </span>
      ) : (
        <span className="w-[104px] shrink-0 truncate text-right text-xs text-[var(--text-muted)]">{source}</span>
      )}
    </button>
  );
}

function SkillDetail({ skill, onClose }: { skill: AgentSkill; onClose: () => void }) {
  const source = sourceLabel(skill);
  return (
    <DialogSurface portal onClose={onClose} labelledBy="skill-detail-title" className="max-w-[30rem] p-6">
      <div className="flex items-center gap-3.5">
        <SkillMark name={skill.name} pending={false} />
        <div className="min-w-0">
          <h3 id="skill-detail-title" className="truncate text-md font-semibold text-[var(--text-primary)]">{skill.name}</h3>
          {source && <p className="text-sm text-[var(--text-muted)]">{source}</p>}
        </div>
      </div>
      <p className="mt-4 whitespace-pre-wrap text-base leading-relaxed text-[var(--text-secondary)]">{skill.description}</p>
      {skill.location && (
        <div className="mt-4 rounded-xl bg-[var(--bg-input)] px-3.5 py-2.5">
          <p className="text-xs font-medium text-[var(--text-muted)]">Ubicación</p>
          <p className="mt-0.5 break-all font-mono text-xs text-[var(--text-secondary)]">{skill.location}</p>
        </div>
      )}
      <p className="mt-4 text-sm text-[var(--text-muted)]">
        El agente la consulta cuando la tarea encaja con su descripción. Para cambiarla, edita su SKILL.md.
      </p>
      <div className="mt-5 flex justify-end">
        <Button variant="secondary" type="button" onClick={onClose}>Cerrar</Button>
      </div>
    </DialogSurface>
  );
}

const NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

function slugifyName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export default function SkillsView() {
  const { addToast } = useToast();
  const [skills, setSkills] = useState<AgentSkill[]>([]);
  const [library, setLibrary] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<SkillFilter>('all');
  const [suggestions, setSuggestions] = useState<SkillSuggestion[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [body, setBody] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [reviewing, setReviewing] = useState<AgentSkillReview | null>(null);
  const [reviewError, setReviewError] = useState('');
  const [reviewLoadingId, setReviewLoadingId] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [detail, setDetail] = useState<AgentSkill | null>(null);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await agentApi.agentSkillsList(true);
      const pending = res.skills.filter(isPending).length;
      lastCounts = { all: res.skills.length, pending, approved: res.skills.length - pending };
      setSkills(res.skills);
      setSuggestions(res.suggestions ?? []);
      setLibrary(res.library);
      setWarnings(res.warnings);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudieron cargar las habilidades'), type: 'error' });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [addToast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const openCreate = () => {
    setName('');
    setDescription('');
    setBody('');
    setFormError('');
    setCreating(true);
  };

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedName = slugifyName(name);
    const trimmedDescription = description.trim();
    if (!NAME_PATTERN.test(trimmedName) || trimmedName.includes('--')) {
      setFormError('El nombre solo admite letras minúsculas, números y guiones simples, sin espacios.');
      return;
    }
    if (!trimmedDescription) {
      setFormError('La descripción es obligatoria.');
      return;
    }
    const params: AgentSkillCreateParams = { name: trimmedName, description: trimmedDescription };
    const trimmedBody = body.trim();
    if (trimmedBody) {
      params.body = trimmedBody;
    }
    setSubmitting(true);
    setFormError('');
    try {
      await agentApi.agentSkillCreate(params);
      addToast({ message: `Habilidad «${trimmedName}» creada`, type: 'success' });
      setCreating(false);
      await refresh();
    } catch (err) {
      setFormError(errorMessage(err, 'No se pudo crear la habilidad'));
    } finally {
      setSubmitting(false);
    }
  };

  const openReview = async (skill: AgentSkill) => {
    const reviewId = skill.review_id ?? skill.id;
    setReviewLoadingId(reviewId);
    setReviewError('');
    try {
      const res = await agentApi.agentSkillReview(reviewId);
      setReviewing(res.review);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo abrir la revisión de la habilidad'), type: 'error' });
    } finally {
      setReviewLoadingId(null);
    }
  };

  const approveReview = async () => {
    if (!reviewing) return;
    setApproving(true);
    setReviewError('');
    try {
      const skill = reviewing.skill;
      await agentApi.agentSkillApprove(skill.review_id ?? skill.id, reviewing.hash);
      addToast({ message: `Habilidad «${skill.name}» aprobada`, type: 'success' });
      setReviewing(null);
      await refresh();
    } catch (err) {
      setReviewError(errorMessage(err, 'No se pudo aprobar la habilidad'));
    } finally {
      setApproving(false);
    }
  };

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? skills.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(q)) : skills;
  }, [skills, search]);

  const pendingCount = useMemo(() => skills.filter(isPending).length, [skills]);
  const suggested = filter === 'approved' ? [] : suggestions.filter(
    (s) => (s.name + ' ' + s.description).toLowerCase().includes(search.trim().toLowerCase()),
  );
  const groups = groupSkills(visible, filter, pendingCount);

  const filters: { id: SkillFilter; label: string; count: number }[] = [
    { id: 'all', label: 'Todas', count: skills.length },
    { id: 'pending', label: 'Pendientes', count: pendingCount },
    { id: 'approved', label: 'Activas', count: skills.length - pendingCount },
  ];

  return (
    <div className="custom-scrollbar h-full overflow-y-auto">
      <div className={CATALOG_WIDTH}>
        <CatalogToolbar>
          <CatalogHeader
            title="Habilidades"
            subtitle="Instrucciones que el agente consulta para tareas especializadas. No otorgan permisos ni ejecutan scripts."
            action={
              <Button variant="primary" size="none" onClick={openCreate} className="h-8 shrink-0 whitespace-nowrap rounded-full px-3.5 text-sm font-medium">
                <Plus size={14} strokeWidth={2.25} />
                Nueva habilidad
              </Button>
            }
          />

          <div className="mt-3 flex items-center gap-1.5">
            <SearchField value={search} onChange={setSearch} label="Buscar habilidades" />
            <RefreshButton busy={refreshing} label="Actualizar habilidades" onClick={() => void refresh()} />
          </div>

          <ChipRow label="Filtrar habilidades">
            {filters.map((f) => (
              <FilterChip key={f.id} active={filter === f.id} onClick={() => setFilter(f.id)}>
                {f.label}
                <span className={`tabular-nums opacity-60 ${loading ? 'invisible' : ''}`}>{loading ? lastCounts?.[f.id] ?? '000' : f.count}</span>
              </FilterChip>
            ))}
          </ChipRow>
        </CatalogToolbar>

        {loading ? (
          <RowSkeletons label="Cargando habilidades" skills groups={loadingGroups(filter)} />
        ) : (
          <>
            {suggested.length > 0 && <SkillSuggestions rows={suggested} refresh={refresh} />}
            {groups.length > 0 && (
              <section aria-label="Habilidades disponibles" className="mt-4 space-y-4">
                {groups.map((group) => (
                  <div key={group.id}>
                    {group.label && (
                      <SectionHeading>
                        {group.label}
                        <span className="text-sm font-normal tabular-nums text-[var(--text-muted)]">{group.items.length}</span>
                      </SectionHeading>
                    )}
                    <div className={CATALOG_GRID}>
                      {group.items.map((skill) => (
                        <SkillRow
                          key={skill.id}
                          skill={skill}
                          reviewBusy={reviewLoadingId !== null}
                          opening={reviewLoadingId === (skill.review_id ?? skill.id)}
                          onOpen={() => (isPending(skill) ? void openReview(skill) : setDetail(skill))}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </section>
            )}
            {!groups.length && !suggested.length && (
              <div className="mt-16 flex flex-col items-center text-center">
                <span className="flex size-10 items-center justify-center rounded-xl bg-[var(--bg-input)] text-[var(--text-muted)]" aria-hidden>
                  <Sparkles size={18} />
                </span>
                <p className="mt-3 text-base font-medium text-[var(--text-secondary)]">
                  {emptySkillsMessage(skills.length > 0, search.trim(), filter)}
                </p>
                {!skills.length && library && (
                  <p className="mt-1 max-w-md text-sm leading-relaxed text-[var(--text-muted)]">
                    Usa «Nueva habilidad» o añade una carpeta con un SKILL.md en <span className="break-all font-mono text-sm">{library}</span>
                  </p>
                )}
              </div>
            )}
            {warnings.length > 0 && (
              <div role="note" aria-label="Habilidades omitidas" className="mt-6 rounded-xl border border-[var(--border-subtle)] px-4 py-3.5">
                <p className="text-sm font-medium text-[var(--text-secondary)]">Omitidas por formato no válido</p>
                <ul className="mt-1.5 space-y-1">
                  {warnings.map((w) => (
                    <li key={w} className="truncate font-mono text-xs text-[var(--text-muted)]" title={w}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>

      {detail && <SkillDetail skill={detail} onClose={() => setDetail(null)} />}

      {reviewing && (
        <DialogSurface portal onClose={() => setReviewing(null)} labelledBy="review-skill-title" className="max-w-[44rem] p-6">
          <h3 id="review-skill-title" className="text-md font-semibold text-[var(--text-primary)]">Revisar habilidad</h3>
          <p className="mt-1 text-base leading-relaxed text-[var(--text-secondary)]">
            Revisa los cambios de «{reviewing.skill.name}» antes de permitir que el agente la use.
          </p>
          <div className="custom-scrollbar mt-4 max-h-[55vh] space-y-4 overflow-y-auto pr-1">
            {reviewing.files.map((file) => (
              <section key={file.path} aria-label={`Cambios en ${file.path}`} className="space-y-1.5">
                <h4 className="font-mono text-sm text-[var(--text-secondary)]">{file.path}</h4>
                {file.preview ? (
                  <FileDiff change={parseUnifiedDiff({ ...file, unchanged: false })} className="max-h-64" />
                ) : (
                  <p className="text-sm text-[var(--text-muted)]">Cambio en un archivo que no es texto legible.</p>
                )}
                {file.truncated && <p className="text-xs text-[var(--text-muted)]">Diff truncado; revisa el archivo completo antes de aprobar.</p>}
              </section>
            ))}
            {!reviewing.files.length && (
              <p className="text-base text-[var(--text-secondary)]">No hay diff textual disponible para esta revisión.</p>
            )}
          </div>
          <p role="alert" className="mt-3 min-h-[1lh] text-sm text-[var(--accent-red)]">{reviewError}</p>
          <div className="mt-5 flex items-center justify-end gap-3">
            <Button variant="secondary" type="button" onClick={() => setReviewing(null)}>Cancelar</Button>
            <Button variant="primary" type="button" disabled={approving} onClick={() => void approveReview()}>
              {approving ? 'Aprobando…' : 'Aprobar habilidad'}
            </Button>
          </div>
        </DialogSurface>
      )}

      {creating && (
        <DialogSurface portal onClose={() => setCreating(false)} labelledBy="new-skill-title" className="max-w-[30rem] p-6">
          <h3 id="new-skill-title" className="text-md font-semibold text-[var(--text-primary)]">Nueva habilidad</h3>
          <p className="mt-1 text-base leading-relaxed text-[var(--text-secondary)]">
            Se creará una carpeta con un SKILL.md en la biblioteca de habilidades.
          </p>
          <form className="mt-5 space-y-4" onSubmit={handleCreate}>
            <div className="space-y-1.5">
              <label htmlFor="new-skill-name" className="block text-sm font-medium text-[var(--text-secondary)]">Nombre</label>
              <Input
                id="new-skill-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="mi-skill"
                autoFocus
                spellCheck={false}
                className="w-full"
              />
              <p className="text-xs text-[var(--text-muted)]">Se autoformatea: minúsculas, números y guiones simples.</p>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="new-skill-description" className="block text-sm font-medium text-[var(--text-secondary)]">Descripción</label>
              <Textarea
                id="new-skill-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Para qué sirve esta habilidad"
                rows={2}
                maxLength={1024}
                className="w-full"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="new-skill-body" className="block text-sm font-medium text-[var(--text-secondary)]">Instrucciones (opcional)</label>
              <Textarea
                id="new-skill-body"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Pasos y reglas que el agente debe seguir al usarla…"
                rows={6}
                maxLength={55296}
                className="w-full font-mono"
              />
            </div>
            <p role="alert" className="min-h-[1lh] text-sm text-[var(--accent-red)]">{formError}</p>
            <div className="flex items-center justify-end gap-3 pt-1">
              <Button variant="secondary" type="button" onClick={() => setCreating(false)}>Cancelar</Button>
              <Button variant="primary" type="submit" disabled={submitting} pending={submitting} pendingLabel="Creando…">
                Crear habilidad
              </Button>
            </div>
          </form>
        </DialogSurface>
      )}
    </div>
  );
}
