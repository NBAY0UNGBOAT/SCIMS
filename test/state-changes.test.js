const test = require('node:test');
const assert = require('node:assert/strict');
const { accessFor } = require('../lib/access');
const { prepareStateChanges, saveStateChanges } = require('../lib/state-changes');

const operations = accessFor('Operations Manager');
const sales = accessFor('Sales Executive');
const booking = (id, eventDate) => ({ id, eventDate, eventTime: '10:00', eventEndTime: '14:00', status: 'Reserved' });
const change = (record, version = 0) => ({ collection: 'bookings', id: record.id, record, version });

function database(bookings, quotations = []) {
  const documents = new Map(bookings.map((record) => [record.id, { ...record, _id: record.id }]));
  const quotes = new Map(quotations.map((record) => [record.id, { ...record, _id: record.id }]));
  let version = 0;
  return {
    documents,
    quotes,
    collection(name) {
      if (name === 'stateWrites') return { findOneAndUpdate: async () => ({ version: ++version }) };
      assert.ok(['bookings', 'quotations'].includes(name));
      const rows = name === 'bookings' ? documents : quotes;
      return {
        find: () => ({ toArray: async () => [...rows.values()] }),
        findOne: async (query) => [...rows.values()].find(record => Object.entries(query).every(([key, value]) => record[key] === value)) ?? null,
        insertOne: async (record) => rows.set(record.id, { ...record, _id: record.id }),
        replaceOne: async ({ _id }, record) => rows.set(_id, { ...record, _id }),
      };
    },
  };
}

async function save(db, changes, access = operations) {
  const body = await prepareStateChanges({ changes, audit: [] }, access);
  return saveStateChanges(db, {}, body, access, 'Test user');
}

test('saves different bookings from the same old snapshot without replacing either edit', async () => {
  const a = booking('BK-1006', '2026-09-01');
  const b = booking('BK-1007', '2026-09-02');
  const db = database([a, b]);
  await save(db, [change({ ...a, eventTime: '11:00' })]);
  await save(db, [change({ ...b, eventTime: '12:00' })]);
  assert.equal(db.documents.get(a.id).eventTime, '11:00');
  assert.equal(db.documents.get(b.id).eventTime, '12:00');
});

test('rejects a stale edit before attempting any writes to the records in its batch', async () => {
  const a = booking('BK-1006', '2026-09-01');
  const b = booking('BK-1007', '2026-09-02');
  const db = database([a, b]);
  const { version } = await save(db, [change({ ...a, eventTime: '11:00' })]);
  await assert.rejects(
    save(db, [change({ ...b, eventTime: '12:00' }), change({ ...a, eventTime: '13:00' })]),
    { status: 409, code: 'STALE_RECORD' }
  );
  assert.equal(db.documents.get(b.id).eventTime, '10:00');
  assert.equal(db.documents.get(a.id).eventTime, '11:00');
  await save(db, [change({ ...a, eventTime: '13:00' }, version)]);
  assert.equal(db.documents.get(a.id).eventTime, '13:00');
});

test('rejects a second creation with the same record ID', async () => {
  const a = booking('BK-1006', '2026-09-01');
  const db = database([]);
  await save(db, [change(a, null)]);
  await assert.rejects(save(db, [change({ ...a, eventTime: '13:00' }, null)]), { status: 409, code: 'STALE_RECORD' });
  assert.equal(db.documents.get(a.id).eventTime, '10:00');
});

test('edits booking times on a full date and rejects an end time before or equal to the start', async () => {
  const date = '2026-12-14';
  const a = booking('BK-1006', date);
  const b = booking('BK-1007', date);
  const db = database([a, b]);
  for (const eventEndTime of ['09:00', '10:00']) {
    await assert.rejects(save(db, [change({ ...a, eventEndTime })]), { status: 422, code: 'VALIDATION_ERROR' });
  }
  await save(db, [change({ ...a, eventTime: '11:00', eventEndTime: '15:00' })]);
  assert.equal(db.documents.get(a.id).eventTime, '11:00');
  assert.equal(db.documents.get(a.id).eventEndTime, '15:00');
  assert.equal(db.documents.get(a.id).eventDate, date);
});

test('moves a reserved booking to ongoing preparation with two overlapping events on the date', async () => {
  const date = '2026-12-18';
  const first = { ...booking('BK-1011', date), eventTime: '17:00', eventEndTime: '22:00' };
  const second = { ...booking('BK-1012', date), eventTime: '17:00', eventEndTime: '23:00' };
  const db = database([first, second]);
  await save(db, [change({ ...second, status: 'Ongoing Preparation' })]);
  assert.equal(db.documents.get(second.id).status, 'Ongoing Preparation');
  assert.equal(db.documents.get(first.id).status, 'Reserved');
  assert.equal(db.documents.size, 2);
});

