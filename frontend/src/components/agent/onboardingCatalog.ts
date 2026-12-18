import type { AgentProfile } from '../../api/agentApi';

export type OnboardingJob = { name: string; description: string; starter: string };
export type OnboardingPurpose = {
  id: 'code' | 'docs' | 'research' | 'automate' | 'other';
  label: string;
  description: string;
  apps: string[];
  jobs: OnboardingJob[];
};

export const ONBOARDING_TONE = 'Directo y cercano';
const WORK_MODE = 'actúa dentro del encargo y avisa al terminar; pregunta antes de lo irreversible';

export const ONBOARDING_PURPOSES: OnboardingPurpose[] = [
  {
    id: 'code',
    label: 'Programar y desplegar proyectos',
    description: 'Escribe y revisa código, ejecuta las pruebas y publica los cambios.',
    apps: ['github', 'gitlab', 'vercel'],
    jobs: [
      {
        name: 'Revisor de código',
        description: 'Revisa los cambios, señala errores y propone correcciones concretas.',
        starter: 'Revisa los cambios de mi rama actual.',
      },
      {
        name: 'Reproductor de errores',
        description: 'Reproduce un fallo, encuentra la causa y entrega los pasos y una corrección.',
        starter: 'Reproduce este error y encuentra la causa:',
      },
      {
        name: 'Responsable de despliegues',
        description: 'Ejecuta las pruebas, publica los cambios y resume qué salió bien o mal.',
        starter: 'Ejecuta las pruebas y prepara el despliegue.',
      },
      {
        name: 'Creador de prototipos',
        description: 'Convierte una idea en un prototipo funcional que puedes probar.',
        starter: 'Haz un prototipo de esta idea:',
      },
    ],
  },
  {
    id: 'docs',
    label: 'Organizar archivos y documentos',
    description: 'Ordena carpetas y genera documentos a partir de tus datos.',
    apps: ['google', 'microsoft', 'dropbox'],
    jobs: [
      {
        name: 'Ordenador de carpetas',
        description: 'Ordena y renombra archivos con un criterio que acuerdas una sola vez.',
        starter: 'Ordena la carpeta que te voy a indicar.',
      },
      {
        name: 'Redactor de documentos',
        description: 'Genera informes y documentos a partir de tus hojas y notas.',
        starter: 'Prepara un documento a partir de estos datos.',
      },
      {
        name: 'Revisor de informes',
        description: 'Revisa cifras, fuentes y coherencia antes de entregar un informe.',
        starter: 'Revisa el informe que te voy a adjuntar.',
      },
      {
        name: 'Redactor de procedimientos',
        description: 'Convierte notas de trabajo en pasos que otra persona pueda repetir.',
        starter: 'Convierte estas notas en un procedimiento.',
      },
    ],
  },
  {
    id: 'research',
    label: 'Investigar y resumir información',
    description: 'Busca en la web y en tus archivos y entrega un resumen con fuentes.',
    apps: ['google', 'notion'],
    jobs: [
      {
        name: 'Investigador de fuentes',
        description: 'Contrasta referencias y documenta la evidencia de cada hallazgo.',
        starter: 'Investiga la siguiente pregunta con fuentes:',
      },
      {
        name: 'Redactor de informes diarios',
        description: 'Entrega un resumen breve solo con las novedades que te importan.',
        starter: 'Prepárame el resumen de hoy sobre:',
      },
      {
        name: 'Analista de datos',
        description: 'Detecta anomalías y explica qué muestran las hojas de cálculo.',
        starter: 'Explora los datos que te voy a adjuntar.',
      },
      {
        name: 'Analista de competencia',
        description: 'Sigue lo que publican otros y marca lo que cambia para ti.',
        starter: 'Revisa las novedades de estos competidores:',
      },
    ],
  },
  {
    id: 'automate',
    label: 'Automatizar tareas repetitivas',
    description: 'Convierte una tarea que repites en una rutina programada.',
    apps: ['google', 'microsoft', 'slack'],
    jobs: [
      {
        name: 'Gestor de bandeja de entrada',
        description: 'Clasifica el correo, destaca lo urgente y redacta respuestas para que las apruebes.',
        starter: 'Revisa mi bandeja de entrada y dime qué es urgente.',
      },
      {
        name: 'Coordinador de calendario',
        description: 'Propone horarios, prepara las reuniones y da seguimiento a lo pendiente.',
        starter: 'Revisa mi calendario de esta semana.',
      },
      {
        name: 'Asistente de rutinas',
        description: 'Convierte una tarea que repites en una rutina programada y te avisa del resultado.',
        starter: 'Quiero automatizar esta tarea que repito:',
      },
      {
        name: 'Redactor del resumen semanal',
        description: 'Reúne lo que pasó en la semana y redacta el resumen para que lo revises.',
        starter: 'Prepara el resumen de esta semana.',
      },
    ],
  },
  {
    id: 'other',
    label: 'Otra cosa',
    description: 'Cuéntame la tarea en una frase.',
    apps: [],
    jobs: [],
  },
];

export function profileNeedsOnboarding(profile: AgentProfile | null): profile is AgentProfile {
  return Boolean(profile && !profile.instructions && !(profile.onboarded_at && profile.identity && profile.user));
}

function languageLabel(locale: string) {
  try {
    const name = new Intl.DisplayNames([locale], { type: 'language' }).of(locale.split('-')[0]);
    return name ? name.charAt(0).toUpperCase() + name.slice(1) : locale;
  } catch {
    return locale;
  }
}

function systemTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    console.warn('No se pudo detectar la zona horaria del equipo.');
    return '';
  }
}

export function onboardingUserMarkdown(
  purpose: string,
  locale = navigator.language || 'es',
  timeZone = systemTimeZone(),
) {
  return [
    `- Idioma: ${languageLabel(locale)}`,
    ...(timeZone ? [`- Zona horaria: ${timeZone}`] : []),
    `- Propósito: ${purpose}`,
    `- Forma de trabajo: ${WORK_MODE}`,
  ].join('\n');
}
