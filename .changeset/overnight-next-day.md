---
'@daywatch/cal': patch
---

Count the hours an overnight or multi-day event runs past midnight. `findConflicts`, `findFreeSlots`, `findNextFreeSlot`, `scoreSchedule`, and `isInRange` used to see such an event only on the day it began. Repeating overnight events with both `endTime` and `duration`, as calendar imports emit them, no longer count as zero-length. An overlap that runs past midnight ends at `24:00` on the first day, and the next day reports the rest.
