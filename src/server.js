const { createApp } = require('./app');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

const app = createApp();

app.server.listen(PORT, HOST, () => {
  console.log(`MeetingRooms server running at http://${HOST}:${PORT}`);
  console.log('Services active: RoomService, BookingService, CalendarService, BookingAgentService');
  console.log('Timer Function active: NoShowReleaseTimerFunction');
});

process.on('SIGINT', () => {
  app.close();
  process.exit(0);
});

process.on('SIGTERM', () => {
  app.close();
  process.exit(0);
});
