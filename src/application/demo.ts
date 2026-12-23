import { immutable, initialRevision, type Revision } from '../core/model.js';

// Opt in on a fresh workspace only. Leave normal migration seeds and imported history intact.
export function demoRevision(): Revision {
  const first = initialRevision();
  const { definitions, overrides } = first.snapshot;
  return {
    ...first,
    reason: 'Initialize booking environments',
    snapshot: immutable({
      version: 1,
      tenants: [
        { id: 'global', name: 'Global', parentId: null },
        { id: 'northstar', name: 'Northstar', parentId: 'global' },
        { id: 'blr', name: 'Development', parentId: 'northstar' },
        { id: 'ns-stage', name: 'Staging', parentId: 'northstar' },
        { id: 'mum', name: 'Production', parentId: 'northstar' },
        { id: 'horizon', name: 'Horizon', parentId: 'global' },
        { id: 'hz-dev', name: 'Development', parentId: 'horizon' },
        { id: 'hz-stage', name: 'Staging', parentId: 'horizon' },
        { id: 'hz-prod', name: 'Production', parentId: 'horizon' },
      ],
      definitions: [
        ...definitions,
        {
          key: 'api.timeoutMs',
          type: 'number',
          defaultValue: 3000,
          min: 100,
          max: 30000,
          description: 'Booking service request timeout in milliseconds',
        },
        {
          key: 'features.waitlist',
          type: 'boolean',
          defaultValue: false,
          description: 'Allow waitlists for sold-out departures',
        },
        {
          key: 'maintenance.message',
          type: 'string',
          defaultValue: '',
          description: 'Optional service notice for travelers',
        },
      ],
      overrides: [
        ...overrides,
        { tenantId: 'northstar', key: 'booking.maxPassengers', value: 8 },
        { tenantId: 'northstar', key: 'support.region', value: 'IN-WEST' },
        { tenantId: 'mum', key: 'api.timeoutMs', value: 1800 },
        { tenantId: 'mum', key: 'retry.maxAttempts', value: 2 },
        { tenantId: 'ns-stage', key: 'features.waitlist', value: true },
        { tenantId: 'ns-stage', key: 'maintenance.message', value: 'Test bookings only' },
        { tenantId: 'blr', key: 'retry.maxAttempts', value: 0 },
        { tenantId: 'hz-dev', key: 'booking.enabled', value: false },
        { tenantId: 'hz-prod', key: 'features.waitlist', value: true },
      ],
    }),
  };
}
