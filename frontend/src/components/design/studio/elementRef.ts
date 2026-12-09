const MAX_TEXT = 80;

export function elementPath(el: Element): string {
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node.tagName !== 'BODY' && node.tagName !== 'HTML') {
    const tag = node.tagName.toLowerCase();
    const parent: Element | null = node.parentElement;
    const same = parent ? Array.from(parent.children).filter((child) => child.tagName === node?.tagName) : [];
    parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
    node = parent;
  }
  return parts.join(' > ') || 'body';
}

export function elementLabel(el: Element): string {
  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const short = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
  return `<${el.tagName.toLowerCase()}>${short ? ` «${short}»` : ''}`;
}

export function commentMessage(board: string, path: string, label: string, comment: string): string {
  return `Comentario sobre el artboard ${board}, elemento \`${path}\` (${label}):\n\n${comment.trim()}`;
}
