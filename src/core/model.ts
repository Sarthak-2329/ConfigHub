export type Value = string | number | boolean;
export type Kind = 'string' | 'number' | 'boolean';
export type Tenant = Readonly<{ id: string; name: string; parentId: string | null }>;
export type Definition = Readonly<{
  key: string;
  type: Kind;
  defaultValue: Value;
  description: string;
  min?: number;
  max?: number;
}>;
export type Override = Readonly<{ tenantId: string; key: string; value: Value }>;
export type Snapshot = {
  readonly version: number;
  readonly tenants: readonly Tenant[];
  readonly definitions: readonly Definition[];
  readonly overrides: readonly Override[];
};
export type Change =
  | { kind: 'tenant'; tenant: Tenant }
  | { kind: 'definition'; definition: Definition }
  | { kind: 'revise'; definition: Definition }
  | { kind: 'set'; tenantId: string; key: string; value: Value }
  | { kind: 'unset'; tenantId: string; key: string };
export type Revision = {
  version: number;
  parentVersion: number | null;
  author: string;
  reason: string;
  timestamp: string;
  snapshot: Snapshot;
};
export type Effective = {
  key: string;
  value: Value;
  source: string | null;
  inherited: boolean;
  definition: Definition;
};

type Failure = 'invalid' | 'missing' | 'conflict';
export class DomainError extends Error {
  constructor(
    message: string,
    public readonly kind: Failure = 'invalid',
  ) {
    super(message);
  }
}
export function check(value: unknown, message: string, kind?: Failure): asserts value {
  if (!value) throw new DomainError(message, kind);
}

function record(input: unknown): asserts input is Record<string, unknown> {
  check(input && typeof input === 'object' && !Array.isArray(input), 'Expected an object');
}
export function fields(
  input: unknown,
  allowed: string[],
): asserts input is Record<string, unknown> {
  record(input);
  check(
    Object.keys(input).every((key) => allowed.includes(key)),
    'Expected an object with only supported fields',
  );
}
export function identifier(id: unknown): asserts id is string {
  check(
    typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(id),
    'Invalid tenant identifier or setting key',
  );
}
// JSONB cannot represent NUL or unpaired surrogates. Enforce the same rules in memory.
export function validText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !/[\0\uD800-\uDFFF]/u.test(value);
}
export function versionNumber(value: unknown): asserts value is number {
  check(
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0,
    'Expected a positive safe integer version',
  );
}
export function nextVersion(current: number) {
  versionNumber(current);
  versionNumber(current + 1);
  return current + 1;
}
export function validateValue(
  d: Pick<Definition, 'key' | 'type' | 'min' | 'max'>,
  value: unknown,
): asserts value is Value {
  check(typeof value === d.type, `${d.key} requires a ${d.type} value`);
  if (typeof value === 'number') {
    check(Number.isFinite(value), 'Number must be finite');
    check(d.min === undefined || value >= d.min, `${d.key} must be at least ${d.min}`);
    check(d.max === undefined || value <= d.max, `${d.key} must be at most ${d.max}`);
  }
  if (typeof value === 'string')
    check(validText(value, 4000), 'Expected valid text of at most 4000 characters');
}

function tenant(input: unknown): Tenant {
  fields(input, ['id', 'name', 'parentId']);
  const { id, name, parentId } = input;
  identifier(id);
  if (parentId !== null) identifier(parentId);
  check(validText(name, 100) && name.trim(), 'Invalid tenant name');
  return { id, name: name.trim(), parentId };
}

function definition(input: unknown): Definition {
  fields(input, ['key', 'description', 'defaultValue', 'type', 'min', 'max']);
  const { key, description, type, defaultValue, min, max } = input;
  identifier(key);
  check(type === 'string' || type === 'boolean' || type === 'number', 'Invalid definition type');
  check(validText(description, 500), 'Invalid description');
  check(
    min === undefined || (type === 'number' && typeof min === 'number' && Number.isFinite(min)),
    'Invalid minimum',
  );
  check(
    max === undefined || (type === 'number' && typeof max === 'number' && Number.isFinite(max)),
    'Invalid maximum',
  );
  check(min === undefined || max === undefined || min <= max, 'Minimum exceeds maximum');
  const constraints: Pick<Definition, 'key' | 'type' | 'min' | 'max'> = {
    key,
    type,
    ...(min !== undefined && { min }),
    ...(max !== undefined && { max }),
  };
  validateValue(constraints, defaultValue);
  return { ...constraints, description, defaultValue };
}

