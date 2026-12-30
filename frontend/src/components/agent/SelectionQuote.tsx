import { useContext, useEffect, useRef, useState } from 'react';
import { Quote } from 'lucide-react';
import { MessageReplyContext, selectedExcerpt } from './messageReply';
import Button from '../ui/Button';

function currentSelection(root: Element) {
  const selection = document.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const node = common instanceof Element ? common : common.parentElement;
  if (
    !node ||
    !root.contains(node) ||
    !node.closest('.agent-message-answer, table, .agent-panel__table, [data-quote-preview]')
  )
    return;
  const text = selectedExcerpt(range);
  if (!text) return;
  const rect = range.getBoundingClientRect?.() ?? node.getBoundingClientRect();
  const top = rect.top >= 44 ? rect.top - 40 : Math.min(rect.bottom + 6, window.innerHeight - 40);
  const left = Math.max(8, Math.min(rect.left + rect.width / 2 - 42, window.innerWidth - 96));
  return { text, top, left, preview: !!node.closest('[data-quote-preview]') };
}

export default function SelectionQuote({ onQuoted }: { onQuoted?: () => void }) {
  const reply = useContext(MessageReplyContext);
  const marker = useRef<HTMLSpanElement>(null);
  const [selection, setSelection] = useState<ReturnType<typeof currentSelection>>();
  useEffect(() => {
    const root = marker.current?.parentElement;
    if (!root || !reply) return;
    const update = () => setSelection(currentSelection(root));
    const dismiss = () => setSelection(undefined);
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss();
    };
    document.addEventListener('selectionchange', update);
    document.addEventListener('keydown', key);
    document.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('selectionchange', update);
      document.removeEventListener('keydown', key);
      document.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [reply]);
  if (!reply) return null;
  return (
    <>
      <span hidden ref={marker} />
      {selection && (
        <Button
          size="sm"
          className="fixed z-menu-raised shadow-md"
          style={{ left: selection.left, top: selection.top }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            document.getSelection()?.removeAllRanges();
            setSelection(undefined);
            onQuoted?.();
            reply(selection.text, selection.preview ? 'preview' : 'assistant');
          }}
        >
          <Quote size={14} /> Citar
        </Button>
      )}
    </>
  );
}
