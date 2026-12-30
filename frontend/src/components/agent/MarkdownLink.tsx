import { useEffect, useId, useRef, useState } from 'react';
import { Globe } from 'lucide-react';
import LinkPreview from './LinkPreview';

const YOUTUBE_HOSTS = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;
const PREVIEW_DELAY_MS = 120;
let dismissPreview: (() => void) | undefined;

function YouTubeMark() {
  return (
    <svg className="agent-link-icon" viewBox="0 0 24 17" width="16" height="11" aria-hidden="true">
      <rect width="24" height="17" rx="4.5" fill="#FF0033" />
      <path d="M9.6 4.9v7.2l6.1-3.6z" fill="#fff" />
    </svg>
  );
}

function SiteIcon({ host }: { host: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <Globe className="agent-link-icon text-[var(--text-muted)]" size={13} aria-hidden="true" />;
  return (
    <img
      className="agent-link-icon agent-link-favicon"
      src={`https://icons.duckduckgo.com/ip3/${host}.ico`}
      width={14}
      height={14}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

export function bareUrlLabel(href: string) {
  const url = new URL(href);
  const host = url.hostname.replace(/^www\./, '');
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
  const label = host + path;
  return label.length > 48 ? `${label.slice(0, 47)}…` : label;
}

export default function MarkdownLink({ href, label }: { href: string; label: string }) {
  const url = new URL(href);
  const host = url.hostname;
  const icon = YOUTUBE_HOSTS.test(host) ? <YouTubeMark /> : <SiteIcon key={host} host={host} />;
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLAnchorElement | null>(null);
  const [shownUrl, setShownUrl] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const open = shownUrl === href;
  const closeTimer = useRef<number | undefined>(undefined);
  const pointerDown = useRef(false);
  function keepOpen() {
    window.clearTimeout(closeTimer.current);
    setLeaving(false);
  }
  function hide() {
    keepOpen();
    setAnchor(null);
    setShownUrl(null);
  }
  function leave() {
    if (!open) return hide();
    window.clearTimeout(closeTimer.current);
    setLeaving(true);
    closeTimer.current = window.setTimeout(hide, 300);
  }
  useEffect(() => {
    if (!anchor) return;
    const timer = window.setTimeout(() => {
      dismissPreview?.();
      dismissPreview = hide;
      setShownUrl(href);
    }, PREVIEW_DELAY_MS);
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide();
    };
    window.addEventListener('keydown', escape, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      if (dismissPreview === hide) dismissPreview = undefined;
      window.clearTimeout(timer);
      window.clearTimeout(closeTimer.current);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [anchor, href]);
  return (
    <>
      <a href={href} target="_blank" rel="noopener noreferrer" className="agent-link"
        aria-description={url.origin + url.pathname}
        aria-describedby={open ? id : undefined}
        onPointerEnter={event => {
          if (event.pointerType === 'touch' || event.buttons) return;
          keepOpen();
          setAnchor(event.currentTarget);
        }}
        onPointerLeave={leave}
        onPointerDown={() => { pointerDown.current = true; hide(); }}
        onPointerUp={() => { pointerDown.current = false; }}
        onPointerCancel={() => { pointerDown.current = false; }}
        onFocus={event => {
          if (!pointerDown.current) setAnchor(event.currentTarget);
        }}
        onBlur={() => { pointerDown.current = false; hide(); }} onClick={hide}>
        {icon}<span className="agent-link-label">{label}</span>
      </a>
      {anchor && open && <LinkPreview key={href} id={id} anchor={anchor} href={href} label={label} icon={icon}
        leaving={leaving} onPointerEnter={keepOpen} onPointerLeave={leave} onClick={hide} />}
    </>
  );
}
