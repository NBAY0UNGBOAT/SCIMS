const { z } = require('zod');

// Starting prices. After the first start the live prices are kept in the packages collection
// and can be changed by roles that may edit packages.
const DEFAULT_PACKAGES = [
  { id: 'Silver', base: 5000, perHead: 850 },
  { id: 'Gold', base: 8000, perHead: 1150 },
  { id: 'Platinum', base: 12000, perHead: 1450 },
];

const packageIdPattern = /^[A-Za-z][A-Za-z0-9 -]{0,29}$/;
const packageSchema = z.strictObject({
  id: z.string().regex(packageIdPattern),
  base: z.int().min(0).max(10_000_000),
  perHead: z.int().min(0).max(1_000_000),
});

const packageTotal = (pkg, guests) => pkg.base + pkg.perHead * guests;

let ready;
// Adds the default packages the first time the server sees a database without them.
function ensureDefaultPackages(db) {
  ready ??= (async () => {
    const packages = db.collection('packages');
    await packages.createIndex({ id: 1 }, { unique: true });
    await packages.bulkWrite(DEFAULT_PACKAGES.map((pkg) => ({
      updateOne: { filter: { id: pkg.id }, update: { $setOnInsert: pkg }, upsert: true },
    })));
  })().catch((error) => { ready = undefined; throw error; });
  return ready;
}

module.exports = { DEFAULT_PACKAGES, packageIdPattern, packageSchema, packageTotal, ensureDefaultPackages };
