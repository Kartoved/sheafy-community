import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SmartEdgeProvider, createSmartEdge, type SmartEdgeMetrics } from '@tisoap/react-flow-smart-edge';
import {
  ReactFlow, ReactFlowProvider, Background, BackgroundVariant, Handle, Position,
  applyNodeChanges, useReactFlow, useStore, MarkerType,
  type Node, type NodeProps, type NodeChange, type Edge, type OnMove,
} from '@xyflow/react';
import { ArrowLeft, ArrowUpRight, Focus, GitBranch, GripHorizontal, Link2, Maximize2, Minus, Plus, X } from 'lucide-react';
import type { Note } from '../db/hooks';
import { TiptapRender } from '../editor/TiptapViewer';
import { cardsOverlap } from './collision';
import { GridCardDrag, CARD_GRID } from './GridCardDrag';
import { GraphReadability } from './GraphReadability';
import { useGraphGestures } from './useGraphGestures';
import { buildGraphIndex, cardContent, type GraphIndex, type Relation } from './model';
import { branchGraph } from './branchGraph';
import type { LayoutPosition, CardSize } from './flowLayout';
import type { NoteGraphProps } from './NoteGraph';
import '@xyflow/react/dist/style.css';
import './graph.css';
import './flowGraph.css';

type CardData = {
  note: Note; center: boolean; relations: Relation[]; expanded: boolean;
  branchRole?: 'parent' | 'child' | 'descendant';
  onFocus: (id: string) => void; onOpen: (id: string) => void; onExpand: (id: string) => void;
  onMeasure: (id: string, expanded: boolean, center: boolean, size: CardSize) => void;
};
type CardNode = Node<CardData, 'shif'>;
const LABELS: Record<Relation, string> = { parent: 'Родитель', child: 'Продолжение ветки', incoming: 'Ссылается сюда', outgoing: 'Ссылка из шифа' };
const duration = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 220;
const sizeKey = (id: string, expanded: boolean, center: boolean) => `${id}:${expanded}:${center}`;
function estimateSize(_note: Note, expanded: boolean, center: boolean): CardSize {
  // Reserve the full CSS height until this exact card/mode has been measured.
  // Full text also needs space for its header, actions and the collapse button.
  return { width: center ? 360 : 320, height: expanded ? 780 : 360 };
}

const ShifNode = memo(function ShifNode({ data }: NodeProps<CardNode>) {
  const { note, center, expanded } = data;
  const content = useMemo(() => cardContent(note.content, expanded), [note.content, expanded]);
  const [overflow, setOverflow] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => {
      setOverflow(el.scrollHeight > el.clientHeight + 2);
      if (article.current) data.onMeasure(note.id, expanded, center, { width: article.current.offsetWidth, height: article.current.offsetHeight });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (article.current) observer.observe(article.current);
    return () => observer.disconnect();
  }, [content.ast, note.id, expanded, center, data.onMeasure]);
  const roleLabel = { parent: '← Родитель', child: 'Дочерний шиф →', descendant: 'Продолжение ветки →' };
  return <article ref={article} className={`ng-card${center ? ' ng-card-center' : ''}`} data-graph-id={note.id} data-graph-role={center ? 'focus' : data.branchRole || 'link'}>
    {[Position.Left, Position.Right, Position.Top, Position.Bottom].map(side => <Handle key={`t-${side}`} id={`t-${side}`} type="target" position={side} isConnectable={false} />)}
    <div className="ng-node-handle ng-card-label nopan" title={center ? 'Выбранный шиф' : 'Потяни контур на свободное место · шаг 40 px'}>
      {center ? <><Focus size={13} /> Выбранный шиф</> : data.branchRole ? roleLabel[data.branchRole] : data.relations.map(r => LABELS[r]).join(' · ')}
      <GripHorizontal size={14} className="ng-grip" />
    </div>
    <div ref={body} className={`ng-content nodrag nopan${expanded ? ' ng-content-full' : ''}`} tabIndex={expanded && overflow ? 0 : undefined}>
      {note.content ? <TiptapRender astString={content.ast} /> : <p className="ng-muted">Пустой шиф</p>}
    </div>
    {(expanded || overflow || content.truncated) && <button className="ng-read-more nodrag" onClick={() => data.onExpand(note.id)}>{expanded ? 'Свернуть текст' : 'Читать целиком'}</button>}
    {expanded && overflow && <div className="ng-scroll-hint">Alt + колесо — прокрутить текст</div>}
    <footer className="ng-card-actions nodrag">
      {!center && <button onClick={() => data.onFocus(note.id)}><Focus size={13} /> В центр</button>}
      <button onClick={() => data.onOpen(note.id)}><ArrowUpRight size={13} /> Открыть шиф</button>
    </footer>
    {[Position.Left, Position.Right, Position.Top, Position.Bottom].map(side => <Handle key={`s-${side}`} id={`s-${side}`} type="source" position={side} isConnectable={false} />)}
  </article>;
});
const nodeTypes = { shif: ShifNode };
const edgeTypes = { routed: createSmartEdge('smoothstep', { nodePadding: 12, gridRatio: 5, borderRadius: 6, fallback: () => null }) };
const routingOptions = { preset: 'smoothstep' as const, routeOnlyWhenBlocked: false, routeWhileDragging: false, nodePadding: 12, gridRatio: 5, debounceMs: 24, borderRadius: 6 };
// No mouse buttons pan natively; touch gestures still work. Space uses pointer capture.
const touchPanButtons: number[] = [];

