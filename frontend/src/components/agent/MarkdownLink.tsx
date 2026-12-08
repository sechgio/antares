import { useState } from 'react';
import { Globe } from 'lucide-react';

const YOUTUBE_HOSTS = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;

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
  const host = new URL(href).hostname;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" title={href} className="agent-link">
      {YOUTUBE_HOSTS.test(host) ? <YouTubeMark /> : <SiteIcon key={host} host={host} />}
      <span className="agent-link-label">{label}</span>
    </a>
  );
}
