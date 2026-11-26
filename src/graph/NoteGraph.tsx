import { lazy, Suspense } from 'react';
import type { Note } from '../db/hooks';
import FlowNoteGraph from './FlowNoteGraph';

const ClassicNoteGraph = lazy(() => import('./ClassicNoteGraph'));
export interface NoteGraphProps {
  notes: readonly Note[];
  initialId: string;
  feedId: string | null;
  feedName: string;
  onClose: () => void;
  onOpenNote: (id: string) => void;
}

export default function NoteGraph(props: NoteGraphProps) {
  if (new URLSearchParams(location.search).get('graph-engine') === 'classic') {
    return <Suspense fallback={<div role="status">Открываем первый прототип…</div>}><ClassicNoteGraph {...props} /></Suspense>;
  }
  return <FlowNoteGraph {...props} />;
}
