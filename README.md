# 43. MeetingRooms — Conference Room & Hot-Desk Booking System

A full-stack, service-oriented Meeting Room and Hot-Desk Booking application built with Node.js (zero external dependencies, built-in `node:http`, `node:sqlite`, `node:test`) and a responsive web UI.

---

## Requirements Coverage

| Requirement | Implementation |
|---|---|
| **Users** | Role-based access for **Employee** (`alice.menon@gmail.com`, `vikram.rao@gmail.com`) and **Facility Admin** (`priya.nair@gmail.com`) via `src/middleware/auth.js` and role-separated dashboards. |
| **Core Entities** | `Building`, `Floor`, `Room`, `Equipment`, `Booking`, `Recurrence` modeled in SQLite (`src/db/database.js`) with full foreign-key relationships and seed data (`src/db/seed.js`). |
| **M1** | Room search by capacity, equipment, building, and time availability; transactional clash detection (`409 Conflict`); recurring bookings (`DAILY`/`WEEKLY`/`MONTHLY`); utilisation report with CSV export; check-in & no-show release. |
| **M2** | Cohesive **RoomService**, **BookingService**, and **CalendarService** connected via **DomainEventBus** (`src/events/eventBus.js`). `BookingCreated` emits an event that triggers RFC 5545 (`.ics`) calendar invite generation. **NoShowReleaseTimerFunction** (`src/functions/noShowReleaseTimer.js`) periodically releases un-checked-in bookings past the grace window. |
| **M3** | **Hot-Desk feature flag** (`FeatureFlags:HotDeskBooking`) and live runtime settings stored in **App Configuration** (`appsettings.json` + `app_configuration` table in `src/config/appConfiguration.js`). |
| **M4** | **BookingAgentService** (`src/services/bookingAgentService.js`) handles natural-language requests such as *"Book a room for 6 people tomorrow at 3 PM with a projector."* by parsing entities, searching rooms, picking the best-fit room, creating the booking, and dispatching the `.ics` invite. |

---

## Project Structure

```text
meeting-rooms/
├── appsettings.json                      # Default App Configuration & Feature Flags (M3)
├── package.json
├── src/
│   ├── app.js                            # Service wiring & HTTP/static server bootstrap
│   ├── server.js                         # Entrypoint (default http://127.0.0.1:3000)
│   ├── api/router.js                     # REST API Gateway
│   ├── config/appConfiguration.js        # M3: App Configuration & Feature Flags service
│   ├── db/
│   │   ├── database.js                   # SQLite schema & transaction helper
│   │   └── seed.js                       # Sample Buildings, Floors, Rooms, Equipment, Bookings
│   ├── events/eventBus.js                # M2: Domain Event Bus & persisted event audit log
│   ├── functions/noShowReleaseTimer.js   # M2: Timer Function releasing unused bookings
│   ├── middleware/auth.js                # Employee / Facility Admin role resolution & guards
│   └── services/
│       ├── roomService.js                # M1/M2: Room, Building, Floor, Equipment & search
│       ├── bookingService.js             # M1/M2: Booking, clash detection, recurrence, reports
│       ├── calendarService.js            # M2: Subscribes to BookingCreated -> sends .ics invite
│       └── bookingAgentService.js        # M4: Natural-language Booking Agent
├── public/                               # Interactive Employee & Facility Admin Web UI
│   ├── index.html
│   ├── styles.css
│   └── js/
│       ├── main.js
│       ├── api.js
│       ├── state.js
│       └── components/
│           ├── roomSearch.js
│           ├── agentChat.js
│           ├── myBookings.js
│           ├── utilisationReport.js
│           └── adminConsole.js
└── tests/
    ├── unit.test.js                      # Service-level unit tests
    └── integration.test.js               # End-to-end HTTP API & RBAC tests
```

---

## Running Locally

Requires **Node.js >= 22.5** (tested on Node v24.19.0). No `npm install` step is needed.

1. **Run all unit & integration tests:**
   ```bash
   npm test
   ```
2. **Start the server:**
   ```bash
   npm start
   ```
   Open `http://127.0.0.1:3000` in your browser.
3. **Reset / re-seed the database (optional):**
   ```bash
   node src/db/seed.js --force
   ```

---

## Key REST API Endpoints

- `GET /api/rooms?minCapacity=6&equipment=Projector&startTime=...&endTime=...` — Search rooms
- `POST /api/bookings` — Create single booking (clash-checked)
- `POST /api/bookings/recurring` — Create recurring booking series
- `POST /api/bookings/:id/check-in` — Check in to prevent no-show release
- `POST /api/bookings/:id/cancel` — Cancel single booking or series
- `GET /api/calendar/invites` & `GET /api/calendar/invites/:id.ics` — View/download `.ics` invites
- `GET /api/reports/utilisation` — Facility Admin utilisation report
- `GET /api/config`, `PUT /api/config/flags/:flagName`, `PUT /api/config/settings/:key` — App Configuration
- `POST /api/timer/run-now` & `GET /api/timer/runs` — Timer Function execution & history
- `POST /api/agent/chat` — Natural-language Booking Agent
