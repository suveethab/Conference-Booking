const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_CONFIG_FILE = path.join(__dirname, '..', '..', 'appsettings.json');

/**
 * M3: App Configuration & Feature Flag Service.
 * Seeds defaults from appsettings.json into SQLite app_configuration table
 * and supports live runtime reads and updates.
 */
class AppConfigurationService {
  constructor(db, eventBus, configFilePath = DEFAULT_CONFIG_FILE) {
    this.db = db;
    this.eventBus = eventBus;
    this.configFilePath = configFilePath;
    this._seedDefaults();
  }

  _seedDefaults() {
    const raw = fs.readFileSync(this.configFilePath, 'utf8');
    const parsed = JSON.parse(raw);
    const now = new Date().toISOString();

    const insertStmt = this.db.prepare(`
      INSERT OR IGNORE INTO app_configuration (key, value, value_type, category, description, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, 'system', ?)
    `);

    const featureFlags = parsed.FeatureFlags || {};
    for (const [flagName, meta] of Object.entries(featureFlags)) {
      const key = `FeatureFlags:${flagName}`;
      insertStmt.run(
        key,
        String(meta.value),
        meta.type || 'boolean',
        'FEATURE_FLAG',
        meta.description || '',
        now
      );
    }

    const settings = parsed.Settings || {};
    for (const [settingKey, meta] of Object.entries(settings)) {
      insertStmt.run(
        settingKey,
        String(meta.value),
        meta.type || 'string',
        'SETTING',
        meta.description || '',
        now
      );
    }
  }

  _deserialize(row) {
    let typedValue = row.value;
    if (row.value_type === 'boolean') {
      typedValue = row.value === 'true' || row.value === '1';
    } else if (row.value_type === 'number') {
      typedValue = Number(row.value);
    }
    return {
      key: row.key,
      value: typedValue,
      valueType: row.value_type,
      category: row.category,
      description: row.description,
      updatedBy: row.updated_by,
      updatedAt: row.updated_at,
    };
  }

  getAll() {
    const rows = this.db
      .prepare('SELECT * FROM app_configuration ORDER BY category ASC, key ASC')
      .all();
    return rows.map((r) => this._deserialize(r));
  }

  getStructured() {
    const entries = this.getAll();
    const featureFlags = {};
    const settings = {};
    for (const entry of entries) {
      if (entry.category === 'FEATURE_FLAG') {
        const shortName = entry.key.replace(/^FeatureFlags:/, '');
        featureFlags[shortName] = entry;
      } else {
        settings[entry.key] = entry;
      }
    }
    return { featureFlags, settings, entries };
  }

  get(key, fallback = undefined) {
    const row = this.db
      .prepare('SELECT * FROM app_configuration WHERE key = ?')
      .get(key);
    if (!row) return fallback;
    return this._deserialize(row).value;
  }

  isFeatureEnabled(flagName) {
    const key = flagName.startsWith('FeatureFlags:')
      ? flagName
      : `FeatureFlags:${flagName}`;
    return Boolean(this.get(key, false));
  }

  set(key, rawValue, updatedBy = 'system') {
    const existing = this.db
      .prepare('SELECT * FROM app_configuration WHERE key = ?')
      .get(key);
    if (!existing) {
      const err = new Error(`Configuration key '${key}' not found.`);
      err.statusCode = 404;
      throw err;
    }

    const validatedValue = this._validateValue(rawValue, existing.value_type, key);
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE app_configuration
         SET value = ?, updated_by = ?, updated_at = ?
         WHERE key = ?`
      )
      .run(String(validatedValue), updatedBy, now, key);

    const updated = this._deserialize(
      this.db.prepare('SELECT * FROM app_configuration WHERE key = ?').get(key)
    );

    if (this.eventBus) {
      this.eventBus.publish('ConfigUpdated', {
        key: updated.key,
        value: updated.value,
        category: updated.category,
        updatedBy,
      });
    }

    return updated;
  }

  setFeatureFlag(flagName, enabled, updatedBy = 'system') {
    const key = flagName.startsWith('FeatureFlags:')
      ? flagName
      : `FeatureFlags:${flagName}`;
    return this.set(key, Boolean(enabled), updatedBy);
  }

  _validateValue(rawValue, valueType, key) {
    if (valueType === 'boolean') {
      if (typeof rawValue === 'boolean') return rawValue;
      if (rawValue === 'true' || rawValue === '1' || rawValue === 1) return true;
      if (rawValue === 'false' || rawValue === '0' || rawValue === 0) return false;
      const err = new Error(`Invalid boolean value for '${key}'.`);
      err.statusCode = 400;
      throw err;
    }
    if (valueType === 'number') {
      const num = Number(rawValue);
      if (!Number.isFinite(num) || num < 0) {
        const err = new Error(`Invalid non-negative number for '${key}'.`);
        err.statusCode = 400;
        throw err;
      }
      return num;
    }
    const str = String(rawValue ?? '').trim();
    if (!str) {
      const err = new Error(`Configuration value for '${key}' cannot be empty.`);
      err.statusCode = 400;
      throw err;
    }
    return str;
  }
}

module.exports = { AppConfigurationService, DEFAULT_CONFIG_FILE };
