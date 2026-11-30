const jwt = require('jsonwebtoken');

function cookieValue(request, name) {
  return request.headers.cookie?.split(';').map((value) => value.trim()).find((value) => value.startsWith(`${name}=`))?.slice(name.length + 1);
}

// Verifies the login cookie, then re-checks the account in the database on every
// request, so a deactivated user or a changed role takes effect immediately
// instead of when the 8-hour token expires.
function createAuth({ secret, cookieName, findUser }) {
  return async function auth(request, response, next) {
    let claims;
    try {
      claims = jwt.verify(cookieValue(request, cookieName), secret);
    } catch {
      return response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } });
    }
    try {
      const user = await findUser(claims.id);
      if (!user || user.status !== 'Active') {
        return response.status(401).json({ error: { code: 'SESSION_ENDED', message: 'Your account is no longer active. Please sign in again.' } });
      }
      request.user = { id: user.id, name: user.name, role: user.role };
      next();
    } catch (error) { next(error); }
  };
}

module.exports = { createAuth };
