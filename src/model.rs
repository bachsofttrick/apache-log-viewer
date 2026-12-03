use serde::Serialize;
use std::collections::HashMap;

pub const UNKNOWN_COUNTRY: &str = "Unknown";

#[derive(Debug, Clone, Default)]
pub struct Dictionary {
    pub values: Vec<String>,
    pub lower: Vec<String>,
    pub map: HashMap<String, u32>,
}

impl Dictionary {
    pub fn id_for(&mut self, value: &str) -> u32 {
        if let Some(&id) = self.map.get(value) {
            return id;
        }
        let id = self.values.len() as u32;
        self.values.push(value.to_string());
        self.lower.push(value.to_lowercase());
        self.map.insert(value.to_string(), id);
        id
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct RawSpan {
    pub file: u32,
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct Distinct {
    pub ip: usize,
    pub method: usize,
    pub path: usize,
    pub referer: usize,
    pub ua: usize,
    pub country: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct Meta {
    pub name: String,
    pub size: u64,
    pub file_count: usize,
    pub total_lines: usize,
    pub parse_errors: usize,
    pub min_time: i64,
    pub max_time: i64,
    pub tz_offset_min: i32,
    pub country_available: bool,
    pub distinct: Distinct,
    pub elapsed_ms: u64,
}

#[derive(Debug)]
pub struct LogData {
    pub files: Vec<Vec<u8>>,
    pub file_names: Vec<String>,
    pub spans: Vec<RawSpan>,
    pub time_ms: Vec<i64>,
    pub ip: Vec<u32>,
    pub method: Vec<u16>,
    pub status: Vec<i32>,
    pub bytes: Vec<i64>,
    pub path: Vec<u32>,
    pub referer: Vec<u32>,
    pub ua: Vec<u32>,
    pub country: Vec<u16>,
    pub order: Vec<u32>,
    pub dict_ip: Dictionary,
    pub dict_method: Dictionary,
    pub dict_path: Dictionary,
    pub dict_referer: Dictionary,
    pub dict_ua: Dictionary,
    pub dict_country: Dictionary,
    pub country_codes: Vec<String>,
    pub country_by_ip: Vec<u16>,
    pub tz_offset_min: i32,
    pub min_time: i64,
    pub max_time: i64,
    pub parse_errors: usize,
}

impl LogData {
    pub fn raw_line(&self, row: u32) -> String {
        let Some(span) = self.spans.get(row as usize) else {
            return String::new();
        };
        let Some(file) = self.files.get(span.file as usize) else {
            return String::new();
        };
        let start = (span.start as usize).min(file.len());
        let end = (span.end as usize).clamp(start, file.len());
        String::from_utf8_lossy(&file[start..end]).into_owned()
    }

    pub fn format_time(&self, row: u32) -> String {
        let Some(&ms) = self.time_ms.get(row as usize) else {
            return "-".to_string();
        };
        if ms == 0 {
            return "-".to_string();
        }
        let shifted = ms + i64::from(self.tz_offset_min) * 60_000;
        let days = shifted.div_euclid(86_400_000);
        let millis_of_day = shifted.rem_euclid(86_400_000);
        let seconds = millis_of_day / 1000;
        let (year, month, day) = civil_from_days(days);
        let year = if (0..=9999).contains(&year) {
            format!("{year:04}")
        } else {
            year.to_string()
        };
        format!(
            "{year}-{month:02}-{day:02} {:02}:{:02}:{:02}",
            seconds / 3600,
            (seconds % 3600) / 60,
            seconds % 60
        )
    }

    pub fn meta(
        &self,
        name: String,
        size: u64,
        file_count: usize,
        elapsed_ms: u64,
        country_available: bool,
    ) -> Meta {
        Meta {
            name,
            size,
            file_count,
            total_lines: self.time_ms.len(),
            parse_errors: self.parse_errors,
            min_time: self.min_time,
            max_time: self.max_time,
            tz_offset_min: self.tz_offset_min,
            country_available,
            distinct: Distinct {
                ip: self.dict_ip.values.len(),
                method: self.dict_method.values.len(),
                path: self.dict_path.values.len(),
                referer: self.dict_referer.values.len(),
                ua: self.dict_ua.values.len(),
                country: self.dict_country.values.len().saturating_sub(1),
            },
            elapsed_ms,
        }
    }
}

// Howard Hinnant's civil calendar conversion, valid for all i64 day counts.
fn civil_from_days(days_since_epoch: i64) -> (i64, i64, i64) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let mut year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = month_prime + if month_prime < 10 { 3 } else { -9 };
    year += i64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn empty_data() -> LogData {
        LogData {
            files: Vec::new(),
            file_names: Vec::new(),
            spans: Vec::new(),
            time_ms: Vec::new(),
            ip: Vec::new(),
            method: Vec::new(),
            status: Vec::new(),
            bytes: Vec::new(),
            path: Vec::new(),
            referer: Vec::new(),
            ua: Vec::new(),
            country: Vec::new(),
            order: Vec::new(),
            dict_ip: Dictionary::default(),
            dict_method: Dictionary::default(),
            dict_path: Dictionary::default(),
            dict_referer: Dictionary::default(),
            dict_ua: Dictionary::default(),
            dict_country: Dictionary::default(),
            country_codes: Vec::new(),
            country_by_ip: Vec::new(),
            tz_offset_min: 0,
            min_time: 0,
            max_time: 0,
            parse_errors: 0,
        }
    }

    #[test]
    fn dictionary_interns_values_and_lowercase_copies() {
        let mut dict = Dictionary::default();
        assert_eq!(dict.id_for("MiXeD"), 0);
        assert_eq!(dict.id_for("plain"), 1);
        assert_eq!(dict.id_for("MiXeD"), 0);
        assert_eq!(dict.values, ["MiXeD", "plain"]);
        assert_eq!(dict.lower, ["mixed", "plain"]);
        assert_eq!(dict.map.get("plain"), Some(&1));
        assert_eq!(dict.map.len(), 2);
    }

    #[test]
    fn raw_line_uses_span_and_decodes_lossily() {
        let mut data = empty_data();
        let line = b"1.1.1.1 - - [x] \"GET /a HTTP/1.1\" 200 1 \"-\" \"UA\"\r";
        data.files.push(line.to_vec());
        data.spans.push(RawSpan {
            file: 0,
            start: 0,
            end: (line.len() - 1) as u32,
        });

        assert_eq!(
            data.raw_line(0),
            String::from_utf8_lossy(line).trim_end_matches('\r')
        );
        assert_eq!(data.raw_line(99), "");

        data.files = vec![vec![b'a', 0xff, b'z']];
        data.spans = vec![RawSpan {
            file: 0,
            start: 0,
            end: 3,
        }];
        assert_eq!(data.raw_line(0), "a\u{fffd}z");
    }

    #[test]
    fn format_time_shifts_by_stored_offset_without_host_timezone() {
        let mut data = empty_data();
        data.time_ms = vec![0, 1_795_939_247_000, -60_000];
        data.tz_offset_min = -480;

        assert_eq!(data.format_time(0), "-");
        assert_eq!(data.format_time(1), "2026-11-29 00:00:47");
        assert_eq!(data.format_time(2), "1969-12-31 15:59:00");
        assert_eq!(data.format_time(99), "-");

        data.tz_offset_min = -60;
        assert_eq!(data.format_time(2), "1969-12-31 22:59:00");

        data.tz_offset_min = 330;
        data.time_ms = vec![1_577_818_800_000];
        assert_eq!(data.format_time(0), "2020-01-01 00:30:00");
    }

    #[test]
    fn format_time_handles_leap_day() {
        let mut data = empty_data();
        data.time_ms = vec![1_709_164_800_000];
        data.tz_offset_min = 0;
        assert_eq!(data.format_time(0), "2024-02-29 00:00:00");
    }

    #[test]
    fn meta_reports_valid_rows_and_distinct_counts() {
        let mut data = empty_data();
        data.time_ms = vec![10, 20];
        data.parse_errors = 3;
        data.min_time = 10;
        data.max_time = 20;
        data.tz_offset_min = -480;
        data.dict_ip.id_for("1.1.1.1");
        data.dict_ip.id_for("2.2.2.2");
        data.dict_method.id_for("GET");
        data.dict_method.id_for("GET");
        data.dict_country.id_for(UNKNOWN_COUNTRY);
        data.dict_country.id_for("United States");

        let meta = data.meta("a.log".to_string(), 123, 2, 7, true);
        assert_eq!(meta.name, "a.log");
        assert_eq!((meta.size, meta.file_count, meta.total_lines), (123, 2, 2));
        assert_eq!(
            (meta.parse_errors, meta.min_time, meta.max_time),
            (3, 10, 20)
        );
        assert_eq!((meta.tz_offset_min, meta.elapsed_ms), (-480, 7));
        assert!(meta.country_available);
        assert_eq!(meta.distinct.ip, 2);
        assert_eq!(meta.distinct.method, 1);
        assert_eq!(meta.distinct.path, 0);
        assert_eq!(meta.distinct.referer, 0);
        assert_eq!(meta.distinct.ua, 0);
        assert_eq!(meta.distinct.country, 1);
    }

    #[test]
    fn meta_country_distinct_never_underflows() {
        let data = empty_data();
        let meta = data.meta(String::new(), 0, 0, 0, false);
        assert_eq!(meta.distinct.country, 0);
        assert!(!meta.country_available);
    }

    #[test]
    fn civil_from_days_matches_known_epoch_dates() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(-1), (1969, 12, 31));
        assert_eq!(civil_from_days(19_782), (2024, 2, 29));
    }
}
