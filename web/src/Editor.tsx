import { useState } from 'react';
import type { Kind } from '../../src/core/model';
import { api, isStale, publication, type Draft, type Workspace } from './workspace';

type Props = {
  draft: Draft;
  workspace: Workspace;
  close: () => void;
  reload: () => void;
  published: (message: string) => void;
};

export function Editor({ draft, workspace, close, reload, published }: Props) {
  const { operation } = draft;
  const dialog = operation.type;
  const editing = operation.type === 'edit' ? operation.setting : null;
  const targetVersion = operation.type === 'rollback' ? operation.target : null;
  const tenants = draft.base.snapshot.tenants;
  const [form, setForm] = useState<Record<string, string>>({
    reason: '',
    parentId: draft.tenant,
    mode: 'set',
    type: 'string',
    value: editing ? String(editing.value) : '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const stale = isStale(draft, workspace);
  function update(key: string, v: string) {
    setForm((old) => ({ ...old, [key]: v }));
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || stale) return;
    setError('');
    setBusy(true);
    try {
      const { path, body } = publication(draft, workspace, form);
      await api(path, body);
      published(
        dialog === 'rollback'
          ? 'Configuration restored as a new version'
          : 'Configuration published',
      );
      close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      reload();
    }
  }
  const input = (label: string, key: string, type = 'text', required = true) => (
    <label>
      {label}
      <input
        required={required}
        type={type}
        step={type === 'number' ? 'any' : undefined}
        value={form[key] ?? ''}
        onChange={(e) => update(key, e.target.value)}
      />
    </label>
  );
  function valueInput(type: Kind) {
    return type === 'boolean' ? (
      <label>
        Value
        <select value={form.value ?? 'true'} onChange={(e) => update('value', e.target.value)}>
          <option>true</option>
          <option>false</option>
        </select>
      </label>
    ) : (
      input('Value', 'value', type === 'number' ? 'number' : 'text', type !== 'string')
    );
  }
  return (
    <div className="overlay" onClick={() => !busy && close()}>
      <form
        className="modal"
        role="dialog"
        aria-modal="true"
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>
            {dialog === 'tenant'
              ? 'Create tenant'
              : dialog === 'definition'
                ? 'Register setting'
                : dialog === 'rollback'
                  ? 'Restore revision v' + targetVersion
                  : 'Edit ' + editing?.key}
          </h2>
          <button type="button" className="icon" disabled={busy} onClick={close}>
            ×
          </button>
        </div>
        {dialog === 'tenant' && (
          <>
            {input('Tenant name', 'name')}
            {input('Tenant identifier', 'id')}
            <label>
              Parent
              <select value={form.parentId} onChange={(e) => update('parentId', e.target.value)}>
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {dialog === 'definition' && (
          <>
            {input('Setting key', 'key')}
            {input('Description', 'description', 'text', false)}
            <label>
              Type
              <select
                value={form.type}
                onChange={(e) => {
                  setForm((old) => ({
                    ...old,
                    type: e.target.value,
                    value: e.target.value === 'boolean' ? 'true' : '',
                  }));
                }}
              >
                <option>string</option>
                <option>number</option>
                <option>boolean</option>
              </select>
            </label>
            {valueInput(form.type as Kind)}
            {form.type === 'number' && (
              <div className="form-row">
                {input('Minimum', 'min', 'number', false)}
                {input('Maximum', 'max', 'number', false)}
              </div>
            )}
          </>
        )}
        {dialog === 'edit' && editing && (
          <>
            <p className="modal-note">
              Current value: {JSON.stringify(editing.value)} ·{' '}
              {editing.inherited ? 'Inherited' : 'Local'}
            </p>
            <label>
              Action
              <select value={form.mode} onChange={(e) => update('mode', e.target.value)}>
                <option value="set">Set explicit override</option>
                <option value="inherit">Remove override and inherit</option>
              </select>
            </label>
            {form.mode !== 'inherit' && valueInput(editing.definition.type)}
          </>
        )}
        {dialog === 'rollback' && (
          <p className="modal-note">
            Restore all tenant and setting data from this revision. A new version will be published.
          </p>
        )}
        <label>
          Change reason
          <input
            required
            maxLength={300}
            value={form.reason ?? ''}
            onChange={(e) => update('reason', e.target.value)}
            placeholder="Why are you making this change?"
          />
        </label>
        {stale && (
          <div className="alert bad" role="alert">
            Configuration changed since v{draft.base.snapshot.version}. Close and reopen to review
            the latest values.
          </div>
        )}
        {!stale && error && <div className="alert bad">{error}</div>}
        <div className="modal-actions">
          <button className="secondary" type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || stale}>
            {busy ? 'Publishing…' : 'Publish'}
          </button>
        </div>
      </form>
    </div>
  );
}
