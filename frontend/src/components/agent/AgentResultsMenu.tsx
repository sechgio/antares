import { Workflow } from 'lucide-react';
import Button from '../ui/Button';

export default function AgentResultsMenu({ open }: { open: () => void }) {
  return (
    <Button variant="ghost" size="sm" className="grow" aria-haspopup="dialog" onClick={open}>
      <Workflow size={16} aria-hidden="true" /> Flujos
    </Button>
  );
}
