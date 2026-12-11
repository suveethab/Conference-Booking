const { verifyToken } = require('../auth/token');

/**
 * Role-based access helper for Employee and Facility Admin users.
 * Resolves the acting user from Bearer token first, or 'x-user-id' header.
 */
function resolveActor(db, headers = {}) {
  const authHeader = headers.authorization || headers.Authorization;
  if (authHeader && String(authHeader).startsWith('Bearer ')) {
    const token = String(authHeader).slice(7).trim();
    const claims = verifyToken(token);
    if (!claims || !claims.sub) {
      const err = new Error('Invalid or expired authentication token.');
      err.statusCode = 401;
      throw err;
    }
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(claims.sub);
    if (!user) {
      const err = new Error('Authenticated user no longer exists.');
      err.statusCode = 401;
      throw err;
    }
    return mapUser(user);
  }

  const requestedId = headers['x-user-id'];
  if (requestedId) {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(String(requestedId));
    if (!user) {
      const err = new Error(`Unknown user '${requestedId}'.`);
      err.statusCode = 401;
      throw err;
    }
    return mapUser(user);
  }

  const fallback = db
    .prepare("SELECT * FROM users WHERE role = 'EMPLOYEE' ORDER BY created_at ASC LIMIT 1")
    .get();
  if (!fallback) {
    const err = new Error('No users seeded in database.');
    err.statusCode = 500;
    throw err;
  }
  return mapUser(fallback);
}

function requireAdmin(actor) {
  if (!actor || actor.role !== 'FACILITY_ADMIN') {
    const err = new Error('Facility Admin privileges are required for this operation.');
    err.statusCode = 403;
    throw err;
  }
}

function mapUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    department: row.department,
    createdAt: row.created_at,
  };
}

module.exports = {
  resolveActor,
  requireAdmin,
  mapUser,
};
