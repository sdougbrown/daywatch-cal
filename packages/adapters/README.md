# @daywatch/cal-adapters

Google Calendar and Microsoft Graph event adapters for @daywatch/cal. Converts provider event payloads into `DateRange[]`.

## What this does

- **Google Calendar events** — convert raw API or condensed `gcal_list_events` payloads into `DateRange[]`
- **Microsoft Graph events** — convert Graph calendar events into `DateRange[]`
- **Windows timezone names** — map common Windows timezone identifiers to IANA names
- **Free/busy awareness** — carry transparency and response status metadata through to the range

## Install

```bash
npm install @daywatch/cal-adapters
```

## Quick start

```typescript
import {
  gcalEventsToDateRanges,
  msftEventsToDateRanges,
  toIanaTimezone,
} from '@daywatch/cal-adapters';

const gcalRanges = gcalEventsToDateRanges(gcalEvents, { includeTentative: true });
const msftRanges = msftEventsToDateRanges(msftEvents);
const timezone = toIanaTimezone('Eastern Standard Time');
```

## API

### `gcalEventsToDateRanges(events, options?)`

Converts an array of Google Calendar events into `DateRange[]`.

- Accepts both the raw Google Calendar API format and the condensed `gcal_list_events` format
- Skips cancelled and declined events
- Reconciles offset-bearing `dateTime` values into the event timezone (or UTC)
- Carries `transparency`, `eventType`, and attendee metadata on the resulting range

### `gcalEventToDateRange(event, options?)`

Converts a single Google Calendar event into a `DateRange`. Use `isBlockingEvent(event, options)` to check whether an event should load.

### `msftEventsToDateRanges(events, options?)`

Converts an array of Microsoft Graph calendar events into `DateRange[]`.

- Skips cancelled, declined, and `seriesMaster` events
- Maps Windows timezone names to IANA identifiers
- Carries `showAs`, `responseStatus`, and Graph metadata on the resulting range

### `msftEventToDateRange(event, options?)`

Converts a single Microsoft Graph event into a `DateRange`. Use `isBlockingMsftEvent(event, options)` to check whether an event should load.

### `toIanaTimezone(timezone)`

Maps common Windows timezone names to primary IANA identifiers, returning the input unchanged when no mapping exists.

### `subtractOneDay(dateStr)`

Subtracts one calendar day from a `YYYY-MM-DD` date string.

## Types

- `GCalEvent`, `GCalEventAttendee`, `GCalAdapterOptions`
- `MsftGraphEvent`, `MsftAdapterOptions`
- `DateRange` (re-exported from `@daywatch/cal`)

## License

MIT
