const { z } = require('zod');
const bcrypt = require('bcryptjs');
const { canWrite } = require('./access');
const { collectionKeys } = require('./collections');
const { introducedConflicts, newlyConfirmed } = require('./bookings');
const { userSchema } = require('./state');

const mutableCollections = ['users', 'customers', 'inquiries', 'quotations', 'bookings', 'staff', 'checklists'];
const changesSchema = z.strictObject({
  changes: z.array(z.strictObject({
    collection: z.enum(mutableCollections),
    id: z.union([z.int().positive(), z.string().min(1).max(120)]),
    version: z.int().nonnegative().nullable(),
    record: z.record(z.string(), z.unknown()).nullable(),
  })).max(1000),
  audit: z.array(z.strictObject({
    auditId: z.string().min(1).max(120),
    action: z.string().max(300),
    meta: z.string().max(300),
  })).max(1000),
});
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const bookingSchema = z.object({
  eventDate: z.iso.date(),
  eventTime: time.or(z.literal('')).nullish(),
  eventEndTime: time.or(z.literal('')).nullish(),
  status: z.string().min(1),
});

// Defines required fields and valid statuses for inquiry records
const inquirySchema = z.object({
  customerId: z.number().int().positive(),
  customer: z.string().trim().min(1),
  name: z.string().trim().min(1).max(120),
  channel: z.string().trim().min(1),
  eventType: z.string().trim().min(1).max(80),
  date: z.iso.date(),
  guests: z.number().int().positive(),
  venue: z.string().max(200),
  specialRequests: z.string().max(500),
  status: z.enum(['New', 'Cancelled', 'Converted']),
  quoteRef: z.string().regex(/^Q-\d{1,9}$/).optional(),
}).refine(i => i.status === 'Converted' ? !!i.quoteRef : !i.quoteRef);

const checklistSchema = z.object({ items: z.array(z.boolean()).max(50) });
// Record ids are rendered into pages and inline handlers, so only the expected shapes are accepted.
const idPatterns = { bookings: /^BK-\d{1,9}$/, quotations: /^Q-\d{1,9}$/, checklists: /^BK-\d{1,9}$/ };

class StateChangeError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function prepareStateChanges(body, access) {
  const parsed = changesSchema.safeParse(body);
  if (!parsed.success) throw new StateChangeError(422, 'VALIDATION_ERROR', 'Invalid record changes.');
  const seen = new Set();
  const changes = [];
  for (const change of parsed.data.changes) {
    const { collection, id, version, record } = change;
    if (!canWrite(access, collection)) {
           throw new StateChangeError(403, 'FORBIDDEN', 'Your role cannot edit ' + collection + '.');
    }
    if (idPatterns[collection] && !idPatterns[collection].test(id)) {
      throw new StateChangeError(422, 'VALIDATION_ERROR', 'Invalid record id.');
    }
    const key = collectionKeys[collection];
    const numericId = ['users', 'customers', 'inquiries', 'staff'].includes(collection);
    const identity = JSON.stringify([collection, id]);
    if (seen.has(identity) || numericId !== (typeof id === 'number') ||
        (record ? record[key] !== id : version === null)) {
      throw new StateChangeError(422, 'VALIDATION_ERROR', 'Invalid or duplicate record identity.');
    }
    seen.add(identity);
    let document = null;
    if (record) {
      const { _id, _version, ...fields } = record;
      document = fields;
      if (collection === 'bookings' && !bookingSchema.safeParse(fields).success || collection === 'checklists' && !checklistSchema.safeParse(fields).success || collection === 'inquiries' && !inquirySchema.safeParse(fields).success) {
        throw new StateChangeError(422, 'VALIDATION_ERROR', 'Invalid ' + collection + ' record.');
      }
      if (collection === 'users') {
        const { passwordHash, ...account } = fields;
        const validated = userSchema.safeParse(account);
        if (!validated.success) throw new StateChangeError(422, 'VALIDATION_ERROR', 'Invalid user account.');
        const { password, ...user } = validated.data;
        if (version === null && !password) {
          throw new StateChangeError(422, 'PASSWORD_REQUIRED', 'New accounts require a password.');
        }
        document = password ? { ...user, passwordHash: await bcrypt.hash(password, 12) } : user;
      }
    }
    changes.push({ collection, id, version, document });
  }
  return { changes, audit: parsed.data.audit };
}

