//! Python `datetime` behaviour the tracker relies on, reproduced step for step.
//!
//! Python converts between ISO strings and integer milliseconds through float
//! seconds. Rounding at each step is observable (millisecond truncation, local
//! offset strings that `build_day` later sorts), so the same float operations
//! are performed here in the same order.

use jiff::civil::{Date, DateTime};
use jiff::tz::{Offset, TimeZone};
use jiff::Timestamp;

use crate::py::{PyErr, PyResult};

/// A parsed `datetime`: microseconds since the Unix epoch, plus whether the
/// source string carried an offset (aware) or not (naive, local wall time).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Parsed {
    pub micros: i64,
}

fn digits(text: &str, start: usize, count: usize) -> Option<i64> {
    let slice = text.get(start..start + count)?;
    if !slice.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    slice.parse().ok()
}

fn invalid(text: &str) -> PyErr {
    PyErr::value(format!("Invalid isoformat string: {}", crate::py::py_repr_str(text)))
}

/// `datetime.fromisoformat(text)` for the forms the tracker meets: an extended
/// or basic date, optional `T`/space time with optional fraction of any length
/// (truncated to microseconds), and an optional `+HH:MM[:SS]` or `Z` offset.
/// Returns (local-naive civil datetime, micro, optional offset seconds).
fn parse_parts(text: &str) -> PyResult<(Date, i64, i64, i64, i64, Option<i64>)> {
    let bytes = text.as_bytes();
    let (year, month, day, mut index) = if bytes.len() >= 10 && bytes.get(4) == Some(&b'-') {
        let y = digits(text, 0, 4).ok_or_else(|| invalid(text))?;
        let m = digits(text, 5, 2).ok_or_else(|| invalid(text))?;
        if bytes.get(7) != Some(&b'-') {
            return Err(invalid(text));
        }
        let d = digits(text, 8, 2).ok_or_else(|| invalid(text))?;
        (y, m, d, 10)
    } else if bytes.len() >= 8 {
        let y = digits(text, 0, 4).ok_or_else(|| invalid(text))?;
        let m = digits(text, 4, 2).ok_or_else(|| invalid(text))?;
        let d = digits(text, 6, 2).ok_or_else(|| invalid(text))?;
        (y, m, d, 8)
    } else {
        return Err(invalid(text));
    };
    let date = Date::new(year as i16, month as i8, day as i8).map_err(|_| PyErr::value("day is out of range for month"))?;
    let (mut hour, mut minute, mut second, mut micro) = (0, 0, 0, 0);
    let mut offset = None;
    if index < bytes.len() {
        let separator = bytes[index];
        if separator != b'T' && separator != b' ' {
            return Err(invalid(text));
        }
        index += 1;
        hour = digits(text, index, 2).ok_or_else(|| invalid(text))?;
        index += 2;
        let extended = bytes.get(index) == Some(&b':');
        if extended {
            index += 1;
        }
        if let Some(value) = digits(text, index, 2) {
            minute = value;
            index += 2;
            if extended && bytes.get(index) == Some(&b':') {
                index += 1;
                second = digits(text, index, 2).ok_or_else(|| invalid(text))?;
                index += 2;
            } else if !extended {
                if let Some(value) = digits(text, index, 2) {
                    second = value;
                    index += 2;
                }
            }
            if matches!(bytes.get(index), Some(b'.') | Some(b',')) {
                index += 1;
                let start = index;
                while index < bytes.len() && bytes[index].is_ascii_digit() {
                    index += 1;
                }
                if index == start {
                    return Err(invalid(text));
                }
                let fraction = &text[start..index];
                let mut padded: String = fraction.chars().take(6).collect();
                while padded.len() < 6 {
                    padded.push('0');
                }
                micro = padded.parse().map_err(|_| invalid(text))?;
            }
        }
        if index < bytes.len() {
            let sign = match bytes[index] {
                b'+' => 1,
                b'-' => -1,
                b'Z' if index + 1 == bytes.len() => {
                    offset = Some(0);
                    index = bytes.len();
                    0
                }
                _ => return Err(invalid(text)),
            };
            if sign != 0 {
                index += 1;
                let oh = digits(text, index, 2).ok_or_else(|| invalid(text))?;
                index += 2;
                if bytes.get(index) == Some(&b':') {
                    index += 1;
                }
                let om = digits(text, index, 2).ok_or_else(|| invalid(text))?;
                index += 2;
                let mut os = 0;
                if bytes.get(index) == Some(&b':') {
                    index += 1;
                    os = digits(text, index, 2).ok_or_else(|| invalid(text))?;
                    index += 2;
                }
                if index != bytes.len() {
                    return Err(invalid(text));
                }
                offset = Some(sign * (oh * 3600 + om * 60 + os));
            }
        }
    }
    if hour > 24 || minute > 59 || second > 59 {
        return Err(PyErr::value("hour must be in 0..23"));
    }
    let _ = index;
    Ok((date, hour, minute, second, micro, offset))
}

