const crypto = require('node:crypto');

/**
 * M2: No-Show Release Timer Function.
 * Serverless-style scheduled function that checks for confirmed bookings past
 * startTime + NoShowGraceMinutes without check-in, releases them, and logs every run.
 */
class NoShowReleaseTimerFunction {
  constructor(db, bookingService, appConfig, eventBus) {
    this.db = db;
    this.bookingService = bookingService;
    this.appConfig = appConfig;
    this.eventBus = eventBus;
    this._timerHandle = null;
    this._unsubConfig = null;
  }

  start() {
    this.stop();
    const intervalSeconds = Math.max(
      5,
      Number(this.appConfig.get('Timer:NoShowCheckIntervalSeconds', 60))
    );
    this._timerHandle = setInterval(() => {
      try {
        this.runOnce('SCHEDULED');
      } catch (err) {
        console.error('[NoShowReleaseTimer] Scheduled execution error:', err);
      }
    }, intervalSeconds * 1000);
    if (typeof this._timerHandle.unref === 'function') {
      this._timerHandle.unref();
    }

    // Reconfigure timer interval automatically if App Configuration setting changes
    if (this.eventBus && !this._unsubConfig) {
      this._unsubConfig = this.eventBus.subscribe('ConfigUpdated', (ev) => {
        if (ev.payload.key === 'Timer:NoShowCheckIntervalSeconds') {
          this.start();
        }
      });
    }
  }

  stop() {
    if (this._timerHandle) {
      clearInterval(this._timerHandle);
      this._timerHandle = null;
    }
    if (this._unsubConfig) {
      this._unsubConfig();
      this._unsubConfig = null;
    }
  }

  runOnce(triggerType = 'MANUAL', nowDate = new Date()) {
    const id = `tr-${crypto.randomUUID().slice(0, 8)}`;
    const ranAt = nowDate.toISOString();

    const autoReleaseEnabled = this.appConfig.isFeatureEnabled('AutoReleaseNoShow');
    if (triggerType === 'SCHEDULED' && !autoReleaseEnabled) {
      this._recordRun({
        id,
        triggerType,
        ranAt,
        checkedCount: 0,
        releasedCount: 0,
        releasedIds: [],
        status: 'SKIPPED',
        message: 'Skipped: FeatureFlags:AutoReleaseNoShow is disabled.',
      });
      return this.getRunById(id);
    }

    const activeConfirmedCount = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM bookings WHERE status = 'CONFIRMED'")
      .get().cnt;

    const result = this.bookingService.releaseNoShowBookings(nowDate);
    const releasedIds = result.releasedBookings.map((b) => b.id);
    const message =
      result.releasedCount > 0
        ? `Released ${result.releasedCount} no-show booking(s) past ${result.graceMinutes}m grace window.`
        : `Checked ${activeConfirmedCount} confirmed booking(s); 0 overdue no-shows.`;

    this._recordRun({
      id,
      triggerType,
      ranAt,
      checkedCount: activeConfirmedCount,
      releasedCount: result.releasedCount,
      releasedIds,
      status: 'SUCCESS',
      message,
    });

    return {
      ...this.getRunById(id),
      releasedBookings: result.releasedBookings,
    };
  }

  _recordRun({ id, triggerType, ranAt, checkedCount, releasedCount, releasedIds, status, message }) {
    this.db
      .prepare(
        `INSERT INTO timer_runs (
          id, trigger_type, ran_at, checked_count, released_count, released_booking_ids, status, message
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        triggerType,
        ranAt,
        checkedCount,
        releasedCount,
        JSON.stringify(releasedIds),
        status,
        message
      );
  }

  getRunById(id) {
    const row = this.db.prepare('SELECT * FROM timer_runs WHERE id = ?').get(id);
    return row ? this._mapRun(row) : null;
  }

  getRecentRuns(limit = 20) {
    return this.db
      .prepare('SELECT * FROM timer_runs ORDER BY ran_at DESC LIMIT ?')
      .all(limit)
      .map((r) => this._mapRun(r));
  }

  _mapRun(row) {
    return {
      id: row.id,
      triggerType: row.trigger_type,
      ranAt: row.ran_at,
      checkedCount: row.checked_count,
      releasedCount: row.released_count,
      releasedBookingIds: JSON.parse(row.released_booking_ids),
      status: row.status,
      message: row.message,
    };
  }
}

module.exports = { NoShowReleaseTimerFunction };
