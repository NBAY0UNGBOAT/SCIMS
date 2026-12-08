const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeState, validateState } = require('../lib/state');

test('sanitizeState never returns password hashes', () => {
  const state = {
    users: [{ id: 1, name: 'Owner', email: 'owner@example.com', passwordHash: 'secret' }],
    customers: [], inquiries: [], quotations: [], bookings: [], staff: [], checklistState: {}, auditLog: [],
  };

  assert.deepEqual(sanitizeState(state).users, [{ id: 1, name: 'Owner', email: 'owner@example.com' }]);
});

test('validateState rejects an unknown top-level field', () => {
  assert.throws(
    () => validateState({ users: [], customers: [], inquiries: [], quotations: [], bookings: [], staff: [], checklistState: {}, auditLog: [], injected: true }),
    /Invalid application state/
  );
});

test('checklist state supports legacy, customized and empty arrays', () => {
  const state = {
    users: [],
    customers: [],
    inquiries: [],
    quotations: [],
    bookings: [],
    staff: [],
    auditLog: [],
    checklistState: {
      'BK-1': [true, false, false, false, false, false],
      'BK-2': [{ id: 2, name: 'Confirm guests', completed: true }],
      'BK-3': [],
    },
  };
  
  assert.deepEqual(validateState(state), state);
});
