import { draftValue } from './hierarchy';
import { ArrowRight, FilePenLine } from 'lucide-react';
import { useState, useRef, useEffect, useLayoutEffect } from 'react';
import {
  applyChanges,
  type Change,
  type Definition,
  type Kind,
  type Snapshot,
} from '../../src/core/model';
import type { Diff } from '../../src/core/comparison';
import type { Conflict } from '../../src/core/conflicts';
import { api, type Workspace } from './workspace';
import {
  changeAt,
  rebase,
  tentative,
  parseValue,
  isStale,
  publication,
  type Batch,
  type Choice,
} from './draft';
import { DiffView } from './DiffView';

export type Form = { index: number; change: Change };
export type Preview = { previewToken: string; warnings: string[]; diff: Diff };
type Resolution = { latestVersion: number; items: Conflict[] };

function describe(c: Change) {
  if (c.kind === 'tenant')
    return 'Create ' + c.tenant.name + ' (' + c.tenant.id + ') under ' + c.tenant.parentId;
  if (c.kind === 'definition' || c.kind === 'revise')
    return (
      (c.kind === 'definition' ? 'Add ' : 'Revise ') +
      c.definition.key +
      ' · ' +
      c.definition.type +
      ' · default ' +
      JSON.stringify(c.definition.defaultValue)
    );
  return (
    c.tenantId + ' / ' + c.key + ' → ' + (c.kind === 'unset' ? 'inherit' : JSON.stringify(c.value))
  );
}
function OperationForm({
  original,
  base,
  form,
  editing,
  save,
  close,
}: {
  original: Snapshot;
  base: Snapshot;
  form: Form;
  editing: boolean;
  save: (change: Change) => void;
  close: () => void;
}) {
  const c = form.change;
  const def = 'definition' in c ? c.definition : null;
  const [kind, setKind] = useState<Kind>(def?.type ?? 'string');
  const [key, setKey] = useState('key' in c ? c.key : '');
  const [target, setTarget] = useState('tenantId' in c ? c.tenantId : '');
  const [inherit, setInherit] = useState(c.kind === 'unset');
  const [error, setError] = useState('');
  const setting = base.definitions.find((d) => d.key === key);
  const type = def ? kind : setting?.type;
  const current = target && setting ? draftValue(original, base, target, key) : undefined;
  const value = def
    ? type === def.type
      ? def.defaultValue
      : type === 'boolean'
        ? true
        : ''
    : editing && c.kind === 'set' && c.key === key && c.tenantId === target
      ? c.value
      : current?.value;
  const tenants = base.tenants.map((t) => (
    <option key={t.id} value={t.id}>
      {t.name} ({t.id})
    </option>
  ));
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const get = (name: string) => String(data.get(name) ?? '');
    try {
      let change: Change;
      if (c.kind === 'tenant')
        change = {
          kind: 'tenant',
          tenant: { id: get('id'), name: get('name'), parentId: get('parent') },
        };
      else if (def) {
        const definition: Definition = {
          key: get('key'),
          description: get('description'),
          type: kind,
          defaultValue: parseValue(get('value'), kind),
          ...(kind === 'number' && get('min') !== '' && { min: Number(get('min')) }),
          ...(kind === 'number' && get('max') !== '' && { max: Number(get('max')) }),
        };
        change = { kind: c.kind === 'revise' ? 'revise' : 'definition', definition };
      } else {
        if (!setting) throw new Error('Choose an existing setting.');
        const tenantId = get('tenant');
        change = inherit
          ? { kind: 'unset', tenantId, key }
          : { kind: 'set', tenantId, key, value: parseValue(get('value'), setting.type) };
      }
      applyChanges(base, [change]);
      save(change);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <form className="operation" onSubmit={submit}>
      <div className="modal-head">
        <h2 id="draft-title">
          {c.kind === 'tenant'
            ? 'Create tenant'
            : c.kind === 'definition'
              ? 'Register setting'
              : c.kind === 'revise'
                ? 'Revise definition'
                : 'Edit override'}
        </h2>
        <button type="button" className="icon" aria-label="Close operation" onClick={close}>
          ×
        </button>
      </div>
      {c.kind === 'tenant' ? (
        <>
          <label>
            Tenant name
            <input name="name" required maxLength={100} defaultValue={c.tenant.name} />
          </label>
          <label>
            Tenant identifier
            <input name="id" required defaultValue={c.tenant.id} />
          </label>
          <label>
            Parent
            <select name="parent" defaultValue={c.tenant.parentId ?? ''}>
              {tenants}
            </select>
          </label>
        </>
      ) : def ? (
        <>
          <label>
            Setting key
            <input name="key" required readOnly={c.kind === 'revise'} defaultValue={def.key} />
          </label>
          <label>
            Description
            <input name="description" maxLength={500} defaultValue={def.description} />
          </label>
          <label>
            Type
            <select
              value={kind}
              disabled={c.kind === 'revise'}
              onChange={(e) => setKind(e.target.value as Kind)}
            >
              <option>string</option>
              <option>boolean</option>
              <option>number</option>
            </select>
          </label>
          {kind === 'number' && (
            <div className="form-row">
              <label>
                Minimum
                <input name="min" type="number" step="any" defaultValue={def.min} />
              </label>
              <label>
                Maximum
                <input name="max" type="number" step="any" defaultValue={def.max} />
              </label>
            </div>
          )}
          {c.kind === 'revise' && (
            <p className="modal-note">
              Applies across the workspace. Every existing override must remain valid.
            </p>
          )}
        </>
      ) : (
        <>
          <label>
            Tenant
            <select name="tenant" value={target} onChange={(e) => setTarget(e.target.value)}>
              {tenants}
            </select>
          </label>
          <label>
            Setting
            <select value={key} onChange={(e) => setKey(e.target.value)}>
              {!setting && <option value={key}>Choose a setting</option>}
              {base.definitions.map((d) => (
                <option key={d.key}>{d.key}</option>
              ))}
            </select>
          </label>
          {setting && (
            <div className="current-value">
              <small>Value before this operation</small>
              {current ? (
                <div>
                  <code>{JSON.stringify(current.value)}</code>
                  <ArrowRight />
                  from {current.source}
                </div>
              ) : (
                <p>Preview the draft to resolve a hidden fallback.</p>
              )}
              <small>
                {setting.description}
                {setting.min !== undefined && ' · Min ' + setting.min}
                {setting.max !== undefined && ' · Max ' + setting.max}
              </small>
            </div>
          )}
          <label>
            Action
            <select
              value={inherit ? 'unset' : 'set'}
              onChange={(e) => setInherit(e.target.value === 'unset')}
            >
              <option value="set">Set explicit override</option>
              <option value="unset">Remove override and inherit</option>
            </select>
          </label>
        </>
      )}
      {type && !inherit && (
        <label key={JSON.stringify([target, key, type])}>
          {def ? 'Default value' : 'Value'}
          {type === 'boolean' ? (
            <select name="value" required defaultValue={value === undefined ? '' : String(value)}>
              {value === undefined && (
                <option value="" disabled>
                  Choose a value
                </option>
              )}
              <option>true</option>
              <option>false</option>
            </select>
          ) : (
            <input
              type={type === 'number' ? 'number' : 'text'}
              name="value"
              step="any"
              min={setting?.min}
              max={setting?.max}
              required={type === 'number'}
              defaultValue={String(value ?? '')}
            />
          )}
        </label>
      )}
      {error && (
        <div className="alert bad" role="alert">
          {error}
        </div>
      )}
      <p className="modal-note">
        Saves to this browser tab only. Review the impact before publishing.
      </p>
      <div className="modal-actions">
        <button type="button" className="secondary" onClick={close}>
          Cancel
        </button>
        <button className="primary">Save to draft</button>
      </div>
    </form>
  );
}

