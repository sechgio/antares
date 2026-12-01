import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Plus, RefreshCw, Search, Sparkles } from 'lucide-react';
import { agentApi, type AgentSkill, type AgentSkillCreateParams, type AgentSkillReview } from '../../api/agentApi';
import { parseUnifiedDiff } from '../agent/diffLines';
import { FileDiff } from '../agent/FileDiff';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import Input from '../ui/Input';
import Textarea from '../ui/Textarea';

const PROVENANCE_LABEL: Record<string, string> = {
  library: 'Biblioteca',
  profile: 'Perfil',
  shared: 'Compartida',
  external: 'Externa',
  workspace: 'Espacio de trabajo',
  attachment: 'Adjunto',
};

type SkillFilter = 'all' | 'pending' | 'approved';

const GRID = 'grid gap-2.5 [grid-template-columns:repeat(auto-fill,minmax(min(100%,290px),1fr))]';

const isPending = (skill: AgentSkill) => skill.review_status === 'pending';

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

function SkillCard({ skill, reviewBusy, opening, onReview }: {
  skill: AgentSkill;
  reviewBusy: boolean;
  opening: boolean;
  onReview: () => void;
}) {
  const pending = isPending(skill);
  const source = skill.provenance ? PROVENANCE_LABEL[skill.provenance] ?? skill.provenance : null;
  return (
    <article className="flex min-h-[112px] flex-col rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 pb-3 pt-3.5 transition-colors duration-150 hover:border-[var(--border-medium)]">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium leading-5 text-[var(--text-primary)]" title={skill.name}>
          {skill.name}
        </span>
        {pending && <span className="size-1.5 shrink-0 rounded-full bg-[var(--accent-yellow)]" title="Pendiente de revisión" />}
      </div>
      <p className="mt-1 line-clamp-2 flex-1 text-[12.5px] leading-[19px] text-[var(--text-muted)]" title={skill.description}>
        {skill.description}
      </p>
      <div className="mt-3 flex h-7 items-center justify-between gap-2">
        <span className="truncate text-[11.5px] text-[var(--text-muted)]">{source}</span>
        {pending && (
          <Button variant="secondary" size="none" className="h-7 shrink-0 px-3 text-[12px] font-medium" disabled={reviewBusy} onClick={onReview}>
            {opening ? 'Abriendo…' : 'Revisar'}
          </Button>
        )}
      </div>
    </article>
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

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await agentApi.agentSkillsList(true);
      setSkills(res.skills);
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
  const groups = groupSkills(visible, filter, pendingCount);

  const filters: { id: SkillFilter; label: string; count: number }[] = [
    { id: 'all', label: 'Todas', count: skills.length },
    { id: 'pending', label: 'Pendientes', count: pendingCount },
    { id: 'approved', label: 'Activas', count: skills.length - pendingCount },
  ];

  return (
    <div className="custom-scrollbar h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[1680px] px-6 pb-12 pt-7 lg:px-10">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-[22px] font-semibold leading-8 tracking-[-0.01em] text-[var(--text-primary)]">Habilidades</h1>
            <p className="mt-0.5 text-[13px] leading-5 text-[var(--text-muted)]">
              Instrucciones reutilizables que el agente carga cuando la tarea lo pide.
            </p>
          </div>
          <Button variant="primary" size="none" onClick={openCreate} className="h-8 px-3.5 text-[13px]">
            <Plus size={14} strokeWidth={2.25} />
            Nueva habilidad
          </Button>
        </header>

        <div className="mt-6 flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] pb-3">
          <div role="group" aria-label="Filtrar habilidades" className="flex items-center gap-0.5 rounded-full bg-[var(--bg-input)] p-0.5">
            {filters.map((f) => {
              const active = filter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(f.id)}
                  className={`flex h-7 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-colors duration-150 ${
                    active
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.25)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                  }`}
                >
                  {f.label}
                  {!loading && (
                    <span className="tabular-nums text-[11px] text-[var(--text-muted)]">{f.count}</span>
                  )}
                </button>
              );
            })}
          </div>
          <div className="ml-auto flex items-center gap-1">
            <label className="flex h-8 w-60 items-center gap-2 rounded-full border border-transparent bg-[var(--bg-input)] px-3 transition-colors duration-150 focus-within:border-[var(--border-active)] xl:w-72">
              <Search size={13} className="shrink-0 text-[var(--text-muted)]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar habilidades"
                aria-label="Buscar habilidades"
                spellCheck={false}
                className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
              />
            </label>
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={refreshing}
              aria-label="Actualizar habilidades"
              title="Actualizar"
              className="flex size-8 items-center justify-center rounded-full text-[var(--text-muted)] transition-[color,background-color,transform] duration-150 hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] active:scale-[0.96] disabled:opacity-50"
            >
              <RefreshCw size={14} className={refreshing ? 'animate-spin' : undefined} />
            </button>
          </div>
        </div>

        {loading ? (
          <div aria-label="Cargando habilidades" className={`mt-5 ${GRID}`}>
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="h-[112px] animate-pulse rounded-xl bg-[var(--bg-surface)]" />
            ))}
          </div>
        ) : (
          <>
            {groups.length > 0 && (
              <section aria-label="Habilidades disponibles" className="mt-5 space-y-7">
                {groups.map((group) => (
                  <div key={group.id}>
                    {group.label && (
                      <h2 className="mb-2.5 flex items-center gap-2 text-[11.5px] font-medium uppercase tracking-[0.06em] text-[var(--text-muted)]">
                        {group.label}
                        <span className="tabular-nums normal-case tracking-normal">{group.items.length}</span>
                      </h2>
                    )}
                    <div className={GRID}>
                      {group.items.map((skill) => (
                        <SkillCard
                          key={skill.id}
                          skill={skill}
                          reviewBusy={reviewLoadingId !== null}
                          opening={reviewLoadingId === (skill.review_id ?? skill.id)}
                          onReview={() => void openReview(skill)}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </section>
            )}
            {!groups.length && (
              <div className="mt-16 flex flex-col items-center text-center">
                <span className="flex size-10 items-center justify-center rounded-xl bg-[var(--bg-input)] text-[var(--text-muted)]" aria-hidden>
                  <Sparkles size={18} />
                </span>
                <p className="mt-3 text-[14px] font-medium text-[var(--text-secondary)]">
                  {emptySkillsMessage(skills.length > 0, search.trim(), filter)}
                </p>
                {!skills.length && library && (
                  <p className="mt-1 max-w-md text-[12.5px] leading-5 text-[var(--text-muted)]">
                    Usa «Nueva habilidad» o añade una carpeta con un SKILL.md en <span className="break-all font-mono text-[12px]">{library}</span>
                  </p>
                )}
              </div>
            )}
            {warnings.length > 0 && (
              <div role="note" aria-label="Habilidades omitidas" className="mt-10 rounded-xl border border-[var(--border-subtle)] px-4 py-3.5">
                <p className="text-[12.5px] font-medium text-[var(--text-secondary)]">Omitidas por formato no válido</p>
                <ul className="mt-1.5 space-y-1">
                  {warnings.map((w) => (
                    <li key={w} className="truncate font-mono text-[11.5px] text-[var(--text-muted)]" title={w}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>

      {reviewing && (
        <DialogSurface portal onClose={() => setReviewing(null)} labelledBy="review-skill-title" className="max-w-[44rem] p-6">
          <h3 id="review-skill-title" className="text-[16px] font-semibold text-[var(--text-primary)]">Revisar habilidad</h3>
          <p className="mt-1 text-[13px] leading-5 text-[var(--text-secondary)]">
            Revisa los cambios de «{reviewing.skill.name}» antes de permitir que el agente la use.
          </p>
          <div className="custom-scrollbar mt-4 max-h-[55vh] space-y-4 overflow-y-auto pr-1">
            {reviewing.files.map((file) => (
              <section key={file.path} aria-label={`Cambios en ${file.path}`} className="space-y-1.5">
                <h4 className="font-mono text-[12px] text-[var(--text-secondary)]">{file.path}</h4>
                {file.preview ? (
                  <FileDiff change={parseUnifiedDiff({ ...file, unchanged: false })} className="max-h-64" />
                ) : (
                  <p className="text-[12px] text-[var(--text-muted)]">Cambio en un archivo que no es texto legible.</p>
                )}
                {file.truncated && <p className="text-[11.5px] text-[var(--text-muted)]">Diff truncado; revisa el archivo completo antes de aprobar.</p>}
              </section>
            ))}
            {!reviewing.files.length && (
              <p className="text-[13px] text-[var(--text-secondary)]">No hay diff textual disponible para esta revisión.</p>
            )}
          </div>
          {reviewError && <p role="alert" className="mt-3 text-[12.5px] text-[var(--accent-red)]">{reviewError}</p>}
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
          <h3 id="new-skill-title" className="text-[16px] font-semibold text-[var(--text-primary)]">Nueva habilidad</h3>
          <p className="mt-1 text-[13px] leading-5 text-[var(--text-secondary)]">
            Se creará una carpeta con un SKILL.md en la biblioteca de habilidades.
          </p>
          <form className="mt-5 space-y-4" onSubmit={handleCreate}>
            <div className="space-y-1.5">
              <label htmlFor="new-skill-name" className="block text-[12px] font-medium text-[var(--text-secondary)]">Nombre</label>
              <Input
                id="new-skill-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="mi-skill"
                autoFocus
                spellCheck={false}
                className="w-full"
              />
              <p className="text-[11.5px] text-[var(--text-muted)]">Se autoformatea: minúsculas, números y guiones simples.</p>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="new-skill-description" className="block text-[12px] font-medium text-[var(--text-secondary)]">Descripción</label>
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
              <label htmlFor="new-skill-body" className="block text-[12px] font-medium text-[var(--text-secondary)]">Instrucciones (opcional)</label>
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
            {formError && <p role="alert" className="text-[12.5px] text-[var(--accent-red)]">{formError}</p>}
            <div className="flex items-center justify-end gap-3 pt-1">
              <Button variant="secondary" type="button" onClick={() => setCreating(false)}>Cancelar</Button>
              <Button variant="primary" type="submit" disabled={submitting}>
                {submitting ? 'Creando…' : 'Crear habilidad'}
              </Button>
            </div>
          </form>
        </DialogSurface>
      )}
    </div>
  );
}
