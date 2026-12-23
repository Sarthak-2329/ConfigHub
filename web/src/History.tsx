import { useEffect, useState, useRef, useLayoutEffect } from 'react';
import type { Revision } from '../../src/core/model';
import { indexView, type Diff } from '../../src/core/comparison';
import type { HistoryItem } from '../../src/application/store';
import { api } from './workspace';
import { restoration } from './draft';
import { DiffView } from './DiffView';
import type { Preview } from './Editor';

type Detail = { mode: 'view' | 'compare' | 'restore'; version: number; to: number; base: number };
type Result =
  | { mode: 'view'; revision: Revision }
  | { mode: 'compare'; diff: Diff }
  | { mode: 'restore'; preview: Preview };
function Review({
  detail,
  version,
  close,
  done,
  reload,
}: {
  detail: Detail;
  version: number;
  close: () => void;
  done: () => void;
  reload: () => void;
}) {
  const { mode, version: target, to, base } = detail;
  const dialog = useRef<HTMLDialogElement>(null);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState('');
  const [tenant, setTenant] = useState('');
  const [reason, setReason] = useState('');
  const [confirmed, confirm] = useState(false);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
    async function read(): Promise<Result> {
      if (mode === 'view')
        return { mode, revision: await api<Revision>('/revisions/' + target, undefined, signal) };
      if (mode === 'compare')
        return {
          mode,
          diff: (
            await api<{ diff: Diff }>(
              '/revisions/compare?from=' + target + '&to=' + to,
              undefined,
              signal,
            )
          ).diff,
        };
      return {
        mode,
        preview: await api<Preview>(
          '/rollback/' + target + '/preview',
          { expectedVersion: base },
          signal,
        ),
      };
    }
    void read()
      .then((data) => {
        if (!controller.signal.aborted) setResult(data);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => {
      controller.abort();
      node.close();
    };
  }, [target, to, base, mode]);
  const snapshot = result?.mode === 'view' ? result.revision.snapshot : null;
  const index = snapshot ? indexView(snapshot) : null;
  const selected = tenant || snapshot?.tenants[0]?.id;
  async function restore(previewToken: string) {
    setBusy(true);
    try {
      await api('/rollback/' + target, restoration(base, version, reason, confirmed, previewToken));
      done();
    } catch (err) {
      setError((err as Error).message);
      confirm(false);
      reload();
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="review modal"
      aria-labelledby="history-title"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="modal-head">
        <h2 id="history-title">
          {mode === 'view'
            ? 'Snapshot v' + target
            : mode === 'compare'
              ? 'Compare v' + target + ' → v' + to
              : 'Restore v' + target + ' over v' + base}
        </h2>
        <button className="icon" aria-label="Close review" disabled={busy} onClick={close}>
          ×
        </button>
      </div>
      {!result && !error && <p>Loading review…</p>}
      {error && (
        <p className="alert bad" role="alert">
          {error}
        </p>
      )}
      {snapshot && index && selected && (
        <>
          <label>
            Historical tenant
            <select value={selected} onChange={(e) => setTenant(e.target.value)}>
              {snapshot.tenants.map((t) => (
                <option value={t.id} key={t.id}>
                  {t.name} ({t.id})
                </option>
              ))}
            </select>
          </label>
          <section className="impact">
            <table>
              <thead>
                <tr>
                  <th>Setting</th>
                  <th>Effective value</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.definitions.map((d) => {
                  const row = index.effective(selected, d.key)!;
                  return (
                    <tr key={d.key}>
                      <td>{d.key}</td>
                      <td>{JSON.stringify(row.value)}</td>
                      <td>{row.source ?? 'Shared value'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
          <details>
            <summary>Snapshot JSON</summary>
            <pre>{JSON.stringify(snapshot, null, 2)}</pre>
          </details>
        </>
      )}
      {result?.mode === 'compare' && <DiffView diff={result.diff} />}
      {result?.mode === 'restore' && (
        <>
          {result.preview.warnings.map((w) => (
            <p key={w} className="warning">
              {w}
            </p>
          ))}
          <DiffView diff={result.preview.diff} />
          {version !== base && (
            <p className="alert bad">A newer revision exists. Close and preview again.</p>
          )}
          <label>
            Restore reason
            <input
              maxLength={300}
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <label className="confirm">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => confirm(e.target.checked)}
            />
            I reviewed the impact and confirm restoring v{target} as a new revision.
          </label>
          <div className="modal-actions">
            <button className="secondary" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={busy || !!error || version !== base || !confirmed || !reason.trim()}
              onClick={() => void restore(result.preview.previewToken)}
            >
              Confirm restore
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}

type Page = { items: HistoryItem[]; nextCursor: string | null };
export function History({
  version,
  admin,
  done,
  reload,
}: {
  version: number;
  admin: boolean;
  done: () => void;
  reload: () => void;
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [action, setAction] = useState('');
  const [through, setThrough] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const cursor = cursors.at(-1);
  const head = cursor ? 0 : version;
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: '8' });
    if (action) params.set('action', action);
    if (through) params.set('through', through);
    if (cursor) params.set('cursor', cursor);
    setPage(undefined);
    setError('');
    void api<Page>(
      '/history?' + params,
      undefined,
      AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    )
      .then((data) => {
        if (!controller.signal.aborted) setPage(data);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, [cursor, through, action, head, retry]);
  function open(mode: Detail['mode'], v: number) {
    setDetail({ mode, version: v, base: version, to: Number(to) || version });
  }
  const valid = (v: string) =>
    /^[1-9]\d*$/.test(v) && Number.isSafeInteger(Number(v)) && Number(v) <= version;
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>Revisions</h2>
          <p>
            {admin
              ? 'Verified actors come from the audit log.'
              : 'Only changes to your authorized view appear here.'}
          </p>
        </div>
        <div className="buttons">
          {admin && (
            <select
              aria-label="History action"
              value={action}
              onChange={(e) => {
                setCursors([]);
                setAction(e.target.value);
              }}
            >
              <option value="">All actions</option>
              <option value="publish">Publications</option>
              <option value="rollback">Restores</option>
            </select>
          )}
          <input
            type="number"
            min="1"
            className="revision-input"
            aria-label="Through version"
            placeholder="Through v…"
            value={through}
            onChange={(e) => {
              setCursors([]);
              setThrough(e.target.value);
            }}
          />
        </div>
      </div>
      <div className="compare-bar buttons">
        <b>Compare</b>
        <label>
          From{' '}
          <input
            type="number"
            min="1"
            className="revision-input"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            placeholder="Version"
          />
        </label>
        <label>
          To{' '}
          <input
            type="number"
            min="1"
            className="revision-input"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder={'Latest v' + version}
          />
        </label>
        <button
          className="primary"
          disabled={!valid(from) || (!!to && !valid(to))}
          onClick={() => open('compare', Number(from))}
        >
          Compare revisions
        </button>
      </div>
      {error ? (
        <p className="alert bad">
          {error}
          <button onClick={() => setRetry((n) => n + 1)}>Retry</button>
        </p>
      ) : !page ? (
        <div className="empty">Loading history…</div>
      ) : (
        <>
          <div className="table-wrap">
            <table className="history-table">
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Change</th>
                  {admin && <th>Created</th>}
                  <th>Review</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((r) => (
                  <tr key={r.version}>
                    <td>
                      <b className="rev-number">v{r.version}</b>
                      {r.version === version && <small className="current">Current</small>}
                    </td>
                    <td className="history-reason">
                      {r.reason ?? 'Scoped configuration'}
                      {admin && (
                        <small title={r.actor ?? ''}>
                          {r.actor
                            ? r.action + ' · ' + r.author + ' · verified'
                            : (r.author ?? '') + ' · no audit record'}
                        </small>
                      )}
                    </td>
                    {admin && <td>{r.timestamp && new Date(r.timestamp).toLocaleString()}</td>}
                    <td>
                      <div className="buttons">
                        <button className="secondary" onClick={() => open('view', r.version)}>
                          View
                        </button>
                        <button className="secondary" onClick={() => setFrom(String(r.version))}>
                          From
                        </button>
                        <button className="secondary" onClick={() => setTo(String(r.version))}>
                          To
                        </button>
                        {admin && r.version < version && (
                          <button className="secondary" onClick={() => open('restore', r.version)}>
                            Preview restore
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!page.items.length && <p className="empty">No matching revisions.</p>}
        </>
      )}
      <div className="pager buttons">
        <button
          className="secondary"
          disabled={!cursor}
          onClick={() => setCursors(cursors.slice(0, -1))}
        >
          Newer
        </button>
        <span>Page {cursors.length + 1}</span>
        <button
          className="secondary"
          disabled={!page?.nextCursor}
          onClick={() => setCursors([...cursors, page!.nextCursor!])}
        >
          Older
        </button>
      </div>
      {detail && (
        <Review
          detail={detail}
          version={version}
          close={() => setDetail(null)}
          reload={reload}
          done={() => {
            setDetail(null);
            setCursors([]);
            setAction('');
            setThrough('');
            done();
          }}
        />
      )}
    </section>
  );
}
