const crypto = require('node:crypto');
const { hashPassword, verifyPassword } = require('./password');
const { createToken, verifyToken } = require('./token');
const { mapUser } = require('../middleware/auth');

/**
 * Authentication Service handling Registration, Login, and Token verification
 * for Employee and Facility Admin roles.
 */
class AuthService {
  constructor(db, eventBus = null) {
    this.db = db;
    this.eventBus = eventBus;
  }

  register({ name, email, password, role = 'EMPLOYEE', department = 'Engineering' }) {
    const cleanName = String(name || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPassword = String(password || '');
    const normalizedRole = String(role || 'EMPLOYEE').toUpperCase();
    const cleanDept = String(department || 'Engineering').trim();

    if (!cleanName || !cleanEmail || !cleanPassword) {
      const err = new Error('Name, email, and password are required.');
      err.statusCode = 400;
      throw err;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      const err = new Error('Please enter a valid email address.');
      err.statusCode = 400;
      throw err;
    }

    if (cleanPassword.length < 6) {
      const err = new Error('Password must be at least 6 characters long.');
      err.statusCode = 400;
      throw err;
    }

    if (!['EMPLOYEE', 'FACILITY_ADMIN'].includes(normalizedRole)) {
      const err = new Error("Role must be 'EMPLOYEE' or 'FACILITY_ADMIN'.");
      err.statusCode = 400;
      throw err;
    }

    const existing = this.db
      .prepare('SELECT id FROM users WHERE LOWER(email) = ?')
      .get(cleanEmail);
    if (existing) {
      const err = new Error(`An account with email '${cleanEmail}' already exists.`);
      err.statusCode = 409;
      throw err;
    }

    const id = `user-${normalizedRole === 'FACILITY_ADMIN' ? 'admin' : 'emp'}-${crypto
      .randomUUID()
      .slice(0, 6)}`;
    const nowIso = new Date().toISOString();
    const passwordHash = hashPassword(cleanPassword);

    this.db
      .prepare(
        `INSERT INTO users (id, name, email, role, department, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, cleanName, cleanEmail, normalizedRole, cleanDept, passwordHash, nowIso);

    const userRow = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    const user = mapUser(userRow);
    const token = createToken({ sub: user.id, role: user.role, email: user.email });

    if (this.eventBus) {
      this.eventBus.publish('UserRegistered', {
        userId: user.id,
        email: user.email,
        role: user.role,
      });
    }

    return { user, token };
  }

  login({ email, password }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPassword = String(password || '');

    if (!cleanEmail || !cleanPassword) {
      const err = new Error('Email and password are required.');
      err.statusCode = 400;
      throw err;
    }

    const row = this.db
      .prepare('SELECT * FROM users WHERE LOWER(email) = ?')
      .get(cleanEmail);

    if (!row || !verifyPassword(cleanPassword, row.password_hash)) {
      const err = new Error('Invalid email or password.');
      err.statusCode = 401;
      throw err;
    }

    const user = mapUser(row);
    const token = createToken({ sub: user.id, role: user.role, email: user.email });

    return { user, token };
  }

  authenticateToken(token) {
    const claims = verifyToken(token);
    if (!claims || !claims.sub) return null;
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(claims.sub);
    return row ? mapUser(row) : null;
  }
}

module.exports = { AuthService };
