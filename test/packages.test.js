const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_PACKAGES, packageSchema, packageTotal } = require('../lib/packages');
const { accessFor, canWrite } = require('../lib/access');

test('default packages keep the original prices and totals', () => {
  assert.equal(packageTotal(DEFAULT_PACKAGES[0], 200), 5000 + 850 * 200);
  assert.equal(packageTotal(DEFAULT_PACKAGES[2], 100), 12000 + 1450 * 100);
  for (const pkg of DEFAULT_PACKAGES) assert.ok(packageSchema.safeParse(pkg).success);
});

test('only admin roles can edit packages, but sales and accounting can see them', () => {
  assert.equal(canWrite(accessFor('Owner'), 'packages'), true);
  assert.equal(canWrite(accessFor('Sales Executive'), 'packages'), false);
  assert.ok(accessFor('Sales Executive').tabs.includes('3-packages'));
  assert.ok(accessFor('Accounting Staff').tabs.includes('3-packages'));
  assert.ok(!accessFor('Kitchen Manager').tabs.includes('3-packages'));
});
