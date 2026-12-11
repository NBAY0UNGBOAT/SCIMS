require('dotenv').config();

const { database, closeDatabase, withTransaction } = require('./lib/db');
const { collectionDocuments, collectionKeys } = require('./lib/collections');
const { checkBookingCapacity, lockStateWrites } = require('./lib/state-changes');

const migrationId = 'app-state-to-collections-v1';

async function replaceDocuments(db, session, collectionName, documents) {
  if (!documents.length) return;
  const key = collectionKeys[collectionName];
  await db.collection(collectionName).bulkWrite(documents.map((document) => ({
    replaceOne: { filter: { [key]: document[key] }, replacement: document, upsert: true },
  })), { session });
}

async function migrate() {
  const db = await database();
  if (await db.collection('migrations').findOne({ _id: migrationId })) {
    console.log('Migration already completed. The app_state backup remains untouched.');
    return;
  }
  const source = await db.collection('app_state').findOne({ _id: 'current' });
  if (!source) throw new Error('No app_state document found to migrate.');

  const documents = collectionDocuments(source);
  await Promise.all([
    db.collection('users').createIndex({ email: 1 }, { unique: true }),
    db.collection('customers').createIndex({ id: 1 }, { unique: true }),
    db.collection('quotations').createIndex({ id: 1 }, { unique: true }),
    db.collection('packages').createIndex({ id: 1 }, { unique: true }),
    db.collection('bookings').createIndex({ id: 1 }, { unique: true }),
    db.collection('bookings').createIndex({ eventDate: 1 }),
    db.collection('auditLogs').createIndex({ auditId: 1 }, { unique: true }),
  ]);
  const migrated = await withTransaction(async (db, session) => {
    await lockStateWrites(db, session);
    if (await db.collection('migrations').findOne({ _id: migrationId }, { session })) return false;
    const existing = await db.collection('bookings').find({}, { session }).toArray();
    const incoming = new Map([...existing, ...documents.bookings].map((booking) => [booking.id, booking]));
    checkBookingCapacity(existing, [...incoming.values()]);
    for (const [collectionName, entries] of Object.entries(documents)) {
      await replaceDocuments(db, session, collectionName, entries);
    }
    await db.collection('migrations').insertOne({ _id: migrationId, migratedAt: new Date(), source: 'app_state/current' }, { session });
    return true;
  });
  const count = Object.values(documents).reduce((total, entries) => total + entries.length, 0);
  console.log(migrated ? `Migrated ${count} records into separate collections. app_state was retained as a backup.`
    : 'Migration already completed. The app_state backup remains untouched.');
}

migrate().catch((error) => {
  console.error('Migration failed:', error.message);
  process.exitCode = 1;
}).finally(closeDatabase);
