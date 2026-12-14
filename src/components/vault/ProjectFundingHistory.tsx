'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

interface FundingEntry {
  id: string;
  amount: number;
  entry_type: 'contribution' | 'opening_balance';
  recorded_at: string | null;
  recorded_at_display: string | null;
}

export default function ProjectFundingHistory({ projectId }: { projectId: string }) {
  const [entries, setEntries] = useState<FundingEntry[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const activeRequest = useRef<AbortController | null>(null);

  const loadPage = useCallback((offset: number) => {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    return fetch(`/api/vault/projects/${projectId}/funding-history?offset=${offset}`, {
      cache: 'no-store', signal: controller.signal,
    }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error('Unable to load funding history.');
      if (controller.signal.aborted) return;
      setEntries(previous => offset === 0 ? data.entries : [
        ...previous,
        ...data.entries.filter((entry: FundingEntry) => !previous.some(existing => existing.id === entry.id)),
      ]);
      setNextOffset(data.nextOffset);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Unable to load funding history. Please try again.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
  }, [projectId]);

  const requestPage = (offset: number) => {
    setLoading(true);
    setError('');
    void loadPage(offset);
  };

  useEffect(() => {
    void loadPage(0);
    return () => activeRequest.current?.abort();
  }, [loadPage]);

  return (
    <div className="mt-4 border-t border-slate-800 pt-4" aria-busy={loading}>
      <h5 className="text-sm font-bold text-slate-200">Funding history</h5>
      <p className="mt-1 text-xs text-slate-500">Newest first · Winnipeg time</p>
      {entries.length > 0 && (
        <ul className="mt-3 divide-y divide-slate-800/70" aria-label="Funding entries">
          {entries.map(entry => (
            <li key={entry.id} className="flex items-start justify-between gap-3 py-3 text-sm">
              <div className="min-w-0">
                <p className="font-medium text-slate-300">{entry.entry_type === 'opening_balance' ? 'Earlier balance' : 'Funds added'}</p>
                {entry.recorded_at ? (
                  <time dateTime={entry.recorded_at} className="mt-1 block text-xs text-slate-400">
                    {entry.recorded_at_display}
                  </time>
                ) : <p className="mt-1 text-xs text-slate-400">Dates not recorded</p>}
              </div>
              <span className="shrink-0 font-bold tabular-nums text-emerald-400">
                {entry.entry_type === 'contribution' ? '+' : ''}${Number(entry.amount).toFixed(2)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {loading && <p role="status" className="mt-3 text-sm text-slate-400">Loading funding history…</p>}
      {error && (
        <div className="mt-3">
          <p role="alert" className="text-sm text-amber-400">{error}</p>
          <button type="button" onClick={() => requestPage(nextOffset ?? 0)} className="mt-2 min-h-11 text-sm font-bold text-indigo-400 hover:text-indigo-300">
            Try again
          </button>
        </div>
      )}
      {!loading && !error && entries.length === 0 && <p className="mt-3 text-sm text-slate-400">No funds added yet.</p>}
      {!loading && !error && nextOffset !== null && (
        <button type="button" onClick={() => requestPage(nextOffset)} className="mt-2 min-h-11 text-sm font-bold text-indigo-400 hover:text-indigo-300">
          Show older additions
        </button>
      )}
    </div>
  );
}
