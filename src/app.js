const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createDatabase, DEFAULT_DB_PATH } = require('./db/database');
const { seedDatabase } = require('./db/seed');
const { AppConfigurationService } = require('./config/appConfiguration');
const { DomainEventBus } = require('./events/eventBus');
const { AuthService } = require('./auth/authService');
const { RoomService } = require('./services/roomService');
const { BookingService } = require('./services/bookingService');
const { CalendarService } = require('./services/calendarService');
const { BookingAgentService } = require('./services/bookingAgentService');
const { NoShowReleaseTimerFunction } = require('./functions/noShowReleaseTimer');
const { createApiHandler } = require('./api/router');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/**
 * Bootstrap the full MeetingRooms application (Database, Config, EventBus,
 * Room/Booking/Calendar/Agent Services, Timer Function, and HTTP Server).
 */
function createApp(options = {}) {
  const dbPath = options.dbPath || DEFAULT_DB_PATH;
  const db = createDatabase(dbPath);
  const eventBus = new DomainEventBus(db);
  const appConfig = new AppConfigurationService(db, eventBus, options.configFilePath);

  if (options.seed !== false) {
    seedDatabase(db);
  }

  const authService = new AuthService(db, eventBus);
  const roomService = new RoomService(db, appConfig);
  const bookingService = new BookingService(db, roomService, appConfig, eventBus);
  const calendarService = new CalendarService(db, appConfig, eventBus);
  const agentService = new BookingAgentService(
    roomService,
    bookingService,
    calendarService,
    appConfig
  );
  const timerFunction = new NoShowReleaseTimerFunction(
    db,
    bookingService,
    appConfig,
    eventBus
  );

  if (options.startTimer !== false) {
    timerFunction.start();
  }

  const services = {
    db,
    authService,
    appConfig,
    eventBus,
    roomService,
    bookingService,
    calendarService,
    agentService,
    timerFunction,
  };

  const apiHandler = createApiHandler(services);

  function handleRequest(req, res) {
    if (req.url && req.url.startsWith('/api/')) {
      return apiHandler(req, res);
    }
    return serveStatic(req, res);
  }

  const server = http.createServer(handleRequest);

  function close() {
    timerFunction.stop();
    calendarService.dispose();
    server.close();
    db.close();
  }

  return {
    server,
    handleRequest,
    services,
    close,
  };
}

function serveStatic(req, res) {
  const cleanUrl = (req.url || '/').split('?')[0];
  let relPath = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\/+/, '');
  relPath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  let filePath = path.join(PUBLIC_DIR, relPath);

  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }

  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const content = fs.readFileSync(filePath);
  res.writeHead(200, { 'Content-Type': contentType });
  return res.end(content);
}

module.exports = { createApp };