/** Only this small component subscribes to zoom, not every text card. */
function ZoomControls({ focusId, onOverview, onReading, onZoom, onCenter }: { focusId: string; onOverview: () => void; onReading: () => void; onZoom: (zoom: number) => void; onCenter: () => void }) {
  const zoom = useStore(s => s.transform[2]);
  const flow = useReactFlow<CardNode>();
  return <div className="ng-zoom">
    <button aria-label="Уменьшить карту" onClick={() => { onReading(); onZoom(zoom / 1.2); }}><Minus size={15} /></button>
    <span>{Math.round(zoom * 100)}%</span>
    <button aria-label="Увеличить карту" onClick={() => { onReading(); onZoom(zoom * 1.2); }}><Plus size={15} /></button>
    <button aria-label="К выбранному шифу" onClick={() => { onReading(); onCenter(); onZoom(1); }}><Focus size={16} /></button>
    <button aria-label="Показать всю ветку" onClick={() => {
      const nodes = flow.getNodes(), center = flow.getNode(focusId);
      const canvas = document.querySelector('.ng-flow-canvas');
      if (!center || !canvas) return;
      onOverview();
      const centerSize = center.measured?.height ? { width: center.measured.width || 360, height: center.measured.height } : estimateSize(center.data.note, center.data.expanded, true);
      const cx = center.position.x + centerSize.width / 2, cy = center.position.y + centerSize.height / 2;
      let halfWidth = centerSize.width / 2, halfHeight = centerSize.height / 2;
      for (const node of nodes) {
        const size = node.measured?.height ? { width: node.measured.width || 320, height: node.measured.height } : estimateSize(node.data.note, node.data.expanded, node.data.center);
        halfWidth = Math.max(halfWidth, Math.abs(node.position.x - cx), Math.abs(node.position.x + size.width - cx));
        halfHeight = Math.max(halfHeight, Math.abs(node.position.y - cy), Math.abs(node.position.y + size.height - cy));
      }
      onZoom(Math.max(.02, Math.min(1, (canvas.clientWidth - 70) / (halfWidth * 2), (canvas.clientHeight - 70) / (halfHeight * 2))));
    }}><Maximize2 size={16} /></button>
  </div>;
}