fn local_zone() -> TimeZone {
    TimeZone::try_system().unwrap_or(TimeZone::UTC)
}

/// `datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()` as exact
/// microseconds. Naive values are interpreted in the local zone like CPython.
pub fn parse_iso_micros(text: &str) -> PyResult<i64> {
    Ok(parse_iso_aware(text)?.0)
}

/// Like [`parse_iso_micros`], also reporting whether the value was aware.
pub fn parse_iso_aware(text: &str) -> PyResult<(i64, bool)> {
    let replaced = text.replace('Z', "+00:00");
    let (date, hour, minute, second, micro, offset) = parse_parts(&replaced)?;
    let (date, hour) = if hour == 24 {
        if minute != 0 || second != 0 || micro != 0 {
            return Err(PyErr::value("minute, second, and microsecond must be 0 when hour is 24"));
        }
        (date.tomorrow().map_err(|_| PyErr::new("OverflowError", "date value out of range"))?, 0)
    } else {
        (date, hour)
    };
    let civil = DateTime::new(date.year(), date.month(), date.day(), hour as i8, minute as i8, second as i8, 0)
        .map_err(|_| invalid(text))?;
    let seconds = match offset {
        Some(offset) => {
            let utc = civil.to_zoned(TimeZone::UTC).map_err(|_| invalid(text))?.timestamp().as_second();
            utc - offset
        }
        None => naive_local_seconds(civil)?,
    };
    Ok((seconds * 1_000_000 + micro, offset.is_some()))
}

/// CPython's `datetime.timestamp()` for a naive value: the local offset that
/// `mktime` picks, with fold=0 (earlier offset for repeated, the pre-gap
/// offset for skipped wall times). jiff's "compatible" disambiguation matches.
fn naive_local_seconds(civil: DateTime) -> PyResult<i64> {
    let zoned = local_zone()
        .to_ambiguous_zoned(civil)
        .compatible()
        .map_err(|error| PyErr::new("OverflowError", error.to_string()))?;
    Ok(zoned.timestamp().as_second())
}

/// `timedelta.total_seconds()` / `datetime.timestamp()` for exact microseconds.
pub fn micros_to_seconds(micros: i64) -> f64 {
    micros as f64 / 1e6
}

/// `int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)`.
pub fn millis(text: &str) -> PyResult<i64> {
    let micros = parse_iso_micros(text)?;
    Ok((micros_to_seconds(micros) * 1000.0).trunc() as i64)
}

fn round_half_even(value: f64) -> f64 {
    let rounded = value.round();
    if (value - rounded).abs() == 0.5 {
        2.0 * (value / 2.0).round()
    } else {
        rounded
    }
}

/// `datetime.fromtimestamp(seconds)` resolution: CPython splits with modf and
/// rounds the microseconds half-even.
pub fn seconds_to_micros(seconds: f64) -> i64 {
    let integral = seconds.trunc();
    let mut fraction = round_half_even((seconds - integral) * 1e6);
    let mut integral = integral;
    if fraction >= 1e6 {
        fraction -= 1e6;
        integral += 1.0;
    } else if fraction < 0.0 {
        fraction += 1e6;
        integral -= 1.0;
    }
    integral as i64 * 1_000_000 + fraction as i64
}

/// `ms / 1000` as Python true division.
pub fn ms_to_seconds(ms: i64) -> f64 {
    ms as f64 / 1000.0
}

fn format_clock(date: Date, hour: i8, minute: i8, second: i8, micro: i64) -> String {
    let mut text = format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",
        date.year(),
        date.month(),
        date.day(),
        hour,
        minute,
        second
    );
    if micro != 0 {
        text.push_str(&format!(".{micro:06}"));
    }
    text
}

fn format_offset(seconds: i32) -> String {
    let sign = if seconds < 0 { '-' } else { '+' };
    let total = seconds.abs();
    let (hours, minutes, secs) = (total / 3600, (total % 3600) / 60, total % 60);
    if secs != 0 {
        format!("{sign}{hours:02}:{minutes:02}:{secs:02}")
    } else {
        format!("{sign}{hours:02}:{minutes:02}")
    }
}

fn split_micros(micros: i64) -> (i64, i64) {
    (micros.div_euclid(1_000_000), micros.rem_euclid(1_000_000))
}

fn isoformat_in(micros: i64, zone: &TimeZone, zulu: bool) -> String {
    let (seconds, micro) = split_micros(micros);
    let timestamp = Timestamp::from_second(seconds).unwrap_or(Timestamp::UNIX_EPOCH);
    let offset: Offset = zone.to_offset(timestamp);
    let civil = offset.to_datetime(timestamp);
    let clock = format_clock(civil.date(), civil.hour(), civil.minute(), civil.second(), micro);
    let offset_text = format_offset(offset.seconds());
    if zulu && offset_text == "+00:00" {
        format!("{clock}Z")
    } else {
        format!("{clock}{offset_text}")
    }
}

