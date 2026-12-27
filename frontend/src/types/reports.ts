export type CheckState = 'normal' | 'critico' | 'unchecked';
export type ReportStatus = 'draft' | 'completed';
export type ReservoirType = typeof RESERVOIR_TYPES[number];

export const RESERVOIR_TYPES = [
  'ELEVADO',
  'ENTERRADO',
  'SEMIENTERRADO',
  'APOYADO',
  'CISTERNA',
] as const;
