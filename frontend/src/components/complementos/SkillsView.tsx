import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Plus, Sparkles } from 'lucide-react';
import { agentApi, type AgentSkill, type AgentSkillCreateParams, type AgentSkillReview, type SkillSuggestion } from '../../api/agentApi';
import SkillDetail from './SkillDetail';
import SkillSuggestions from './SkillSuggestions';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import Input from '../ui/Input';
import Textarea from '../ui/Textarea';
import {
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
  starter: 'Antares',
  library: 'Biblioteca',
  profile: 'Perfil',
  shared: 'Compartida',
  external: 'Externa',
  workspace: 'Espacio de trabajo',
  attachment: 'Adjunto',
};

type SkillFilter = 'all' | 'pending' | 'approved';

const reviewKey = (skill: AgentSkill) => skill.review_id ?? skill.id;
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
  if (filter === 'all' && (pendingCount > 0 || visible.some(skill => skill.enabled === false))) {
    return [
      { id: 'pending', label: 'Pendientes de revisión', items: visible.filter(isPending) },
      { id: 'active', label: 'Activas', items: visible.filter((skill) => !isPending(skill) && skill.enabled !== false) },
      { id: 'disabled', label: 'Desactivadas', items: visible.filter(skill => skill.enabled === false) },
    ].filter((group) => group.items.length > 0);
  }
  const items = filter === 'all'
    ? visible
    : visible.filter((skill) => skill.enabled !== false && isPending(skill) === (filter === 'pending'));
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
  const source = skill.enabled === false ? 'Desactivada' : sourceLabel(skill);
  return (
    <button
      type="button"
      onClick={reviewBusy ? undefined : onOpen}
      disabled={reviewBusy && !opening}
      aria-disabled={reviewBusy}
      title={skill.description}
      className={`group w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:cursor-default ${CATALOG_ROW}`}
    >
      <SkillMark name={skill.name} pending={pending} />
      <span className="min-w-0 flex-1">
        <span className="block break-words text-base font-semibold leading-snug text-[var(--text-primary)]">{skill.name}</span>
        <span className="mt-0.5 line-clamp-2 text-xs text-[var(--text-muted)]">{skill.description}</span>
      </span>
      {pending ? (
        <span className={`${CATALOG_PILL} ${PILL_SOLID} !text-[var(--accent-yellow)] group-disabled:opacity-60`}>
          {opening ? 'Abriendo…' : 'Revisar'}
        </span>
      ) : (
        <span className="max-w-24 shrink-0 truncate text-right text-xs text-[var(--text-muted)]">{source}</span>
      )}
    </button>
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

export default function SkillsView({ onTrySkill }: { onTrySkill?: (skill: AgentSkill) => void }) {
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
  const [reviewLoadingId, setReviewLoadingId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AgentSkillReview | null>(null);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await agentApi.agentSkillsList(true);
      const pending = res.skills.filter(isPending).length;
      lastCounts = { all: res.skills.length, pending, approved: res.skills.filter(s => !isPending(s) && s.enabled !== false).length };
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

  const presentReview = async (skill: AgentSkill, reviewId: string, review: AgentSkillReview) => {
    if (!review.pending) {
      setDetail({ ...review, skill: { ...skill, ...review.skill } });
      return;
    }
    const result = await agentApi.agentSkillApprove(reviewId, review.hash);
    if (!result.approved) return;
    addToast({ message: `Habilidad «${review.skill.name}» aprobada`, type: 'success' });
    await refresh();
  };

  const openReview = async (skill: AgentSkill) => {
    const reviewId = reviewKey(skill);
    setReviewLoadingId(reviewId);
    try {
      const { review } = await agentApi.agentSkillReview(reviewId);
      await presentReview(skill, reviewId, review);
    } catch (err) {
      const message = errorMessage(err, 'No se pudo revisar la habilidad');
      if (message !== 'Acción cancelada') addToast({ message, type: 'error' });
    } finally {
      setReviewLoadingId(null);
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
    { id: 'approved', label: 'Activas', count: skills.filter(s => !isPending(s) && s.enabled !== false).length },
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
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,380px),1fr))] gap-x-8 gap-y-1">
                      {group.items.map((skill) => (
                        <SkillRow
                          key={skill.id}
                          skill={skill}
                          reviewBusy={reviewLoadingId !== null}
                          opening={reviewLoadingId === reviewKey(skill)}
                          onOpen={() => void openReview(skill)}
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

      {detail && <SkillDetail review={detail} source={sourceLabel(detail.skill)} onClose={() => setDetail(null)}
        onTrySkill={onTrySkill} refresh={refresh} />}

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
                placeholder="Usa cuando… No uses cuando…"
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
                placeholder={'1. Comprueba los datos.\n2. Si faltan datos o falla un paso, explica cómo continuar.\n\n## Resultado\nSecciones: Resumen | Fuentes'}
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
