const CSP =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; img-src data: blob:; font-src data: https://fonts.gstatic.com; script-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'\">";
const BASE =
  'html,body{margin:0;height:100%}body{display:block;background:#fff;color:#111;font:16px/1.4 system-ui,sans-serif;text-align:left;overflow:hidden}';
const HOST = /:host\b/g;
const HOST_IN_FRAME = ':root>body';
const UNSAFE_HEAD = /<\s*(?:meta\b[^>]*http-equiv[^>]*|base\b[^>]*)>/gi;
const SCRIPT = /<\s*script\b[^>]*>[\s\S]*?<\s*\/\s*script\s*>|<\s*script\b[^>]*\/?>/gi;

export const BLANK_BOARD =
  '<div style="padding: 32px; display: flex; flex-direction: column; gap: 12px">\n<h1 style="margin: 0; font-size: 32px">Heading</h1>\n<p style="margin: 0">A line of text.</p>\n</div>\n';

export const HOVER_ATTR = 'data-cv-hover';
export const FLASH_ATTR = 'data-cv-flash';
export const EDITOR_STYLE =
  '[contenteditable]{outline:none}' +
  `[${HOVER_ATTR}]{outline:1px solid rgba(70,120,255,.9)!important;outline-offset:-1px!important}` +
  `[${FLASH_ATTR}]{outline:2px solid rgba(124,92,255,.95)!important;outline-offset:1px!important;animation:cv-flash 1.6s ease-out forwards}` +
  '@keyframes cv-flash{0%{outline-color:rgba(124,92,255,.95)}70%{outline-color:rgba(124,92,255,.6)}100%{outline-color:rgba(124,92,255,0)}}' +
  '@media (prefers-reduced-motion:reduce){[data-cv-flash]{animation:none}}';
export const HINT_STYLE =
  'html.cv-hint a[href]{outline:2px solid rgba(70,120,255,.85);outline-offset:2px;border-radius:2px}';

export function frameDocument(fragment: string, extraStyle = ''): string {
  const body = fragment.replace(SCRIPT, '').replace(UNSAFE_HEAD, '').replace(HOST, HOST_IN_FRAME);
  return `<!doctype html><html><head><meta charset="utf-8">${CSP}<style data-fixed>${BASE}${extraStyle}</style></head><body>${body}</body></html>`;
}

export function fragmentFromFrame(doc: Document): string {
  const template = doc.createElement('template');
  template.innerHTML = doc.body.innerHTML;
  template.content.querySelectorAll('[data-fixed]').forEach((node) => node.remove());
  template.content.querySelectorAll('[contenteditable]').forEach((node) => node.removeAttribute('contenteditable'));
  template.content.querySelectorAll(`[${HOVER_ATTR}], [${FLASH_ATTR}]`).forEach((node) => {
    node.removeAttribute(HOVER_ATTR);
    node.removeAttribute(FLASH_ATTR);
  });
  template.content.querySelectorAll('style').forEach((node) => {
    node.textContent = (node.textContent ?? '').split(HOST_IN_FRAME).join(':host');
  });
  return template.innerHTML;
}

export function boardStem(name: string): string {
  return name.replace(/(\.dc)?\.html$/, '');
}

export const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & Record<string, unknown> = {},
  ...kids: Array<Node | string | null | undefined | false | Array<Node | string | null | undefined | false>>
): HTMLElementTagNameMap[K] => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.flat().filter((kid): kid is Node | string => kid != null && kid !== false));
  return node;
};