function FlowGraph({ notes, initialId, feedId, feedName, onClose, onOpenNote }: NoteGraphProps) {
  const [index, setIndex] = useState<GraphIndex | null>(null);
  const [error, setError] = useState('');
  const [path, setPath] = useState([initialId]);
  const focusId = path[path.length - 1];
  const [branches, setBranches] = useState(true);
  const [links, setLinks] = useState(true);
  const [nodes, setNodes] = useState<CardNode[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [layoutBusy, setLayoutBusy] = useState(true);
  const [layoutRevision, setLayoutRevision] = useState(0);
  const lastCentered = useRef<string | null>(null);
  const overviewMode = useRef(false);
  const markReading = useCallback(() => { overviewMode.current = false; }, []);
  const [zoom, setZoom] = useState(.75);
  const zoomValue = useRef(.75);
  const zoomFrame = useRef(0);
  const setCameraZoom = useCallback((target: number, animate = true) => {
    cancelAnimationFrame(zoomFrame.current);
    const clamped = Math.max(.02, Math.min(1.5, target));
    const from = zoomValue.current, started = performance.now(), ms = animate ? duration() : 0;
    const tick = (time: number) => {
      const progress = ms ? Math.min(1, (time - started) / ms) : 1;
      const next = from + (clamped - from) * (1 - (1 - progress) ** 3);
      zoomValue.current = next; setZoom(next);
      if (progress < 1) zoomFrame.current = requestAnimationFrame(tick);
    };
    if (ms) zoomFrame.current = requestAnimationFrame(tick); else tick(started);
  }, []);
  useEffect(() => () => cancelAnimationFrame(zoomFrame.current), []);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const canvasRef = useRef<HTMLDivElement>(null);
  const manualGesture = useCallback(() => { overviewMode.current = false; cancelAnimationFrame(zoomFrame.current); }, []);
  const gestures = useGraphGestures(canvasRef, manualGesture);
  const { pan, resetPan, setPanOffset } = gestures;
  const markOverview = useCallback(() => { overviewMode.current = true; resetPan(); }, [resetPan]);
  const measuredSizes = useRef(new Map<string, CardSize>());
  const measureTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [notice, setNotice] = useState('');
  const expanded = useRef(new Set([initialId]));
  const dialog = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const latestClose = useRef(onClose);
  latestClose.current = onClose;
  const openCallback = useRef(onOpenNote);
  openCallback.current = onOpenNote;
  const flow = useReactFlow<CardNode>();
  const routingNodes = useMemo(() => nodes.map(node => ({ ...node, measured: node.measured?.height ? node.measured : measuredSizes.current.get(sizeKey(node.id, node.data.expanded, node.data.center)) || estimateSize(node.data.note, node.data.expanded, node.data.center) })), [nodes]);
  const onRoutingMetrics = useCallback((metrics: SmartEdgeMetrics) => {
    canvasRef.current?.setAttribute('data-routing-thread', metrics.executedOn);
  }, []);
  const selectedNode = nodes.find(node => node.id === focusId);
  const selectedSize = selectedNode?.measured?.height ? { width: selectedNode.measured.width || 360, height: selectedNode.measured.height } : selectedNode ? estimateSize(selectedNode.data.note, selectedNode.data.expanded, true) : { width: 360, height: 380 };
  const viewport = useMemo(() => ({
    x: canvasSize.width / 2 - ((selectedNode?.position.x || 0) + selectedSize.width / 2) * zoom + pan.x,
    y: canvasSize.height / 2 - ((selectedNode?.position.y || 0) + selectedSize.height / 2) * zoom + pan.y,
    zoom,
  }), [canvasSize.width, canvasSize.height, selectedNode?.position.x, selectedNode?.position.y, selectedSize.width, selectedSize.height, zoom, pan.x, pan.y]);
  const cameraBase = useRef({ x: viewport.x - pan.x, y: viewport.y - pan.y });
  cameraBase.current = { x: viewport.x - pan.x, y: viewport.y - pan.y };
  const onCanvasMove = useCallback<OnMove>((event, next) => {
    if (event && 'touches' in event && event.touches.length === 1) {
      overviewMode.current = false;
      setPanOffset({ x: next.x - cameraBase.current.x, y: next.y - cameraBase.current.y });
    }
  }, [setPanOffset]);
  const onViewportChange = useCallback((next: { zoom: number }) => {
    if (Math.abs(next.zoom - zoomValue.current) < .000001) return;
    cancelAnimationFrame(zoomFrame.current);
    zoomValue.current = next.zoom; setZoom(next.zoom);
  }, []);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => setCanvasSize({ width: canvas.clientWidth, height: canvas.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);
  const measureCard = useCallback((id: string, expanded: boolean, center: boolean, size: CardSize) => {
    if (!size.width || !size.height) return;
    const key = sizeKey(id, expanded, center), previous = measuredSizes.current.get(key);
    if (previous && Math.abs(previous.width - size.width) < 3 && Math.abs(previous.height - size.height) < 3) return;
    measuredSizes.current.set(key, size);
    if (measureTimer.current) clearTimeout(measureTimer.current);
    measureTimer.current = setTimeout(() => setLayoutRevision(v => v + 1), 90);
  }, []);
  useEffect(() => () => { if (measureTimer.current) clearTimeout(measureTimer.current); }, []);

  useEffect(() => {
    const controller = new AbortController();
    buildGraphIndex(notes, feedId, controller.signal).then(setIndex).catch(() => {
      if (!controller.signal.aborted) setError('Не удалось собрать связи. Закрой карту и попробуй снова.');
    });
    return () => controller.abort();
  }, [notes, feedId]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const root = document.getElementById('root');
    const wasInert = root?.inert;
    if (root) root.inert = true;
    closeButton.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); latestClose.current(); return; }
      if (e.key === 'Tab') {
        const items = [...(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex="0"]') || [])];
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
        if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      }
      // React Flow handles its own node shortcuts. Block the feed's document hotkeys.
      if (!((e.target as HTMLElement)?.closest('.react-flow'))) e.stopImmediatePropagation();
    };
    const stopFeedShortcuts = (e: KeyboardEvent) => e.stopPropagation();
    document.addEventListener('keydown', key, true);
    document.addEventListener('keydown', stopFeedShortcuts);
    return () => {
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('keydown', stopFeedShortcuts);
      if (root) root.inert = wasInert ?? false;
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  const graph = useMemo(() => index ? branchGraph(index, focusId, branches, links) : { nodes: [], edges: [] }, [index, focusId, branches, links]);
  const focus = useCallback((id: string) => {
    if (!index?.notes.has(id)) { setNotice('Этот шиф недоступен в текущем потоке.'); return; }
    expanded.current.add(id);
    overviewMode.current = false;
    resetPan();
    setNotice('');
    setPath(p => p[p.length - 1] === id ? p : [...p.slice(-49), id]);
  }, [index, resetPan]);
  const open = useCallback((id: string) => openCallback.current(id), []);
  const toggleExpand = useCallback((id: string) => {
    if (expanded.current.has(id)) expanded.current.delete(id); else expanded.current.add(id);
    // Text and collision-free positions are committed together after layout.
    setLayoutRevision(v => v + 1);
  }, []);

  useEffect(() => {
    if (!index || !graph.nodes.length) { setNodes([]); setEdges([]); setLayoutBusy(false); return; }
    setLayoutBusy(true);
    setError('');
    // Send IDs and edges only. Text remains in the main thread's existing snapshot.
    const worker = new Worker(new URL('./flowLayout.worker.ts', import.meta.url), { type: 'module' });
    let disposed = false;
    let frame = 0;
    const sizes = Object.fromEntries(graph.nodes.map(node => [node.id, measuredSizes.current.get(sizeKey(node.id, expanded.current.has(node.id), node.id === focusId)) || estimateSize(index.notes.get(node.id)!, expanded.current.has(node.id), node.id === focusId)]));
    worker.onmessage = (event: MessageEvent<{ positions?: LayoutPosition[]; error?: string }>) => {
      if (disposed) return;
      if (event.data.error || !event.data.positions) { setError(event.data.error || 'Не удалось расположить карту.'); setLayoutBusy(false); worker.terminate(); return; }
      const positions = new Map(event.data.positions.map(p => [p.id, p]));
      setNodes(graph.nodes.map(node => ({
        id: node.id, type: 'shif', position: { x: positions.get(node.id)!.x, y: positions.get(node.id)!.y },
        style: { width: node.id === focusId ? 360 : 320 }, draggable: false,
        data: { note: index.notes.get(node.id)!, center: node.id === focusId, relations: node.relations,
          branchRole: node.relations.includes('parent') ? 'parent' : node.relations.includes('child') ? (index.notes.get(node.id)?.parent_id === focusId ? 'child' : 'descendant') : undefined,
          expanded: expanded.current.has(node.id), onFocus: focus, onOpen: open, onExpand: toggleExpand, onMeasure: measureCard },
      })));
      setEdges(graph.edges.map(edge => {
        const source = positions.get(edge.source)!, target = positions.get(edge.target)!;
        const dx = target.x + sizes[edge.target].width / 2 - source.x - sizes[edge.source].width / 2;
        const dy = target.y + sizes[edge.target].height / 2 - source.y - sizes[edge.source].height / 2;
        const horizontal = Math.abs(dx) > Math.abs(dy);
        const sourceSide = horizontal ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'bottom' : 'top');
        const targetSide = horizontal ? (dx > 0 ? 'left' : 'right') : (dy > 0 ? 'top' : 'bottom');
        return { ...edge, type: 'routed', sourceHandle: `s-${sourceSide}`, targetHandle: `t-${targetSide}`, className: `ng-flow-edge-${edge.kind}`, markerEnd: { type: MarkerType.ArrowClosed, color: edge.kind === 'branch' ? 'var(--text-sub)' : 'var(--accent)', width: 16, height: 16 }, animated: false, selectable: false };
      }));
      setLayoutBusy(false);
      worker.terminate();
      frame = requestAnimationFrame(() => {
        if (lastCentered.current !== focusId) {
          resetPan();
          setCameraZoom(lastCentered.current === null ? .75 : 1, false);
          lastCentered.current = focusId;
        } else if (overviewMode.current && canvasRef.current) {
          const root = positions.get(focusId)!, rootSize = sizes[focusId];
          const cx = root.x + rootSize.width / 2, cy = root.y + rootSize.height / 2;
          let halfWidth = rootSize.width / 2, halfHeight = rootSize.height / 2;
          for (const [id, point] of positions) {
            halfWidth = Math.max(halfWidth, Math.abs(point.x - cx), Math.abs(point.x + sizes[id].width - cx));
            halfHeight = Math.max(halfHeight, Math.abs(point.y - cy), Math.abs(point.y + sizes[id].height - cy));
          }
          // Stop an older zoom animation from restoring bounds from before measurement.
          setCameraZoom(Math.max(.02, Math.min(1, (canvasRef.current.clientWidth - 70) / (2 * halfWidth), (canvasRef.current.clientHeight - 70) / (2 * halfHeight))), false);
        }
      });
    };
    worker.onerror = () => { if (!disposed) { setError('Не удалось рассчитать расположение. Закрой карту и попробуй снова.'); setLayoutBusy(false); worker.terminate(); } };
    worker.postMessage({ graph, focusId, sizes });
    return () => { disposed = true; cancelAnimationFrame(frame); worker.terminate(); };
  }, [index, graph, focusId, flow, focus, open, toggleExpand, measureCard, layoutRevision, setCameraZoom, resetPan]);

  const onNodesChange = useCallback((changes: NodeChange<CardNode>[]) => setNodes(previous => applyNodeChanges(changes.filter(change => change.type !== 'position'), previous)), []);
  const commitCardPosition = useCallback((id: string, position: { x: number; y: number }) => setNodes(previous => {
    const byId = new Map(previous.map(node => [node.id, node]));
    const boxes = new Map(previous.map(node => {
      const size = node.measured?.height
        ? { width: node.measured.width || (node.data.center ? 360 : 320), height: node.measured.height }
        : measuredSizes.current.get(sizeKey(node.id, node.data.expanded, node.data.center)) || estimateSize(node.data.note, node.data.expanded, node.data.center);
      return [node.id, { ...node.position, ...size }];
    }));
    const node = byId.get(id), box = boxes.get(id);
    if (!node || !box || node.data.center) return previous;
    const candidate = { ...box, ...position };
    if ([...boxes].some(([otherId, other]) => otherId !== id && cardsOverlap(candidate, other))) return previous;
    overviewMode.current = false;
    return previous.map(n => n.id === id ? { ...n, position } : n);
  }), []);
  return createPortal(<div ref={dialog} className={`sn-portal-note-graph ng-flow${gestures.spaceHeld ? ' ng-space-pan' : ''}${gestures.isPanning ? ' ng-is-panning' : ''}`} role="dialog" aria-modal="true" aria-labelledby="ng-title">
    <header className="ng-header">
      <div className="ng-heading"><span className="ng-eyebrow">КАРТА ПОТОКА · REACT FLOW</span><h2 id="ng-title">Связи шифа <span>{feedName}</span></h2></div>
      {new URLSearchParams(location.search).has('graph-demo') && <a className="ng-compare" href="?graph-demo&graph-engine=classic">Первый прототип</a>}
      <button ref={closeButton} aria-label="Закрыть карту" onClick={onClose}><X size={21} /></button>
    </header>
    <div className="ng-toolbar">
      <button disabled={path.length < 2} onClick={() => setPath(p => p.slice(0, -1))}><ArrowLeft size={15} /> Назад</button>
      <div className="ng-filters" aria-label="Типы связей">
        <button aria-pressed={branches} onClick={() => setBranches(v => !v)}><GitBranch size={15} /> Ветки</button>
        <button aria-pressed={links} onClick={() => setLinks(v => !v)}><Link2 size={15} /> Ссылки</button>
      </div>
      <ZoomControls focusId={focusId} onOverview={markOverview} onReading={markReading} onZoom={setCameraZoom} onCenter={resetPan} />
    </div>
    <div className="ng-announcement" role="status" data-total-nodes={graph.nodes.length} data-total-edges={graph.edges.length} data-layout-ready={!layoutBusy && !!index}>
      {notice || (!index ? 'Собираем связи текущего потока…' : layoutBusy ? 'Располагаем всю ветку…' : `${graph.nodes.length} шифов на карте · все уровни ветки · без страниц`)}
    </div>
    {error ? <p role="alert" className="ng-message">{error}</p> : <div ref={canvasRef} className="ng-flow-canvas" {...gestures.pointerHandlers} onClickCapture={e => {
      if (gestures.consumePanClick(e)) return;
      if ((e.target as HTMLElement).closest('article')) overviewMode.current = false;
      const anchor = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-note-id]');
      if (anchor) { e.preventDefault(); e.stopPropagation(); focus(anchor.dataset.noteId!); }
    }}>
      <SmartEdgeProvider nodes={routingNodes} options={routingOptions} onMetrics={onRoutingMetrics}>
      <ReactFlow<CardNode> nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodesChange={onNodesChange}
        onlyRenderVisibleElements minZoom={.02} maxZoom={1.5} panOnScroll={false} panOnDrag={touchPanButtons} panActivationKeyCode={null} zoomOnDoubleClick={false}
        nodesDraggable={false} nodesConnectable={false} edgesReconnectable={false} deleteKeyCode={null} selectionKeyCode={null}
        viewport={viewport} onViewportChange={onViewportChange} onMove={onCanvasMove} autoPanOnNodeFocus={false}
        ariaLabelConfig={{ 'controls.zoomIn.ariaLabel': 'Увеличить карту', 'controls.zoomOut.ariaLabel': 'Уменьшить карту', 'controls.fitView.ariaLabel': 'Показать всю ветку' }}>
        <Background variant={BackgroundVariant.Dots} color="var(--line-strong)" gap={CARD_GRID} size={.8} />
      </ReactFlow>
      </SmartEdgeProvider>
      <GridCardDrag canvas={canvasRef} nodes={routingNodes} disabled={layoutBusy} onCommit={commitCardPosition} />
      <GraphReadability canvas={canvasRef} nodes={graph.nodes} edges={graph.edges} focusId={focusId} />
      <div className="ng-direction-guide" aria-label="Направления карты"><span>← Родитель</span><span>Выбранный шиф</span><span>Дочерние →</span></div>
      {!!index && !index.notes.has(focusId) && <p className="ng-flow-empty">Шиф недоступен в этом потоке.</p>}
      {!!index && graph.nodes.length === 1 && !layoutBusy && <p className="ng-flow-hint">{!branches && !links ? 'Включи ветки или ссылки, чтобы увидеть связи.' : 'Пока связей нет. Добавь продолжение или ссылку через [[.'}</p>}
    </div>}
    <footer className="ng-footer"><span><i /> Ветка <i className="ng-legend-link" /> Ссылка</span><span>Пробел + мышь — холст · Колесо — масштаб · Alt + колесо — текст</span></footer>
  </div>, document.body);
}

export default function FlowNoteGraph(props: NoteGraphProps) {
  return <ReactFlowProvider><FlowGraph {...props} /></ReactFlowProvider>;
}
