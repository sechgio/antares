import Button from '@/components/ui/Button';
import DesktopRecipeActions from '@/components/ui/DesktopRecipeActions';
import { REPORT_RECIPE_KEY, readReportRecipe, type ReportRecipe } from './reportRecipe';

export function ReportRecipeReview({ headings, onReview }: { headings: string[]; onReview: () => void }) {
  if (headings.length === 0) return null;
  return (
    <div className="space-y-1 text-2xs">
      <p role="alert" className="text-[var(--accent-yellow)]">
        Columnas cambiadas o ausentes: {headings.join(', ')}. Corrige el mapeo antes de exportar.
      </p>
      <Button variant="secondary" size="sm" onClick={onReview}>
        Confirmar mapeo revisado
      </Button>
    </div>
  );
}

export default function ReportRecipePanel({
  capture,
  onApply,
  unsupportedTemplate,
  canSave,
  disabled,
}: {
  capture: () => ReportRecipe;
  onApply: (recipe: ReportRecipe) => Promise<void>;
  unsupportedTemplate: boolean;
  canSave: boolean;
  disabled: boolean;
}) {
  return (
    <div className="space-y-1">
      <DesktopRecipeActions
        storageKey={REPORT_RECIPE_KEY}
        read={readReportRecipe}
        capture={capture}
        onApply={onApply}
        canSave={canSave && !unsupportedTemplate}
        disabled={disabled}
      />
      {unsupportedTemplate && (
        <p className="text-2xs text-[var(--text-muted)]">
          Para reutilizar la configuración, elige la plantilla predeterminada o una del catálogo.
        </p>
      )}
    </div>
  );
}
