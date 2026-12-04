ALTER TABLE public.tareas ADD COLUMN IF NOT EXISTS priority text;

UPDATE public.tareas
SET priority = CASE WHEN status = 'urgent' THEN 'urgent' ELSE 'normal' END
WHERE priority IS NULL;

ALTER TABLE public.tareas
  ALTER COLUMN priority SET DEFAULT 'normal',
  ALTER COLUMN priority SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.tareas'::regclass AND conname = 'tareas_priority_check'
  ) THEN
    ALTER TABLE public.tareas ADD CONSTRAINT tareas_priority_check
      CHECK (priority IN ('low', 'normal', 'high', 'urgent')) NOT VALID;
  END IF;

  -- Preserve legacy values from databases where the historical check was missing.
  IF NOT EXISTS (SELECT 1 FROM public.tareas WHERE priority NOT IN ('low', 'normal', 'high', 'urgent')) THEN
    ALTER TABLE public.tareas VALIDATE CONSTRAINT tareas_priority_check;
  END IF;
END $$;
