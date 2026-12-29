# daywatch-cal in Blood

Calendar logic and date controls in [Blood](https://github.com/anomalyco/blood). An experiment, and a place to work out the design of daywatch's date input.

| Package | Holds |
|---|---|
| `cal` | Month grids, range selection and date limits. No clock, I/O or UI. |
| `cal_events` | Events that repeat: which days they fall on, conflicts, free time and schedule scores, across time zones. |
| `cal_ui` | `date_input`, a typed field with a calendar that opens below or above it, and `calendar`, for one or more months. |
| `demo` | A trip form that uses both. |

Between them, `cal` and `cal_events` cover the TypeScript core except spans, timelines and the year grid. Events differ in four ways:

- **Empty lists:** no weekdays, days of the month or months means any day, and no listed dates means none. TypeScript does the opposite.
- **Daylight saving:** only the hour the clocks skip has no events.
- **Midnight:** in an event with a time zone, an end at midnight is the end of that day. In TypeScript the event takes up no time.
- **Excluded days:** `days_between` leaves them out of a listed set of dates too.

As in TypeScript, an event keeps the date it was written for when its time is shown in another zone.

## Run it

Needs Blood 0.0.26.

```sh
blood test
bash web/build.sh && python3 -m http.server -d web/dist 8765
blood run demo.main
```

The web build needs `wasm-ld`, and finds the one in a Rust toolchain if there is no other. The native window needs `wgpu-native`; see the `ui` package's README.

## Keys

| Key | Does |
|---|---|
| Down, in the field | Opens the calendar on the current date |
| Arrows | Move by a day or a week, passing over dates that cannot be picked |
| Home, End | First or last day of the week |
| Page Up, Page Down | Previous or next month; with Shift, year. Among months, a year; among years, twelve |
| Enter, Space | Pick. On the title, choose a month, then a year |
| Escape | Close. In the choice of months or years, back to the days |
| Tab, Shift+Tab | Leave the days. In the browser Tab still visits every day. |

## Make it yours

| To change | Use |
|---|---|
| Dates allowed | `CalendarConfig.rules`: `min`, `max` and single `blocked` dates. The default allows every date. |
| Side the calendar opens on | `CalendarConfig.side`: `.Below`, `.Above`, or `.Auto`, the default, which goes above when it does not fit below and there is more room above. Set a side inside anything that scrolls or clips: `.Auto` measures the window |
| Side by side or stacked months | `CalendarConfig.stacked`. Compare `calendar_width` with the space you have to choose |
| Months shown, first day of the week | `CalendarConfig.months`, `week_start` |
| Colours, sizes, corners, text size, faces | `Look` |
| Wording and month, weekday and spoken names | `CalendarConfig.words` |
| How a date is typed and written | `CalendarConfig.format` |
| Error text | Match on `DateInput.problem` rather than calling `message` |
| What a day looks like | `calendar_with` or `date_input_with` |
| Everything | Draw your own over `cal` |

```blood
let look = cal_ui.Look { colors: ui.Theme.dark(), cell: 44.0, day_radius: 22.0 }
cal_ui.calendar_with(mut v, "month", s.calendar, s.selection, config, look) { mut v, day =>
    cal_ui.day_face(mut v, day, look)      // the usual look; leave it out to replace it
    if !busy(day.date) { return "" }
    v.rect("dot", ui.Box.fixed(4.0, 4.0))
    "busy"                                 // what a screen reader adds to the date
}
```

The calendar keeps the clicks, keys, focus and names, so a custom day only paints.

## Conformance fixtures

The `cal` and `cal_events` tests run every folder of [`conformance/fixtures`](../conformance/fixtures), as the TypeScript packages do.

## Web host patches

`web/build.sh` changes two things in its copy of Blood's browser host: it passes in today's date, because Wasm has no clock, and it forwards the arrow and paging keys, which the host otherwise keeps. It stops if the pinned host no longer matches. That host and `demo/web_exports.blood` come from Blood, under [`LICENSE-BLOOD`](LICENSE-BLOOD).
