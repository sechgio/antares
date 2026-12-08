export type PageAdjustments = Record<string, Record<string, string | number>>;

export interface ChoicePanelProps {
  prompt: string;
  options: string[];
}

export type FormFieldType = 'text' | 'number' | 'textarea' | 'select' | 'checkbox';

export interface FormPanelProps {
  title?: string;
  submit_label?: string;
  fields: Array<{
    name: string;
    label: string;
    type: FormFieldType;
    options?: string[];
    required?: boolean;
  }>;
}

export interface TablePanelProps {
  title?: string;
  columns: string[];
  rows: Array<Array<string | number | null>>;
}

export interface PagePanelProps {
  artifact_id: string;
  sha256: string;
  title: string;
}

export interface QuestionItem {
  id: string;
  prompt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, minLength = 0, maxLength = Infinity): value is string {
  return typeof value === 'string' && value.length >= minLength && value.length <= maxLength;
}

function strArray(value: unknown, minLength = 0, itemMinLength = 0): value is string[] {
  return Array.isArray(value) && value.length >= minLength && value.every((item) => str(item, itemMinLength));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function parsePageAdjustments(input: unknown): PageAdjustments | null {
  if (!isRecord(input)) return null;
  const out: PageAdjustments = {};
  for (const [key, inner] of Object.entries(input)) {
    if (!isRecord(inner)) return null;
    const cleanInner: Record<string, string | number> = {};
    for (const [innerKey, value] of Object.entries(inner)) {
      if (isFiniteNumber(value)) cleanInner[innerKey] = value;
      else if (str(value, 0, 2000)) cleanInner[innerKey] = value;
      else return null;
    }
    out[key] = cleanInner;
  }
  return out;
}

export function parseChoicePanel(input: unknown): ChoicePanelProps | null {
  if (!isRecord(input)) return null;
  if (!str(input.prompt, 1)) return null;
  if (!Array.isArray(input.options) || input.options.length < 1 || input.options.length > 12) return null;
  if (!input.options.every((option) => str(option, 1))) return null;
  return { prompt: input.prompt, options: [...input.options] };
}

const FORM_FIELD_TYPES: readonly FormFieldType[] = ['text', 'number', 'textarea', 'select', 'checkbox'];

export function parseFormPanel(input: unknown): FormPanelProps | null {
  if (!isRecord(input)) return null;
  if (input.title !== undefined && typeof input.title !== 'string') return null;
  if (input.submit_label !== undefined && typeof input.submit_label !== 'string') return null;
  if (!Array.isArray(input.fields) || input.fields.length < 1 || input.fields.length > 30) return null;
  const fields: FormPanelProps['fields'] = [];
  for (const raw of input.fields) {
    if (!isRecord(raw)) return null;
    if (!str(raw.name, 1) || !str(raw.label, 1)) return null;
    const type = raw.type === undefined ? 'text' : raw.type;
    if (!FORM_FIELD_TYPES.includes(type as FormFieldType)) return null;
    if (raw.options !== undefined && !strArray(raw.options)) return null;
    if (raw.required !== undefined && typeof raw.required !== 'boolean') return null;
    const field: FormPanelProps['fields'][number] = {
      name: raw.name,
      label: raw.label,
      type: type as FormFieldType,
    };
    if (raw.options !== undefined) field.options = [...(raw.options as string[])];
    if (raw.required !== undefined) field.required = raw.required;
    fields.push(field);
  }
  const out: FormPanelProps = { fields };
  if (input.title !== undefined) out.title = input.title as string;
  if (input.submit_label !== undefined) out.submit_label = input.submit_label as string;
  return out;
}

export function parseTablePanel(input: unknown): TablePanelProps | null {
  if (!isRecord(input)) return null;
  if (input.title !== undefined && typeof input.title !== 'string') return null;
  if (!strArray(input.columns, 1)) return null;
  if (!Array.isArray(input.rows)) return null;
  const rows: Array<Array<string | number | null>> = [];
  for (const row of input.rows) {
    if (!Array.isArray(row)) return null;
    if (!row.every((cell) => typeof cell === 'string' || isFiniteNumber(cell) || cell === null)) return null;
    rows.push([...row]);
  }
  const out: TablePanelProps = {
    columns: [...(input.columns as string[])],
    rows,
  };
  if (input.title !== undefined) out.title = input.title as string;
  return out;
}

export function parsePagePanel(input: unknown): PagePanelProps | null {
  if (!isRecord(input)) return null;
  if (!str(input.artifact_id, 1) || !str(input.sha256, 1) || !str(input.title, 1)) return null;
  return {
    artifact_id: input.artifact_id,
    sha256: input.sha256,
    title: input.title,
  };
}

export function parseQuestionItems(input: unknown): QuestionItem[] | null {
  if (!Array.isArray(input) || input.length < 1 || input.length > 3) return null;
  const items: QuestionItem[] = [];
  for (const raw of input) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.prompt !== 'string') return null;
    items.push({ id: raw.id, prompt: raw.prompt });
  }
  return items;
}

export function parseQuestionResult(input: unknown): { answers: Record<string, string> } | null {
  if (!isRecord(input) || !isRecord(input.answers)) return null;
  const answers: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.answers)) {
    if (typeof value !== 'string') return null;
    answers[key] = value;
  }
  return { answers };
}