function ConflictValue({ label, data }: { label: string; data: Conflict['base'] }) {
  return (
    <div>
      <small>{label}</small>
      {data && 'effective' in data ? (
        <>
          <strong>{JSON.stringify(data.effective)}</strong>
          <small>
            {data.explicit === null ? 'Inherited' : 'Explicit'} · {data.source ?? 'shared value'}
          </small>
        </>
      ) : (
        <pre>{JSON.stringify(data, null, 2)}</pre>
      )}
    </div>
  );
}

export function Editor({
  batch,
  workspace,
  initial,
  update,
  close,
  published,
  reload,
}: {
  batch: Batch;
  workspace: Workspace;
  initial: Form | null;
  update: (batch: Batch) => void;
  close: () => void;
  published: () => void;
  reload: () => void;
}) {
  const [form, setForm] = useState(initial);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    const node = dialog.current!;
    node.scrollTop = 0;
    (node.querySelector<HTMLElement>('input:not([readonly]),select') ?? node).focus({
      preventScroll: true,
    });
  }, [form]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [resolution, setResolution] = useState<Resolution | null>(null);
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [discard, setDiscard] = useState(false);
  const expectedVersion = batch.base.snapshot.version;
  const latest = workspace.snapshot.version;
  const stale = isStale(batch, workspace);
  const conflicts = resolution?.latestVersion === latest ? resolution : null;
  function replace(next: Batch) {
    setPreview(null);
    setDiscard(false);
    setResolution(null);
    setChoices({});
    setError('');
    setForm(null);
    update(next);
    if (!next.changes.length) close();
  }
  let context = batch.base.snapshot;
  let validation = '';
  try {
    context = tentative(batch, form?.index ?? batch.changes.length);
  } catch (err) {
    validation = (err as Error).message;
  }
  const payload = { expectedVersion, changes: batch.changes };
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
      setPreview(null);
      reload();
    } finally {
      setBusy(false);
    }
  }
  function checkDraft() {
    void run(async () => {
      if (stale) {
        setChoices({});
        setResolution(await api<Resolution>('/changes/rebase', payload));
      } else setPreview(await api<Preview>('/changes/preview', payload));
    });
  }
  function publish() {
    if (!preview || stale) return;
    void run(async () => {
      await api('/changes/publish', publication(batch, workspace, preview.previewToken));
      published();
    });
  }
  function applyResolution() {
    if (!conflicts) return;
    try {
      const next = rebase(batch, workspace, conflicts, choices);
      replace(next);
      if (next.changes.length) {
        tentative(next);
        void run(async () =>
          setPreview(
            await api<Preview>('/changes/preview', {
              expectedVersion: latest,
              changes: next.changes,
            }),
          ),
        );
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <dialog
      className={'modal ' + (form ? 'edit-modal' : 'review')}
      ref={dialog}
      aria-labelledby="draft-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) {
          if (form && batch.changes.length) setForm(null);
          else close();
        }
      }}
    >
      {form ? (
        <OperationForm
          original={batch.base.snapshot}
          base={context}
          form={form}
          editing={form.index < batch.changes.length}
          close={() => (batch.changes.length ? setForm(null) : close())}
          save={(c) => replace(changeAt(batch, form.index, c))}
        />
      ) : (
        <>
          <div className="modal-head">
            <div>
              <h2 id="draft-title">
                <FilePenLine />
                Configuration draft
              </h2>
              <p className="modal-note">
                Base v{expectedVersion} · {batch.changes.length} unsaved operation
                {batch.changes.length !== 1 ? 's' : ''}
              </p>
            </div>
            <button className="icon" aria-label="Close draft" disabled={busy} onClick={close}>
              ×
            </button>
          </div>
          {stale && (
            <p className="alert bad" role="alert">
              Configuration advanced to v{latest}. Review concurrent changes before publishing.
            </p>
          )}
          <div className="draft-lines">
            {batch.changes.map((c, i) => (
              <div className="draft-line" key={i}>
                <span>
                  {i + 1}. {describe(c)}
                </span>
                <button
                  disabled={busy}
                  className="secondary"
                  onClick={() => setForm({ index: i, change: c })}
                >
                  Edit
                </button>
                <button
                  disabled={busy}
                  className="secondary"
                  onClick={() => replace(changeAt(batch, i))}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
          {validation && (
            <div className="alert bad" role="alert">
              {validation}. Edit or remove dependent operations.
            </div>
          )}
          <div className="buttons">
            <button
              className="secondary"
              disabled={
                busy || !!validation || !context.definitions.length || batch.changes.length >= 100
              }
              onClick={() =>
                setForm({
                  index: batch.changes.length,
                  change: {
                    kind: 'set',
                    tenantId: context.tenants[0].id,
                    key: context.definitions[0].key,
                    value:
                      draftValue(
                        batch.base.snapshot,
                        context,
                        context.tenants[0].id,
                        context.definitions[0].key,
                      )?.value ?? context.definitions[0].defaultValue,
                  },
                })
              }
            >
              + Override
            </button>
            <button className="secondary" disabled={busy} onClick={close}>
              Continue editing in Settings
            </button>
          </div>
          {conflicts && stale && (
            <section className="conflicts">
              <h3>Review concurrent edits · v{latest}</h3>
              {conflicts.items.map((item) => (
                <div key={item.index} className="conflict">
                  <b>
                    {item.index + 1}. {item.status} · {item.reason}
                  </b>
                  {item.status === 'conflict' && (
                    <>
                      <div className="compare-columns">
                        {(['base', 'latest', 'proposed'] as const).map((k) => (
                          <ConflictValue key={k} label={k} data={item[k]} />
                        ))}
                      </div>
                      <label>
                        Resolution for operation {item.index + 1}
                        <select
                          value={choices[item.index] ?? ''}
                          onChange={(e) =>
                            setChoices({ ...choices, [item.index]: e.target.value as Choice })
                          }
                        >
                          <option value="">Choose a resolution</option>
                          <option disabled={!item.canKeep} value="keep">
                            Keep proposed change
                          </option>
                          <option value="latest">Accept latest value</option>
                          <option value="cancel">Cancel operation</option>
                        </select>
                      </label>
                    </>
                  )}
                </div>
              ))}
              <p className="modal-note">
                Compatible changes carry forward. Identical changes and operations you drop leave
                the latest version intact.
              </p>
            </section>
          )}
          {preview && !stale && (
            <>
              <h2>Impact preview · v{expectedVersion}</h2>
              {preview.warnings.map((w) => (
                <p className="warning" key={w}>
                  {w}
                </p>
              ))}
              <DiffView
                diff={preview.diff}
                tenants={context.tenants}
                admin={!('effective' in batch.base.snapshot)}
              />
            </>
          )}
          <label>
            Change reason
            <input
              value={batch.reason}
              disabled={busy}
              maxLength={300}
              placeholder="Why are you making this change?"
              onChange={(e) => update({ ...batch, reason: e.target.value })}
            />
          </label>
          {error && (
            <p className="alert bad" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button
              className="secondary danger"
              disabled={busy}
              onClick={() => (discard ? replace({ ...batch, changes: [] }) : setDiscard(true))}
            >
              {discard ? 'Confirm discard' : 'Discard draft'}
            </button>
            {discard ? (
              <button className="secondary" onClick={() => setDiscard(false)}>
                Keep draft
              </button>
            ) : stale && conflicts ? (
              <button
                className="primary"
                disabled={
                  busy ||
                  conflicts.items.some((item) => item.status === 'conflict' && !choices[item.index])
                }
                onClick={applyResolution}
              >
                Rebase and preview
              </button>
            ) : preview && !stale ? (
              <button className="primary" disabled={busy || !batch.reason.trim()} onClick={publish}>
                Publish draft
              </button>
            ) : (
              <button className="primary" disabled={busy || !!validation} onClick={checkDraft}>
                {busy ? 'Checking…' : stale ? 'Check conflicts' : 'Validate and preview'}
              </button>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