function staleRecord({ collection, id }) {
  return new StateChangeError(409, 'STALE_RECORD', 'Record ' + id + ' (' + collection + ') changed since you opened it. Review the latest data and try again.');
}

async function checkBookingChanges(db, session, changes, access) {
  if (!changes.length) return;
  const existing = await db.collection('bookings').find({}, { session }).toArray();
  const updated = new Map(existing.map((booking) => [booking.id, booking]));
  for (const { id, document } of changes) {
    if (document) updated.set(id, document);
    else updated.delete(id);
  }
  const incoming = [...updated.values()];
  if (!access.approve && newlyConfirmed(existing, incoming).length) {
    throw new StateChangeError(403, 'FORBIDDEN', 'Your role does not have permission to confirm bookings.');
  }
  const clashes = introducedConflicts(existing, incoming);
  if (clashes.length) {
    throw new StateChangeError(409, 'SCHEDULE_CONFLICT', 'Schedule conflict: ' + clashes.join(', ') + ' overlap another active booking.');
  }
}

async function saveStateChanges(db, session, { changes, audit }, access, actor) {
  // Taking the same write lock before reading bookings prevents concurrent
  // updates to different bookings from both approving the same time slot.
  const { version } = await db.collection('stateWrites').findOneAndUpdate(
    { _id: 'revision' }, { $inc: { version: 1 } }, { upsert: true, returnDocument: 'after', session }
  );
  const records = [];
  for (const change of changes) {
    const collection = db.collection(change.collection);
    const key = { [collectionKeys[change.collection]]: change.id };
    const existing = await collection.findOne(key, { session });
    const currentVersion = existing ? (existing._version ?? 0) : null;
    if (currentVersion !== change.version) throw staleRecord(change);

    if (change.collection === 'users' && change.id === 1 && !change.document) {
      throw new StateChangeError(403, 'FORBIDDEN', 'The original Owner account cannot be deleted.');
    }

    if (change.collection === 'inquiries') {
      if (existing?.status === 'Converted') {
        throw new StateChangeError(403, 'FORBIDDEN', 'Converted inquiries cannot be changed.');
      }
      
      if (change.document) {
        const i = change.document;
        const pending = changes.find(c => c.collection === 'customers' && c.id === i.customerId);
        const customer = pending ? pending.document : await db.collection('customers').findOne({ id: i.customerId }, { session });
        
        if (!customer) throw new StateChangeError(422, 'VALIDATION_ERROR', 'Customer does not exist.');
        
        if (i.status === 'Converted' && ((existing && !['New', 'Cancelled'].includes(existing.status)) || !changes.some(c => c.collection === 'quotations' && c.version === null && c.id === i.quoteRef && c.document?.inquiryId === change.id && c.document.customerId === i.customerId))) {
          throw new StateChangeError(422, 'VALIDATION_ERROR', 'Invalid inquiry conversion.');
        }
      }
    }
    
    if (change.collection === 'quotations' && change.version === null && change.document?.inquiryId != null && !changes.some(c => c.collection === 'inquiries' && c.id === change.document.inquiryId && c.document?.status === 'Converted' && c.document.quoteRef === change.id && c.document.customerId === change.document.customerId)) {
      throw new StateChangeError(422, 'VALIDATION_ERROR', 'Invalid inquiry reference.');
    }

    records.push({ ...change, collectionHandle: collection, existing });
  }
  await checkBookingChanges(db, session, changes.filter(({ collection }) => collection === 'bookings'), access);
  for (const { collection, collectionHandle, existing, document } of records) {
    const options = { session };
    if (!document) {
      await collectionHandle.deleteOne({ _id: existing._id }, options);
      continue;
    }
    const replacement = { ...document, _version: version };
    if (collection === 'users') {
      replacement.passwordHash ??= existing?.passwordHash;
      if (!replacement.passwordHash) {
        throw new StateChangeError(422, 'PASSWORD_REQUIRED', 'This account requires a password.');
      }
    }
    if (existing) await collectionHandle.replaceOne({ _id: existing._id }, replacement, options);
    else await collectionHandle.insertOne(replacement, options);
  }
  if (audit.length) {
    const time = new Date().toISOString();
    await db.collection('auditLogs').bulkWrite(audit.map(({ auditId, action, meta }) => ({
      updateOne: { filter: { auditId }, update: { $setOnInsert: { actor, action, meta, time } }, upsert: true },
    })), { session });
  }
  return { version };
}

module.exports = { mutableCollections, StateChangeError, prepareStateChanges, saveStateChanges };
