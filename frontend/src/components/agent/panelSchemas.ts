import { z } from 'zod';

function parser<T>(schema: z.ZodType<T>) {
  return (input: unknown) => schema.safeParse(input).data ?? null;
}

function dictionary<T extends z.ZodType>(value: T) {
  return z
    .unknown()
    .refine((input) => input != null && !Object.prototype.hasOwnProperty.call(input, '__proto__'))
    .pipe(z.record(z.string(), value));
}

const text = z.string().min(1);
const title = z.string().optional();
const choice = z.object({ prompt: text, options: z.array(text).min(1).max(12) });
const field = z.object({
  name: text,
  label: text,
  type: z.enum(['text', 'number', 'textarea', 'select', 'checkbox']).default('text'),
  options: z.array(z.string()).optional(),
  required: z.boolean().optional(),
});
const form = z.object({
  title,
  submit_label: z.string().optional(),
  fields: z.array(field).min(1).max(30),
});

function validRows(rows: unknown): rows is (string | number | null)[][] {
  if (!Array.isArray(rows)) return false;
  const validCell = (cell: unknown) => cell === null || typeof cell === 'string' || Number.isFinite(cell);
  for (const row of rows) {
    if (!Array.isArray(row) || !row.every(validCell)) return false;
  }
  return true;
}

const table = z.object({
  title,
  columns: z.array(z.union([z.string(), z.object({ name: text, type: z.enum(['text', 'number', 'currency', 'date', 'link']), unit: title })])).min(1),
  source: title, footnote: title, sample: z.boolean().optional(),
  totals: z.array(z.union([z.string(), z.number(), z.null()])).optional(),
  chart: z.object({
    type: z.enum(['bar', 'line', 'pie']).optional(),
    label: z.number().int().min(0),
    value: z.number().int().min(0),
    order: z.enum(['asc', 'desc']).optional(),
    valueLabels: z.boolean().optional(),
    alt: title,
  }).optional(),
  rows: z
    .unknown()
    .refine(validRows)
    .transform((rows) => rows.map((row) => [...row])),
});
const page = z.object({
  artifact_id: text, sha256: text, title: text,
  living_ui: z.object({ demo: z.boolean(), allow_send: z.boolean() }).strict().optional(),
});
const question = z.object({ id: z.string(), prompt: z.string() });
const adjustments = dictionary(dictionary(z.union([z.number(), z.string().max(2000)])));

export type ChoicePanelProps = z.infer<typeof choice>;
export type FormPanelProps = z.infer<typeof form>;
export type TablePanelProps = z.infer<typeof table>;
export type PagePanelProps = z.infer<typeof page>;
export type PageAdjustments = z.infer<typeof adjustments>;

export const parseChoicePanel = parser(choice);
export const parseFormPanel = parser(form);
export const parseTablePanel = parser(table);
export const parsePagePanel = parser(page);
export const parsePageAdjustments = parser(adjustments);
export const parseQuestionItems = parser(z.array(question).min(1).max(8)
  .refine(items => new Set(items.map(item => item.id)).size === items.length));
export const parseQuestionResult = parser(z.object({
  answers: dictionary(z.string()), omitted: z.array(text).optional(), resolved: z.array(text).optional(),
  assumptions: dictionary(text).optional(),
}));

export const parsePanel = parser(
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('choice'), props: choice }),
    z.object({ type: z.literal('form'), props: form }),
    z.object({ type: z.literal('table'), props: table }),
    z.object({ type: z.literal('page'), props: page }),
  ]),
);
