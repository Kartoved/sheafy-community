import { layoutBranch } from './flowLayout';
import type { CardSize } from './flowLayout';
import type { BranchGraph } from './branchGraph';

self.onmessage = (event: MessageEvent<{ graph: BranchGraph; focusId: string; sizes?: Record<string, CardSize> }>) => {
  try {
    self.postMessage({ positions: layoutBranch(event.data.graph, event.data.focusId, event.data.sizes) });
  } catch {
    self.postMessage({ error: 'Не удалось расположить шифы. Попробуй открыть карту снова.' });
  }
};
