const test = require('node:test');
const assert = require('node:assert/strict');
const { datesExceedingCapacity, newlyConfirmed } = require('../lib/bookings');

const b = (id, status, start, end, date = '2026-08-12') => ({ id, status, eventDate: date, eventTime: start, eventEndTime: end });

test('allows two events at the same time and blocks a third even at another time', () => {
  const rows = [b('A', 'Confirmed', '14:00', '18:00'), b('B', 'Reserved', '14:00', '18:00')];
  assert.deepEqual(datesExceedingCapacity([], rows), []);
  assert.deepEqual(datesExceedingCapacity(rows, [...rows, b('C', 'Inquiry', '09:00', '10:00')]), ['2026-08-12']);
});

test('counts completed events, ignores cancelled and archived events, and checks reactivation', () => {
  const before = [b('A', 'Completed'), b('B', 'Confirmed'), b('C', 'Cancelled'), b('D', 'Archived')];
  assert.deepEqual(datesExceedingCapacity([], before), []);
  for (const inactive of before.slice(2)) {
    const after = before.map((booking) => booking === inactive ? { ...booking, status: 'Reserved' } : booking);
    assert.deepEqual(datesExceedingCapacity(before, after), ['2026-08-12']);
  }
});

test('allows changes within a full day and validates the final state of a batch', () => {
  const [a, other, moved] = [b('A', 'Confirmed'), b('B', 'Reserved'), b('C', 'Reserved', '10:00', '14:00', '2026-08-13')];
  const before = [a, other, moved];
  const after = [a, { ...other, eventTime: '11:00', status: 'Confirmed' }, moved];
  assert.deepEqual(datesExceedingCapacity(before, after), []);
  assert.deepEqual(datesExceedingCapacity(before, [...before.slice(0, 2), { ...moved, eventDate: a.eventDate }]), [a.eventDate]);
  assert.deepEqual(datesExceedingCapacity(before, [a, { ...other, status: 'Cancelled' }, { ...moved, eventDate: a.eventDate }]), []);
});

test('allows legacy overbooked dates to be reduced while blocking new bookings on those dates', () => {
  const before = [b('A', 'Confirmed'), b('B', 'Confirmed'), b('C', 'Reserved'), b('D', 'Reserved')];
  assert.deepEqual(datesExceedingCapacity(before, before.slice(1)), []);
  assert.deepEqual(datesExceedingCapacity(before, [...before.slice(1), b('E', 'Reserved')]), ['2026-08-12']);
});

test('detects newly confirmed bookings', () => {
  assert.deepEqual(newlyConfirmed([b('A', 'Reserved', '10:00', '12:00')], [b('A', 'Confirmed', '10:00', '12:00')]), ['A']);
});
