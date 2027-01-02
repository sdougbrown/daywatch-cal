use chrono::Datelike;
use chrono::NaiveDate;

pub(crate) fn parse_date(date: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()
}

pub(crate) fn parse_hhmm(time: &str) -> Option<(u32, u32)> {
    let parts: Vec<&str> = time.split(':').collect();
    if parts.len() != 2 {
        return None;
    }
    let hour: u32 = parts[0].parse().ok()?;
    let minute: u32 = parts[1].parse().ok()?;
    if hour > 24 || minute > 59 {
        return None;
    }
    if hour == 24 && minute != 0 {
        return None;
    }
    Some((hour, minute))
}

pub(crate) fn time_to_minutes(time: &str) -> u32 {
    let (hour, minute) = parse_hhmm(time).expect("Invalid time format");
    hour * 60 + minute
}

pub(crate) fn minutes_to_time(minutes: u32) -> String {
    let hour = minutes / 60;
    let minute = minutes % 60;
    format!("{:02}:{:02}", hour, minute)
}

pub(crate) struct AddMinutesResult {
    pub date: String,
    pub time: String,
}

pub(crate) fn add_minutes(date: &str, time: &str, delta: u32) -> AddMinutesResult {
    let nd = parse_date(date).expect("Invalid date");
    let (hour, minute) = parse_hhmm(time).expect("Invalid time");
    let start_minutes = hour * 60 + minute + delta;
    let day_offset = start_minutes / 1440;
    let within_day = start_minutes % 1440;
    let result_date = nd + chrono::Duration::days(day_offset as i64);
    AddMinutesResult {
        date: format_date(result_date),
        time: minutes_to_time(within_day),
    }
}

