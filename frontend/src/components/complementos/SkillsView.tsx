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

  return (
    <div className="custom-scrollbar h-full overflow-y-auto">
      <div className="mx-auto max-w-[880px] px-8 pb-12 pt-8">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-[22px] font-semibold tracking-tight text-[var(--text-primary)]">Habilidades</h1>
            <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
              Instrucciones que el agente consulta para tareas especializadas. No otorgan permisos ni ejecutan scripts.
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <Button variant="primary" size="sm" onClick={openCreate} className="h-9 rounded-full px-4">
              <Plus size={15} />
              Nueva habilidad
            </Button>
            <label className="flex h-9 w-64 items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 focus-within:border-[var(--border-active)]">
              <Search size={14} className="shrink-0 text-[var(--text-secondary)]" />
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
              className="flex size-9 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              <RefreshCw size={15} className={refreshing ? 'animate-spin' : undefined} />
            </button>
          </div>
        </header>

        {loading ? (
          <p className="mt-12 text-center text-sm text-[var(--text-secondary)]">Cargando habilidades…</p>
        ) : (
          <>
            {visible.length > 0 && (
              <section aria-label="Habilidades disponibles" className="mt-8 grid grid-cols-1 gap-x-6 gap-y-0.5 lg:grid-cols-2">
                {visible.map((skill) => (
                  <div key={skill.id} className="flex items-start gap-3.5 rounded-xl px-3 py-2.5">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-input)] text-[var(--text-secondary)]" aria-hidden>
                      <Sparkles size={16} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="block min-w-0 truncate text-[14px] font-medium leading-5 text-[var(--text-primary)]">{skill.name}</span>
                        {skill.review_status === 'pending' && (
                          <span className="shrink-0 text-[11px] font-medium text-[var(--accent-yellow)]">Pendiente de revisión</span>
                        )}
                      </span>
                      <span className="line-clamp-2 text-[12.5px] leading-5 text-[var(--text-secondary)]">{skill.description}</span>
                    </span>
                    {skill.review_status === 'pending' && (
                      <Button variant="secondary" size="sm" className="shrink-0" disabled={reviewLoadingId !== null}
                        onClick={() => void openReview(skill)}>
                        {reviewLoadingId === (skill.review_id ?? skill.id) ? 'Abriendo…' : 'Revisar'}
                      </Button>
                    )}
                  </div>
                ))}
              </section>
            )}
            {!visible.length && (
              <div className="mt-12 text-center">
                <p className="text-sm text-[var(--text-secondary)]">
                  {skills.length ? `Sin resultados para «${search.trim()}».` : 'Todavía no hay habilidades instaladas.'}
                </p>
                {!skills.length && library && (
                  <p className="mt-2 text-[12px] text-[var(--text-muted)]">
                    Usa «Nueva habilidad» o añade una carpeta con un SKILL.md en <span className="font-mono">{library}</span>
                  </p>
                )}
              </div>
            )}
            {warnings.length > 0 && (
              <div role="note" aria-label="Habilidades omitidas" className="mt-10 border-t border-[var(--border-subtle)] px-3 pt-5">
                <p className="text-[12px] font-medium text-[var(--text-secondary)]">Omitidas por formato no válido</p>
                <ul className="mt-1.5 space-y-1">
                  {warnings.map((w) => (
                    <li key={w} className="truncate text-[12px] text-[var(--text-muted)]" title={w}>{w}</li>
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
