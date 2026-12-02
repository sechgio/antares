import { Globe } from 'lucide-react';

const YOUTUBE_HOSTS = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;

function isYouTube(href: string) {
  try {
    return YOUTUBE_HOSTS.test(new URL(href).hostname);
  } catch {
    return false;
  }
}

function YouTubeMark() {
  return (
    <svg className="agent-link-icon" viewBox="0 0 24 17" width="16" height="11" aria-hidden="true">
      <rect width="24" height="17" rx="4.5" fill="#FF0033" />
      <path d="M9.6 4.9v7.2l6.1-3.6z" fill="#fff" />
    </svg>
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
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" title={href} className="agent-link">
      {isYouTube(href) ? (
        <YouTubeMark />
      ) : (
        <Globe className="agent-link-icon text-[var(--text-muted)]" size={13} aria-hidden="true" />
      )}
      <span className="agent-link-label">{label}</span>
    </a>
  );
}