export function immutable(snapshot: Snapshot): Snapshot {
  for (const rows of [snapshot.tenants, snapshot.definitions, snapshot.overrides]) {
    rows.forEach(Object.freeze);
    Object.freeze(rows);
  }
  return Object.freeze(snapshot);
}

export function applyChanges(previous: Snapshot, changes: unknown): Snapshot {
  check(
    Array.isArray(changes) && changes.length > 0 && changes.length <= 100,
    'Provide 1–100 changes',
  );
  const tenants = structuredClone([...previous.tenants]);
  const definitions = structuredClone([...previous.definitions]);
  let overrides = structuredClone([...previous.overrides]);
  for (const change of changes as unknown[]) {
    record(change);
    switch (change.kind) {
      case 'tenant': {
        fields(change, ['kind', 'tenant']);
        const t = tenant(change.tenant);
        check(!tenants.some((x) => x.id === t.id), 'Tenant already exists', 'conflict');
        check(t.parentId !== null, 'Cannot create another root');
        check(
          tenants.some((x) => x.id === t.parentId),
          'Parent tenant not found',
          'missing',
        );
        tenants.push(t);
        break;
      }
      case 'definition': {
        fields(change, ['kind', 'definition']);
        const d = definition(change.definition);
        check(!definitions.some((x) => x.key === d.key), 'Setting already exists', 'conflict');
        definitions.push(d);
        break;
      }
      case 'revise': {
        fields(change, ['kind', 'definition']);
        const d = definition(change.definition);
        const index = definitions.findIndex((row) => row.key === d.key);
        check(index >= 0, 'Setting not found', 'missing');
        check(
          definitions[index].type === d.type,
          'Changing a setting type is unsupported. Add a new key.',
        );
        for (const row of overrides) if (row.key === d.key) validateValue(d, row.value);
        definitions[index] = d;
        break;
      }
      case 'remove-definition':
        throw new DomainError('Removing a definition is unsupported. Retire consumers first.');
      case 'set':
      case 'unset': {
        fields(
          change,
          change.kind === 'set'
            ? ['kind', 'tenantId', 'key', 'value']
            : ['kind', 'tenantId', 'key'],
        );
        const { tenantId, key, value } = change;
        identifier(tenantId);
        identifier(key);
        check(
          tenants.some((x) => x.id === tenantId),
          'Tenant not found',
          'missing',
        );
        const d = definitions.find((x) => x.key === key);
        check(d, 'Setting not found', 'missing');
        overrides = overrides.filter((x) => !(x.tenantId === tenantId && x.key === key));
        if (change.kind === 'set') {
          validateValue(d, value);
          overrides.push({ tenantId, key, value });
        }
        break;
      }
      default:
        throw new DomainError('Unknown change kind');
    }
  }
  return immutable({ version: nextVersion(previous.version), tenants, definitions, overrides });
}