/// `datetime.fromtimestamp(us, timezone.utc).isoformat().replace("+00:00", "Z")`.
pub fn utc_iso_z(micros: i64) -> String {
    isoformat_in(micros, &TimeZone::UTC, true)
}

/// `datetime.fromtimestamp(us).astimezone().isoformat()` (local offset form).
pub fn local_iso(micros: i64) -> String {
    isoformat_in(micros, &local_zone(), false)
}

/// `datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat().replace("+00:00", "Z")`.
pub fn utc_iso_from_ms(ms: i64) -> String {
    utc_iso_z(seconds_to_micros(ms_to_seconds(ms)))
}

/// `datetime.fromtimestamp(ms / 1000).astimezone().isoformat()`.
pub fn local_iso_from_ms(ms: i64) -> String {
    local_iso(seconds_to_micros(ms_to_seconds(ms)))
}

/// Current wall time in exact microseconds.
pub fn now_micros() -> i64 {
    let now = Timestamp::now();
    now.as_microsecond()
}

/// `datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')`.
pub fn utc_now() -> String {
    utc_iso_z(now_micros())
}

/// `time.time()`.
pub fn wall_seconds() -> f64 {
    now_micros() as f64 / 1e6
}

/// `datetime.combine(day, time.min, ZoneInfo(zone))` → microseconds.
pub fn zoned_midnight_micros(day: Date, zone: &str) -> PyResult<i64> {
    let tz = TimeZone::get(zone).map_err(|error| PyErr::new("ZoneInfoNotFoundError", error.to_string()))?;
    let civil = day.to_datetime(jiff::civil::Time::midnight());
    let zoned = tz
        .to_ambiguous_zoned(civil)
        .compatible()
        .map_err(|error| PyErr::new("OverflowError", error.to_string()))?;
    Ok(zoned.timestamp().as_microsecond())
}

/// `date.fromisoformat(text)` for `YYYY-MM-DD`.
pub fn parse_date(text: &str) -> PyResult<Date> {
    if text.len() != 10 || text.as_bytes()[4] != b'-' || text.as_bytes()[7] != b'-' {
        return Err(invalid(text));
    }
    let year = digits(text, 0, 4).ok_or_else(|| invalid(text))?;
    let month = digits(text, 5, 2).ok_or_else(|| invalid(text))?;
    let day = digits(text, 8, 2).ok_or_else(|| invalid(text))?;
    Date::new(year as i16, month as i8, day as i8).map_err(|_| PyErr::value("day is out of range for month"))
}

/// `datetime.strptime(value, "%Y-%m-%d").strftime("%Y-%m-%d") == value` for a
/// 10-character value (the only shape `_valid_day` admits).
pub fn valid_day(value: &str) -> bool {
    let bytes = value.as_bytes();
    if value.chars().count() != 10 || bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    match (digits(value, 0, 4), digits(value, 5, 2), digits(value, 8, 2)) {
        (Some(year), Some(month), Some(day)) => Date::new(year as i16, month as i8, day as i8).is_ok() && year >= 1,
        _ => false,
    }
}

/// `stamp.strftime("%Y%m%dT%H%M%S.%fZ")` for a UTC instant.
pub fn capture_stem(micros: i64) -> String {
    let (seconds, micro) = split_micros(micros);
    let timestamp = Timestamp::from_second(seconds).unwrap_or(Timestamp::UNIX_EPOCH);
    let civil = Offset::UTC.to_datetime(timestamp);
    format!(
        "{:04}{:02}{:02}T{:02}{:02}{:02}.{:06}Z",
        civil.year(),
        civil.month(),
        civil.day(),
        civil.hour(),
        civil.minute(),
        civil.second(),
        micro
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_collector_and_store_timestamps_like_python() {
        assert_eq!(parse_iso_micros("2026-11-12T10:00:00.198790137Z").unwrap(), 1794477600198790);
        assert_eq!(parse_iso_micros("2026-11-12T10:00:00.1+00:00").unwrap(), 1794477600100000);
        assert_eq!(parse_iso_micros("2026-11-12T10:00+01:00").unwrap(), 1794474000000000);
        assert_eq!(parse_iso_micros("20261112T100000Z").unwrap(), 1794477600000000);
        assert_eq!(millis("1970-01-01T00:16:40Z").unwrap(), 1_000_000);
        assert!(parse_iso_micros("tomorrow").is_err());
    }

    #[test]
    fn formats_like_python_isoformat() {
        assert_eq!(utc_iso_from_ms(1_000_000), "1970-01-01T00:16:40Z");
        assert_eq!(utc_iso_from_ms(1_000_123), "1970-01-01T00:16:40.123000Z");
        assert_eq!(capture_stem(1794477600198790), "20261112T100000.198790Z");
        assert!(valid_day("2026-10-16"));
        assert!(!valid_day("2026-02-30"));
        assert!(!valid_day("tomorrow"));
    }

    #[test]
    fn utc_now_round_trips() {
        let now = utc_now();
        assert!(now.ends_with('Z'));
        assert!(parse_iso_micros(&now).is_ok());
    }
}