pub(crate) fn format_date(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

pub(crate) fn date_range(from: NaiveDate, to: NaiveDate) -> Vec<NaiveDate> {
    if from > to {
        return Vec::new();
    }
    let num_days = (to - from).num_days() as usize;
    let mut dates = Vec::with_capacity(num_days + 1);
    for i in 0..=num_days {
        dates.push(from + chrono::Duration::days(i as i64));
    }
    dates
}

/// Signed calendar days from the anchor, defaulting to 1970-01-01.
pub(crate) fn day_index(date: &str, anchor: Option<&str>) -> Option<i64> {
    let anchor = match anchor {
        Some(anchor) => parse_date(anchor)?,
        None => NaiveDate::from_ymd_opt(1970, 1, 1)?,
    };
    Some((parse_date(date)? - anchor).num_days())
}

fn epoch_week_index(date: &str) -> Option<i64> {
    let date = parse_date(date)?;
    let epoch_monday = NaiveDate::from_ymd_opt(1969, 12, 29)?;
    Some((date - epoch_monday).num_days().div_euclid(7))
}

/// Signed Monday-aligned week index for a "YYYY-MM-DD" date. Week 0 is the
/// week containing `anchor` (default 1969-12-29), aligned to its Monday; dates
/// in earlier weeks are negative.
pub(crate) fn week_index(date: &str, anchor: Option<&str>) -> Option<i64> {
    let anchor_index = match anchor {
        Some(anchor) => epoch_week_index(anchor)?,
        None => 0,
    };
    Some(epoch_week_index(date)? - anchor_index)
}

pub(crate) fn days_in_month(year: i32, month: u32) -> u32 {
    let (next_year, next_month) = if month == 12 {
        (year + 1, 1u32)
    } else {
        (year, month + 1)
    };
    NaiveDate::from_ymd_opt(next_year, next_month, 1)
        .and_then(|d| d.pred_opt().map(|d| d.day()))
        .unwrap_or(31)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_time_to_minutes_24_00() {
        assert_eq!(time_to_minutes("24:00"), 1440);
    }

    #[test]
    fn test_time_to_minutes_09_30() {
        assert_eq!(time_to_minutes("09:30"), 570);
    }

    #[test]
    fn test_time_to_minutes_00_00() {
        assert_eq!(time_to_minutes("00:00"), 0);
    }

    #[test]
    fn test_time_to_minutes_23_59() {
        assert_eq!(time_to_minutes("23:59"), 1439);
    }

    #[test]
    fn test_minutes_to_time_570() {
        assert_eq!(minutes_to_time(570), "09:30");
    }

    #[test]
    fn test_minutes_to_time_0() {
        assert_eq!(minutes_to_time(0), "00:00");
    }

    #[test]
    fn test_minutes_to_time_1440() {
        assert_eq!(minutes_to_time(1440), "24:00");
    }

    #[test]
    fn test_add_minutes() {
        let result = add_minutes("2026-03-21", "09:00", 30);
        assert_eq!(result.date, "2026-03-21");
        assert_eq!(result.time, "09:30");
    }

    #[test]
    fn test_add_minutes_cross_midnight() {
        let result = add_minutes("2026-03-21", "23:00", 120);
        assert_eq!(result.date, "2026-03-22");
        assert_eq!(result.time, "01:00");
    }

    #[test]
    fn test_add_minutes_midnight_boundary() {
        let result = add_minutes("2026-03-21", "22:00", 120);
        assert_eq!(result.date, "2026-03-22");
        assert_eq!(result.time, "00:00");
    }

    #[test]
    fn test_parse_date_valid() {
        let date = parse_date("2026-03-08").unwrap();
        assert_eq!(date.year(), 2026);
        assert_eq!(date.month(), 3);
        assert_eq!(date.day(), 8);
    }

    #[test]
    fn test_parse_date_invalid() {
        assert!(parse_date("not-a-date").is_none());
    }

    #[test]
    fn test_days_in_month_february_leap() {
        assert_eq!(days_in_month(2024, 2), 29);
    }

    #[test]
    fn test_days_in_month_february_non_leap() {
        assert_eq!(days_in_month(2025, 2), 28);
    }

    #[test]
    fn test_days_in_month_december() {
        assert_eq!(days_in_month(2026, 12), 31);
    }

    #[test]
    fn test_day_index_counts_signed_civil_days() {
        assert_eq!(day_index("1970-01-01", None), Some(0));
        assert_eq!(day_index("1969-12-31", None), Some(-1));
        assert_eq!(day_index("2024-02-28", Some("2024-03-01")), Some(-2));
        assert_eq!(day_index("2026-03-09", Some("2026-03-07")), Some(2));
        assert_eq!(day_index("2026-02-29", None), None);
        assert_eq!(day_index("2026-01-01", Some("invalid")), None);
    }

    #[test]
    fn test_week_index_default_epoch_monday() {
        assert_eq!(week_index("1969-12-29", None), Some(0));
        assert_eq!(week_index("1970-01-01", None), Some(0));
        assert_eq!(week_index("1970-01-04", None), Some(0)); // Sunday edge
        assert_eq!(week_index("1970-01-05", None), Some(1)); // Monday edge
        assert_eq!(week_index("1970-01-11", None), Some(1));
    }

    #[test]
    fn test_week_index_is_signed_before_the_anchor() {
        assert_eq!(week_index("1969-12-28", Some("1969-12-29")), Some(-1));
        assert_eq!(week_index("1969-12-22", Some("1969-12-29")), Some(-1));
        assert_eq!(week_index("2025-12-22", Some("2026-01-05")), Some(-2));
        assert_eq!(week_index("2025-12-29", Some("2026-01-05")), Some(-1));
        assert_eq!(week_index("2026-01-04", Some("2026-01-05")), Some(-1));
    }

    #[test]
    fn test_week_index_aligns_a_non_monday_anchor_to_its_monday() {
        // 2026-01-07 is a Wednesday; its week starts Monday 2026-01-05.
        assert_eq!(week_index("2026-01-05", Some("2026-01-07")), Some(0));
        assert_eq!(week_index("2026-01-07", Some("2026-01-07")), Some(0));
        assert_eq!(week_index("2026-01-11", Some("2026-01-07")), Some(0)); // Sunday edge
        assert_eq!(week_index("2026-01-12", Some("2026-01-07")), Some(1)); // Monday edge
    }

    #[test]
    fn test_week_index_rejects_unparseable_dates() {
        assert_eq!(week_index("not-a-date", None), None);
        assert_eq!(week_index("2026-01-05", Some("not-a-date")), None);
    }

    #[test]
    fn test_date_range() {
        let from = parse_date("2026-03-01").unwrap();
        let to = parse_date("2026-03-05").unwrap();
        let dates = date_range(from, to);
        assert_eq!(dates.len(), 5);
        assert_eq!(format_date(dates[0]), "2026-03-01");
        assert_eq!(format_date(dates[4]), "2026-03-05");
    }

    #[test]
    fn test_date_range_empty_when_from_after_to() {
        let from = parse_date("2026-03-10").unwrap();
        let to = parse_date("2026-03-01").unwrap();
        let dates = date_range(from, to);
        assert!(dates.is_empty());
    }

    #[test]
    fn test_date_range_single_day() {
        let date = parse_date("2026-03-05").unwrap();
        let dates = date_range(date, date);
        assert_eq!(dates.len(), 1);
        assert_eq!(format_date(dates[0]), "2026-03-05");
    }

    #[test]
    fn test_format_date() {
        let date = parse_date("2026-07-15").unwrap();
        assert_eq!(format_date(date), "2026-07-15");
    }

    #[test]
    fn test_parse_hhmm_invalid() {
        assert!(parse_hhmm("25:00").is_none());
        assert!(parse_hhmm("24:01").is_none());
        assert!(parse_hhmm("abc").is_none());
        assert!(parse_hhmm("").is_none());
    }
}