// Index only validated primitives and owned definitions. No references to caller-owned rows escape.
export class Resolver {
  readonly version: number;
  private readonly parents = new Map<string, string | null>();
  private readonly definitions = new Map<string, Definition>();
  private readonly overrides = new Map<string, Map<string, Value>>();
  constructor(snapshot: unknown) {
    fields(snapshot, ['version', 'tenants', 'definitions', 'overrides']);
    const { version, tenants, definitions, overrides } = snapshot;
    versionNumber(version);
    this.version = version;
    check(
      Array.isArray(tenants) && Array.isArray(definitions) && Array.isArray(overrides),
      'Invalid snapshot',
    );
    for (const row of tenants) {
      const t = tenant(row);
      check(!this.parents.has(t.id), 'Duplicate tenant');
      this.parents.set(t.id, t.parentId);
    }
    this.checkHierarchy();
    for (const row of definitions) {
      const d = definition(row);
      check(!this.definitions.has(d.key), 'Duplicate setting');
      this.definitions.set(d.key, Object.freeze(d));
    }
    for (const row of overrides as unknown[]) {
      fields(row, ['tenantId', 'key', 'value']);
      const { tenantId, key, value } = row;
      identifier(tenantId);
      identifier(key);
      const d = this.definitions.get(key);
      check(this.parents.has(tenantId) && d, 'Invalid override reference');
      validateValue(d, value);
      const values = this.overrides.get(tenantId) ?? new Map<string, Value>();
      check(!values.has(key), 'Duplicate override');
      values.set(key, value);
      this.overrides.set(tenantId, values);
    }
  }
  private checkHierarchy() {
    const verified = new Set<string>();
    const roots = [...this.parents.values()].filter((parent) => parent === null);
    check(roots.length === 1, 'Expected one root tenant');
    for (const id of this.parents.keys()) {
      const path = new Set<string>();
      let current: string | null = id;
      while (current !== null && !verified.has(current)) {
        check(!path.has(current), 'Invalid hierarchy cycle');
        path.add(current);
        const parent: string | null | undefined = this.parents.get(current);
        check(parent !== undefined, 'Missing parent tenant');
        current = parent;
      }
      for (const item of path) verified.add(item);
    }
  }
  requireTenant(tenantId: string) {
    identifier(tenantId);
    check(this.parents.has(tenantId), 'Tenant not found', 'missing');
  }
  resolve(tenantId: string, key: string): Effective {
    this.requireTenant(tenantId);
    identifier(key);
    const definition = this.definitions.get(key);
    check(definition, 'Setting not found', 'missing');
    let current: string | null = tenantId;
    while (current !== null) {
      const value = this.overrides.get(current)?.get(key);
      if (value !== undefined)
        return { key, value, source: current, inherited: current !== tenantId, definition };
      current = this.parents.get(current)!;
    }
    return { key, value: definition.defaultValue, source: null, inherited: true, definition };
  }
  all(tenantId: string) {
    this.requireTenant(tenantId);
    return Array.from(this.definitions.keys(), (key) => this.resolve(tenantId, key));
  }
}
export const seed: Snapshot = immutable({
  version: 1,
  tenants: [
    { id: 'global', name: 'Global', parentId: null },
    { id: 'northstar', name: 'Northstar', parentId: 'global' },
    { id: 'blr', name: 'Bangalore', parentId: 'northstar' },
    { id: 'mum', name: 'Mumbai', parentId: 'northstar' },
    { id: 'horizon', name: 'Horizon', parentId: 'global' },
  ],
  definitions: [
    {
      key: 'booking.cutoffMinutes',
      type: 'number',
      defaultValue: 60,
      description: 'Minutes before booking closes',
      min: 0,
      max: 180,
    },
    {
      key: 'booking.enabled',
      type: 'boolean',
      defaultValue: true,
      description: 'Enable new bookings',
    },
    {
      key: 'booking.maxPassengers',
      type: 'number',
      defaultValue: 4,
      description: 'Maximum passengers per booking',
      min: 1,
      max: 20,
    },
    {
      key: 'support.region',
      type: 'string',
      defaultValue: 'IN',
      description: 'Support region routing',
    },
    {
      key: 'retry.maxAttempts',
      type: 'number',
      defaultValue: 3,
      description: 'Request retry limit',
      min: 0,
      max: 10,
    },
  ],
  overrides: [
    { tenantId: 'northstar', key: 'booking.cutoffMinutes', value: 45 },
    { tenantId: 'blr', key: 'booking.cutoffMinutes', value: 30 },
    { tenantId: 'horizon', key: 'booking.maxPassengers', value: 6 },
  ],
});
export const initialRevision = (): Revision => ({
  version: 1,
  parentVersion: null,
  author: 'system',
  reason: 'Initial demo configuration',
  timestamp: new Date().toISOString(),
  snapshot: seed,
});
