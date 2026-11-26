// OpenRouter's public model list, fetched once per session and shared.
// No key needed; the list carries context window, price and tool support,
// which the chat uses to pick a context mode and estimate cost.
//
// The list is a convenience, not a dependency: when openrouter.ai is
// unreachable (some Cloudflare edges are blocked by some ISPs) the settings
// still accept a model id typed by hand, and the chat works without metadata.

import { useCallback, useEffect, useState } from 'react';
import { fetchModels, type ModelInfo } from './openrouter';

let cache: ModelInfo[] | null = null;
let inflight: Promise<ModelInfo[]> | null = null;

function load(): Promise<ModelInfo[]> {
  if (cache) return Promise.resolve(cache);
  if (!inflight) {
    inflight = fetchModels()
      .then(list => { cache = list.sort((a, b) => a.id.localeCompare(b.id)); return cache; })
      .finally(() => { inflight = null; }); // a failure is not cached — retry starts clean
  }
  return inflight;
}

export interface ModelsState {
  models: ModelInfo[];
  loading: boolean;
  error: string | null;
  retry: () => void;
}

export function useModels(enabled: boolean): ModelsState {
  const [models, setModels] = useState<ModelInfo[]>(cache ?? []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    if (!cache) setLoading(true);
    load()
      .then(list => { if (!cancelled) { setModels(list); setError(null); } })
      .catch(err => {
        if (cancelled) return;
        // A network-level failure is a TypeError from fetch with an unhelpful text.
        setError(err?.name === 'TypeError'
          ? 'Нет связи с openrouter.ai — проверь сеть или VPN.'
          : String(err?.message ?? err));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [enabled, attempt]);

  const retry = useCallback(() => setAttempt(a => a + 1), []);
  return { models, loading, error, retry };
}
