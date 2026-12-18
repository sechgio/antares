import { t } from '../../../i18n';
import '../../../auth/login.css';

const line = 'h-[1lh] animate-pulse rounded bg-[var(--at-pill-bg)]';

export default function EspaciosAuthSkeleton() {
  return (
    <div className="at-login loading-reveal" aria-busy="true" aria-label="Cargando sesión">
      <div className="at-nav" aria-hidden="true">
        <div className="at-nav__brand">
          <div className="at-nav__brand-mark rounded bg-[var(--at-pill-bg)]" />
          <span className="at-nav__brand-name"><span className={`${line} w-14`} /></span>
        </div>
        <div className="at-mode-toggle">
          <div className="w-[120px] py-[5px] text-xs"><div className={line} /></div>
        </div>
      </div>
      <div className="at-access" aria-hidden="true">
        <div className="at-access__card">
          <div className="at-access__header">
            <div className="at-access__title"><div className={`${line} mx-auto w-1/2`} /></div>
            <div className="at-access__subtitle">
              <span className="inline-block animate-pulse rounded bg-[var(--at-pill-bg)] text-transparent">{t('auth.continueMessage')}</span>
            </div>
          </div>
          <div className="at-form">
            {['w-32', 'w-20'].map((width) => (
              <div className="at-field" key={width}>
                <div className={`${line} ${width} text-sm leading-normal`} />
                <div className="at-field__control animate-pulse" />
              </div>
            ))}
            <div className="at-submit animate-pulse opacity-20" />
          </div>
        </div>
      </div>
      <div className="at-login__footer" aria-hidden="true">
        <div className="at-login__footer-heading"><div className={`${line} w-[5em]`} /></div>
      </div>
    </div>
  );
}