test('validates new booking approvals against current records and the acting role', async () => {
  const a = booking('BK-1006', '2026-09-01');
  const b = booking('BK-1007', '2026-09-02');
  const db = database([a, b]);
  await assert.rejects(save(db, [change({ ...a, status: 'Confirmed' })], sales), { status: 403, code: 'FORBIDDEN' });
  await save(db, [change({ ...a, status: 'Confirmed' })]);
  await save(db, [change({ ...b, status: 'Confirmed', eventDate: a.eventDate })]);
  assert.equal(db.documents.get(b.id).eventDate, a.eventDate);
});

test('rechecks capacity at save time for distinct IDs and rejects whole over-capacity batches', async () => {
  const date = '2026-09-01';
  const a = booking('BK-1006', date);
  const b = booking('BK-1007', date);
  const c = { ...booking('BK-1008', date), status: 'Inquiry' };
  const db = database([a]);
  const error = { status: 409, code: 'DAILY_BOOKING_LIMIT' };
  await assert.rejects(save(db, [change(b, null), change(c, null)]), error);
  assert.equal(db.documents.size, 1);
  await save(db, [change(b, null)]);
  await assert.rejects(save(db, [change(c, null)]), error);
  assert.equal(db.documents.size, 2);
});

test('rejects record ids that are not the expected shape', async () => {
  const hostile = { changes: [{ collection: 'bookings', id: "x');alert(1)//", version: null, record: { id: "x');alert(1)//", eventDate: '2026-08-12', status: 'Inquiry' } }], audit: [] };
  await assert.rejects(() => prepareStateChanges(hostile, accessFor('Owner')), { status: 422 });
});

test('changes an unbooked quotation date without reserving capacity and rejects booking from an older date', async () => {
  const originalDate = '2026-12-14';
  const newDate = '2026-12-15';
  const quote = { id: 'Q-2206', status: 'Accepted', eventDate: originalDate, inquiryId: 4 };
  const db = database([booking('BK-1006', newDate), booking('BK-1007', newDate)], [quote]);
  const quoteChange = date => ({ collection: 'quotations', id: quote.id, version: 0, record: { ...quote, eventDate: date } });
  const proposedBooking = { ...booking('BK-1008', originalDate), quoteRef: quote.id };

  await assert.rejects(save(db, [quoteChange('2026-02-30')], sales), { status: 422, code: 'VALIDATION_ERROR' });
  await save(db, [quoteChange(newDate)], sales);
  assert.equal(db.quotes.get(quote.id).eventDate, newDate);
  assert.equal(db.quotes.get(quote.id).status, 'Accepted');
  assert.equal(db.quotes.get(quote.id).inquiryId, 4);
  await assert.rejects(save(db, [change(proposedBooking, null)], sales), { status: 409, code: 'QUOTATION_DATE_CHANGED' });
  await assert.rejects(save(db, [change({ ...proposedBooking, eventDate: newDate }, null)], sales), { status: 409, code: 'DAILY_BOOKING_LIMIT' });
  assert.equal(db.documents.size, 2);
});

test('protects quotations that became booked and lets the linked booking be rescheduled', async () => {
  const quote = { id: 'Q-2206', status: 'Accepted', eventDate: '2026-12-14' };
  const reservation = { ...booking('BK-1006', quote.eventDate), quoteRef: quote.id };
  const db = database([], [quote]);
  const { version } = await save(db, [change(reservation, null)], sales);
  const newDate = '2026-12-15';
  await assert.rejects(save(db, [{
    collection: 'quotations', id: quote.id, version: 0, record: { ...quote, eventDate: newDate },
  }], sales), { status: 409, code: 'QUOTATION_ALREADY_BOOKED' });
  await save(db, [change({ ...reservation, eventDate: newDate }, version)]);
  assert.equal(db.documents.get(reservation.id).eventDate, newDate);
});

test('checklist changes validate custom items and existing write permissions', async () => {
  const item = {
    id: 1,
    name: 'Confirm guests',
    completed: false
  };
  
  const body = items => ({
    changes: [{
      collection: 'checklists',
      id: 'BK-1',
      version: 0,
      record: { bookingId: 'BK-1', items }
    }],
    audit: []
  });
  
  for (const items of [[item], [], [true, false]]) {
    const prepared = await prepareStateChanges(body(items), operations);
    assert.deepEqual(prepared.changes[0].document.items, items);
  }
  
  for (const items of [
    [{ ...item, name: '   ' }],
    [{ ...item, name: 'x'.repeat(121) }],
    [item, { ...item, id: 2, name: 'CONFIRM GUESTS' }],
    [item, { ...item, name: 'Other task' }],
    [{ ...item, completed: 'true' }],
    [true, item],
    Array.from({ length: 51 }, (_, i) => ({
      id: i + 1,
      name: 'Task ' + i,
      completed: false
    })),
  ]) {
    await assert.rejects(prepareStateChanges(body(items), operations), {
      status: 422,
      code: 'VALIDATION_ERROR'
    });
  }
  
  await assert.rejects(prepareStateChanges(body([item]), sales), {
    status: 403,
    code: 'FORBIDDEN'
  });
});
