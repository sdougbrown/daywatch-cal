# daywatch-cal in Blood

Calendar logic and date controls in [Blood](https://github.com/anomalyco/blood). An experiment, and a place to work out the design of daywatch's date input.

| Package | Holds |
|---|---|
| `cal` | Month grids, range selection and date limits. No clock, I/O or UI. |
| `cal_ui` | `date_input`, a typed field with a calendar that opens below or above it, and `calendar`, for one or more months. |
| `demo` | A trip form that uses both. |

`cal` covers the month grid and date selection from the TypeScript packages. Recurrence, time zones, conflicts and free slots are not ported.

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

The `cal` tests run `month_grid`, `month_shift` and `date_selection` from [`conformance/fixtures`](../conformance/fixtures), as the TypeScript packages do.

## Web host patches

`web/build.sh` changes two things in its copy of Blood's browser host: it passes in today's date, because Wasm has no clock, and it forwards the arrow and paging keys, which the host otherwise keeps. It stops if the pinned host no longer matches. That host and `demo/web_exports.blood` come from Blood, under [`LICENSE-BLOOD`](LICENSE-BLOOD).
