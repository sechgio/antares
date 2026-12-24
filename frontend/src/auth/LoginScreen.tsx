import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from '../i18n';
import { motion } from '../lib/motion';
import {
  AlertCircle,
  ArrowRight,
  Eye,
  EyeOff,
  Loader2,
  LockKeyhole,
  Mail,
} from 'lucide-react';
import { useAuth } from './AuthContext';
import AntaresScene from './AntaresScene';
import './login.css';
import Button from '@/components/ui/Button';

type AppearanceMode = 'dark' | 'light';
const HC_LOGIN_APPEARANCE_KEY = 'hc_login_appearance_mode';
const MOTION_EASE = [0.16, 1, 0.3, 1] as const;

function useReducedMotion() {
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updatePreference = (event: MediaQueryListEvent | MediaQueryList) => setReducedMotion(event.matches);
    updatePreference(query);
    query.addEventListener('change', updatePreference);
    return () => query.removeEventListener('change', updatePreference);
  }, []);

  return reducedMotion;
}

function parseAppearanceMode(stored: string | null): AppearanceMode | null {
  if (stored === null) return 'light';
  if (stored === 'dark' || stored === 'light') return stored;
  return null;
}

function readInitialAppearanceMode(): AppearanceMode | null {
  if (typeof window === 'undefined') return 'light';
  try {
    return parseAppearanceMode(window.localStorage.getItem(HC_LOGIN_APPEARANCE_KEY));
  } catch {
    console.error('No se pudo acceder al tema de inicio de sesión.');
  }
  return null;
}

function applyAppearanceMode(mode: AppearanceMode) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.themeMode = mode;
  root.classList.toggle('theme-light', mode === 'light');
  root.classList.toggle('theme-dark', mode === 'dark');
}

const HC_THEME_MODE_KEY = 'hc_theme_mode';

function restoreAppThemeMode() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  try {
    const mode = window.localStorage.getItem(HC_THEME_MODE_KEY);
    if (mode !== 'light' && mode !== 'dark') return;
    const root = document.documentElement;
    root.dataset.themeMode = mode;
    root.classList.toggle('theme-light', mode === 'light');
    root.classList.toggle('theme-dark', mode === 'dark');
  } catch {
    console.error('No se pudo restaurar el tema de la aplicación.');
  }
}

const fadeUp = (y: number, delay: number, duration: number) => ({
  initial: { opacity: 0, y },
  animate: { opacity: 1, y: 0 },
  transition: { duration, delay, ease: MOTION_EASE },
});

const videoEnter = {
  initial: { opacity: 0, scale: 1.05 },
  animate: { opacity: 1, scale: 1 },
  transition: { duration: 1.8, ease: MOTION_EASE },
};

function useLoginAppearance() {
  const [initialMode] = useState(readInitialAppearanceMode);
  const [appearanceMode, setAppearanceMode] = useState<AppearanceMode>(initialMode ?? 'light');
  const [themeError, setThemeError] = useState(initialMode ? null : 'No se pudo leer el tema de inicio de sesión.');

  function chooseAppearance(mode: AppearanceMode) {
    setAppearanceMode(mode);
    try {
      window.localStorage.setItem(HC_LOGIN_APPEARANCE_KEY, mode);
      setThemeError(null);
    } catch {
      setThemeError('No se pudo guardar el tema de inicio de sesión.');
    }
  }

  useEffect(() => {
    applyAppearanceMode(appearanceMode);
  }, [appearanceMode]);

  useEffect(() => {
    return () => {
      restoreAppThemeMode();
    };
  }, []);

  return { appearanceMode, chooseAppearance, themeError };
}

function useLoginField(id: string, minLength: number, message: string) {
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [invalid, setInvalid] = useState(false);
  const errorId = invalid ? id + '-error' : undefined;

  function validate() {
    const valid = ref.current?.validity.valid && value.length >= minLength;
    setInvalid(!valid);
    if (!valid) ref.current?.focus();
    return valid;
  }

  function onChange(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.target;
    setValue(input.value);
    if (invalid && input.validity.valid && input.value.length >= minLength) setInvalid(false);
  }

  return {
    validate,
    error: invalid && <span role="alert" id={errorId}>{message}</span>,
    props: { id, ref, value, onChange, minLength, required: true, 'aria-invalid': invalid || undefined, 'aria-describedby': errorId },
  };
}

