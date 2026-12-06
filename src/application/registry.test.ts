import { it, expect } from 'vitest';
import { indexPorts, workerKey } from './registry.js';
it('isolates namespaces and rejects duplicate registrations', () => {
  expect(workerKey({ agent: 'A:', sessionId: 'x' })).not.toBe(
    workerKey({ agent: 'A', sessionId: ':x' }),
  );
  expect(() => indexPorts([{ id: 'A' }, { id: 'A' }])).toThrow();
  expect(indexPorts([{ id: 'A' }]).get('other')).toBeUndefined();
});
