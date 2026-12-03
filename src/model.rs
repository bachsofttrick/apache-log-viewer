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
#[path = "tests/model.rs"]
mod tests;