export default function LoginScreen() {
  const { t } = useTranslation();
  const { signIn, error, loading } = useAuth();
  const email = useLoginField('login-email', 1, t('auth.errorEmail'));
  const password = useLoginField('login-password', 6, t('auth.errorShortPassword'));
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const busy = loading || submitting;
  const [localError, setLocalError] = useState<string | null>(null);
  const { appearanceMode, chooseAppearance, themeError } = useLoginAppearance();
  const reducedMotion = useReducedMotion();
  const displayError = [localError, error, themeError].find(Boolean);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setLocalError(null);
    if (!email.validate() || !password.validate()) return;
    setSubmitting(true);
    try {
      const result = await signIn(email.props.value, password.props.value);
      setLocalError(result.error);
    } catch {
      setLocalError(t('auth.errorSignIn'));
    } finally {
      setSubmitting(false);
    }
  };

  const animate = <P,>(props: P) =>
    reducedMotion ? ({ initial: false } as const) : props;

  return (
    <div data-testid="login-screen" className="at-login">
      <motion.div className="at-login__video" aria-hidden="true" {...animate(videoEnter)}>
        <AntaresScene reducedMotion={reducedMotion} />
      </motion.div>

      <motion.nav className="at-nav" {...animate(fadeUp(-16, 0, 0.8))}>
        <div className="at-nav__left">
          <div className="at-nav__brand">
            <svg className="at-nav__brand-mark" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect x="5" y="5" width="11" height="11" rx="3" fill="currentColor" transform="rotate(-35 10.5 10.5)" />
              <rect x="8" y="8" width="11" height="11" rx="3" fill="currentColor" transform="rotate(-35 13.5 13.5)" />
            </svg>
            <span className="at-nav__brand-name">Antares</span>
          </div>
        </div>

        <div className="at-nav__right">
          <div className="at-mode-toggle" role="group" aria-label={t('auth.appearanceLabel')}>
            <Button variant="none" size="none"
              aria-pressed={appearanceMode === 'dark'}
              onClick={() => chooseAppearance('dark')}
            >
              {t('auth.modeDark')}
            </Button>
            <Button variant="none" size="none"
              aria-pressed={appearanceMode === 'light'}
              onClick={() => chooseAppearance('light')}
            >
              {t('auth.modeLight')}
            </Button>
          </div>

        </div>
      </motion.nav>

      <main className="at-access">
        <motion.div className="at-access__card" {...animate(fadeUp(20, 0.8, 0.8))}>
          <div className="at-access__header">
            <h1 className="at-access__title">{t('auth.signInTitle')}</h1>
            <p className="at-access__subtitle">{t('auth.continueMessage')}</p>
          </div>

          <form onSubmit={handleSubmit} className="at-form" noValidate>
            {displayError && (
              <div role="alert" className="at-form__error">
                <AlertCircle size={16} aria-hidden="true" />
                <span>{displayError}</span>
              </div>
            )}

            <div className="at-field">
              <label htmlFor="login-email">{t('auth.email')}</label>
              <div className="at-field__control">
                <Mail size={16} aria-hidden="true" />
                <input
                  {...email.props}
                  type="email"
                  autoComplete="email"
                  placeholder={t('auth.emailPlaceholder')}
                />
              </div>
              {email.error}
            </div>

            <div className="at-field">
              <label htmlFor="login-password">{t('auth.password')}</label>
              <div className="at-field__control">
                <LockKeyhole size={16} aria-hidden="true" />
                <input
                  {...password.props}
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder={t('auth.passwordPlaceholder')}
                />
                <Button variant="none" size="none"
                  className="at-field__reveal"
                  onClick={() => setShowPassword((current) => !current)}
                  aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </Button>
              </div>
              {password.error}
            </div>

            <Button variant="none" size="none" type="submit" className="at-submit" pending={busy}>
              <span>{t('auth.signIn')}</span>
              <span className="at-submit__icon" aria-hidden="true">
                {busy ? <Loader2 size={16} className="at-spinner" /> : <ArrowRight size={16} />}
              </span>
            </Button>
          </form>
        </motion.div>
      </main>

      <motion.footer className="at-login__footer" {...animate(fadeUp(20, 0.5, 1))}>
        <div className="at-login__footer-left">
          <motion.h2 className="at-login__footer-heading" {...animate(fadeUp(20, 0.8, 0.8))}>
            One Day-&gt;
          </motion.h2>
        </div>
      </motion.footer>
    </div>
  );
}
