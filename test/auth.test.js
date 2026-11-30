const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { createAuth } = require('../lib/auth');

const secret = 'test-secret';
const run = async (users, cookie) => {
  const auth = createAuth({ secret, cookieName: 'sid', findUser: async (id) => users[id] });
  const result = {};
  const response = { status(code) { result.status = code; return this; }, json(body) { result.body = body; return this; } };
  const request = { headers: { cookie } };
  await auth(request, response, () => { result.next = true; });
  return { ...result, user: request.user };
};
const token = (id, role = 'Owner') => `sid=${jwt.sign({ id, role }, secret)}`;

test('uses the current role from the database, not the one in the token', async () => {
  const result = await run({ 1: { id: 1, name: 'Ana', role: 'Kitchen Manager', status: 'Active' } }, token(1, 'Owner'));
  assert.equal(result.next, true);
  assert.equal(result.user.role, 'Kitchen Manager');
});

test('rejects deactivated or deleted accounts even with a valid token', async () => {
  assert.equal((await run({ 1: { id: 1, name: 'Ana', role: 'Owner', status: 'Deactivated' } }, token(1))).status, 401);
  assert.equal((await run({}, token(2))).body.error.code, 'SESSION_ENDED');
});

test('rejects missing or forged cookies', async () => {
  assert.equal((await run({}, undefined)).status, 401);
  assert.equal((await run({}, 'sid=' + jwt.sign({ id: 1 }, 'wrong'))).status, 401);
});
