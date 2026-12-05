use crate::country::CountryLookup;
use crate::model::{Dictionary, LogData, RawSpan, UNKNOWN_COUNTRY};
use rayon::iter::{IndexedParallelIterator, IntoParallelRefIterator, ParallelIterator};

pub struct InputFile {
    pub name: String,
    pub bytes: Vec<u8>,
}

struct LineSpan {
    file: u32,
    start: usize,
    stop: usize,
}

struct ParsedLine {
    ip: String,
    method: String,
    path: String,
    referer: String,
    ua: String,
    millis: i64,
    offset: i32,
    status: i32,
    bytes: i64,
}

const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

fn count_lines(bytes: &[u8]) -> usize {
    let newlines = bytes.iter().filter(|&&byte| byte == b'\n').count();
    if bytes.last().is_some_and(|&byte| byte != b'\n') {
        newlines + 1
    } else {
        newlines
    }
}

fn is_space(byte: u8) -> bool {
    matches!(byte, b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c)
}

fn take_nonspace<'a>(line: &'a str, pos: &mut usize) -> Option<&'a str> {
    let bytes = line.as_bytes();
    let start = *pos;
    while *pos < bytes.len() && !is_space(bytes[*pos]) {
        *pos += 1;
    }
    if *pos == start {
        None
    } else {
        Some(&line[start..*pos])
    }
}

fn expect_byte(bytes: &[u8], pos: &mut usize, expected: u8) -> Option<()> {
    if bytes.get(*pos) == Some(&expected) {
        *pos += 1;
        Some(())
    } else {
        None
    }
}

fn take_until<'a>(
    line: &'a str,
    pos: &mut usize,
    delimiter: u8,
    allow_empty: bool,
) -> Option<&'a str> {
    let bytes = line.as_bytes();
    let start = *pos;
    while *pos < bytes.len() && bytes[*pos] != delimiter {
        *pos += 1;
    }
    if *pos == bytes.len() || (!allow_empty && *pos == start) {
        return None;
    }
    let value = &line[start..*pos];
    *pos += 1;
    Some(value)
}

fn take_status<'a>(line: &'a str, pos: &mut usize) -> Option<&'a str> {
    let bytes = line.as_bytes();
    if bytes.get(*pos) == Some(&b'-') {
        *pos += 1;
        return Some("-");
    }
    let start = *pos;
    for _ in 0..3 {
        if !bytes.get(*pos).is_some_and(|byte| byte.is_ascii_digit()) {
            return None;
        }
        *pos += 1;
    }
    if bytes.get(*pos) != Some(&b' ') {
        return None;
    }
    Some(&line[start..*pos])
}

fn take_byte_count<'a>(line: &'a str, pos: &mut usize) -> Option<&'a str> {
    let bytes = line.as_bytes();
    if bytes.get(*pos) == Some(&b'-') {
        *pos += 1;
        return Some("-");
    }
    let start = *pos;
    while bytes.get(*pos).is_some_and(|byte| byte.is_ascii_digit()) {
        *pos += 1;
    }
    if *pos == start || bytes.get(*pos) != Some(&b' ') {
        return None;
    }
    Some(&line[start..*pos])
}

// Mirrors LINE_RE: ^(\S+) \S+ \S+ \[([^\]]+)\] "([^"]*)" (\d{3}|-) (\d+|-) "([^"]*)" "([^"]*)"
fn parse_line(line: &str) -> Option<(&str, &str, &str, &str, &str, &str, &str)> {
    let bytes = line.as_bytes();
    let mut pos = 0;
    let ip = take_nonspace(line, &mut pos)?;
    expect_byte(bytes, &mut pos, b' ')?;
    take_nonspace(line, &mut pos)?;
    expect_byte(bytes, &mut pos, b' ')?;
    take_nonspace(line, &mut pos)?;
    expect_byte(bytes, &mut pos, b' ')?;
    expect_byte(bytes, &mut pos, b'[')?;
    let time_raw = take_until(line, &mut pos, b']', false)?;
    expect_byte(bytes, &mut pos, b' ')?;
    expect_byte(bytes, &mut pos, b'"')?;
    let request = take_until(line, &mut pos, b'"', true)?;
    expect_byte(bytes, &mut pos, b' ')?;
    let status = take_status(line, &mut pos)?;
    expect_byte(bytes, &mut pos, b' ')?;
    let byte_count = take_byte_count(line, &mut pos)?;
    expect_byte(bytes, &mut pos, b' ')?;
    expect_byte(bytes, &mut pos, b'"')?;
    let referer = take_until(line, &mut pos, b'"', true)?;
    expect_byte(bytes, &mut pos, b' ')?;
    expect_byte(bytes, &mut pos, b'"')?;
    let ua = take_until(line, &mut pos, b'"', true)?;
    Some((ip, time_raw, request, status, byte_count, referer, ua))
}

fn parse_time(raw: &str) -> (i64, i32) {
    let bytes = raw.as_bytes();
    if bytes.len() != 26 {
        return (0, 0);
    }
    const DIGITS: [usize; 16] = [0, 1, 7, 8, 9, 10, 12, 13, 15, 16, 18, 19, 22, 23, 24, 25];
    if !DIGITS.iter().all(|&index| bytes[index].is_ascii_digit()) {
        return (0, 0);
    }
    if bytes[3..6].iter().any(|byte| !byte.is_ascii_alphabetic()) {
        return (0, 0);
    }
    if bytes[2] != b'/'
        || bytes[6] != b'/'
        || bytes[11] != b':'
        || bytes[14] != b':'
        || bytes[17] != b':'
        || bytes[20] != b' '
        || (bytes[21] != b'+' && bytes[21] != b'-')
    {
        return (0, 0);
    }
    let month_name = &raw[3..6];
    let month = MONTHS
        .iter()
        .position(|name| name.eq_ignore_ascii_case(month_name))
        .unwrap_or(0) as i64
        + 1;
    let number = |slice: &str| slice.parse::<i64>().unwrap_or(0);
    let day = number(&raw[0..2]);
    let year = number(&raw[7..11]);
    let hour = number(&raw[12..14]);
    let minute = number(&raw[15..17]);
    let second = number(&raw[18..20]);
    let offset_hour = number(&raw[22..24]);
    let offset_minute = number(&raw[24..26]);
    let offset = if bytes[21] == b'-' { -1 } else { 1 } * (offset_hour * 60 + offset_minute);
    let days = days_from_civil(year, month, day);
    let millis =
        days * 86_400_000 + hour * 3_600_000 + minute * 60_000 + second * 1000 - offset * 60_000;
    (millis, offset as i32)
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let shifted_year = year - i64::from(month <= 2);
    let era = if shifted_year >= 0 {
        shifted_year
    } else {
        shifted_year - 399
    } / 400;
    let year_of_era = shifted_year - era * 400;
    let month_prime = month + if month > 2 { -3 } else { 9 };
    let day_of_year = (153 * month_prime + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

fn split_request(request: &str) -> (&str, &str) {
    match request.as_bytes().iter().position(|&byte| byte == b' ') {
        None => (request, ""),
        Some(index) => (&request[..index], strip_http_suffix(&request[index + 1..])),
    }
}

// Removes a trailing "\s+HTTP/<digits-or-dots>" the way /\s+HTTP\/[\d.]+$/ does.
fn strip_http_suffix(target: &str) -> &str {
    let bytes = target.as_bytes();
    let mut end = bytes.len();
    while end > 0 && (bytes[end - 1].is_ascii_digit() || bytes[end - 1] == b'.') {
        end -= 1;
    }
    if end == bytes.len() || end < 5 || &bytes[end - 5..end] != b"HTTP/" {
        return target;
    }
    let version_start = end - 5;
    let mut start = version_start;
    while start > 0 && is_space(bytes[start - 1]) {
        start -= 1;
    }
    if start == version_start {
        return target;
    }
    &target[..start]
}

pub fn parse_files(inputs: Vec<InputFile>, lookup: &dyn CountryLookup) -> LogData {
    let mut files = Vec::with_capacity(inputs.len());
    let mut file_names = Vec::with_capacity(inputs.len());
    for input in inputs {
        file_names.push(input.name);
        files.push(input.bytes);
    }

    let mut line_spans = Vec::new();
    for (file_index, bytes) in files.iter().enumerate() {
        let mut pos = 0;
        for _ in 0..count_lines(bytes) {
            let start = pos;
            let end = bytes[pos..]
                .iter()
                .position(|&byte| byte == b'\n')
                .map_or(bytes.len(), |offset| pos + offset);
            let mut stop = end;
            if stop > pos && bytes[stop - 1] == b'\r' {
                stop -= 1;
            }
            line_spans.push(LineSpan {
                file: file_index as u32,
                start,
                stop,
            });
            pos = end + 1;
        }
    }

    let parsed: Vec<Option<ParsedLine>> = line_spans
        .par_iter()
        .with_min_len(256)
        .map(|span| {
            let bytes = &files[span.file as usize];
            let line = String::from_utf8_lossy(&bytes[span.start..span.stop]);
            let (ip, time_raw, request, status_raw, byte_raw, referer, ua) = parse_line(&line)?;
            let (millis, offset) = parse_time(time_raw);
            let (method, path) = split_request(request);
            Some(ParsedLine {
                ip: ip.to_string(),
                method: method.to_string(),
                path: path.to_string(),
                referer: referer.to_string(),
                ua: ua.to_string(),
                millis,
                offset,
                status: if status_raw == "-" {
                    0
                } else {
                    status_raw.parse::<i32>().unwrap_or(0)
                },
                bytes: if byte_raw == "-" {
                    -1
                } else {
                    byte_raw.parse::<i64>().unwrap_or(0)
                },
            })
        })
        .collect();

    let mut spans = Vec::with_capacity(line_spans.len());
    let mut time_ms = Vec::with_capacity(line_spans.len());
    let mut ip_ids = Vec::new();
    let mut method_ids = Vec::new();
    let mut statuses = Vec::new();
    let mut byte_counts = Vec::new();
    let mut path_ids = Vec::new();
    let mut referer_ids = Vec::new();
    let mut ua_ids = Vec::new();
    let mut dict_ip = Dictionary::default();
    let mut dict_method = Dictionary::default();
    let mut dict_path = Dictionary::default();
    let mut dict_referer = Dictionary::default();
    let mut dict_ua = Dictionary::default();
    let mut parse_errors = 0;
    let mut tz_offset_min = 0;
    let mut min_time = 0;
    let mut max_time = 0;

    for (span, parsed) in line_spans.iter().zip(parsed) {
        let Some(parsed) = parsed else {
            parse_errors += 1;
            continue;
        };
        if time_ms.is_empty() {
            tz_offset_min = parsed.offset;
        }
        let row = time_ms.len();
        time_ms.push(parsed.millis);
        ip_ids.push(dict_ip.id_for(&parsed.ip));
        method_ids.push(dict_method.id_for(&parsed.method) as u16);
        path_ids.push(dict_path.id_for(&parsed.path));
        statuses.push(parsed.status);
        byte_counts.push(parsed.bytes);
        referer_ids.push(dict_referer.id_for(&parsed.referer));
        ua_ids.push(dict_ua.id_for(&parsed.ua));
        spans.push(RawSpan {
            file: span.file,
            start: span.start as u32,
            end: span.stop as u32,
        });
        if row == 0 {
            min_time = parsed.millis;
            max_time = parsed.millis;
        } else {
            min_time = min_time.min(parsed.millis);
            max_time = max_time.max(parsed.millis);
        }
    }

    let mut dict_country = Dictionary::default();
    dict_country.id_for(UNKNOWN_COUNTRY);
    let mut country_codes = vec![String::new()];
    let mut country_by_ip = vec![0u16; dict_ip.values.len()];
    for (index, ip) in dict_ip.values.iter().enumerate() {
        let Some((name, code)) = lookup.lookup(ip) else {
            continue;
        };
        if !dict_country.map.contains_key(&name) {
            dict_country.id_for(&name);
            country_codes.push(code);
        }
        country_by_ip[index] = dict_country.map[&name] as u16;
    }
    let country: Vec<u16> = ip_ids
        .iter()
        .map(|&id| country_by_ip[id as usize])
        .collect();

    let mut order: Vec<u32> = (0..time_ms.len() as u32).collect();
    order.sort_by(|&left, &right| {
        time_ms[left as usize]
            .cmp(&time_ms[right as usize])
            .then_with(|| left.cmp(&right))
    });

    LogData {
        files,
        file_names,
        spans,
        time_ms,
        ip: ip_ids,
        method: method_ids,
        status: statuses,
        bytes: byte_counts,
        path: path_ids,
        referer: referer_ids,
        ua: ua_ids,
        country,
        order,
        dict_ip,
        dict_method,
        dict_path,
        dict_referer,
        dict_ua,
        dict_country,
        country_codes,
        country_by_ip,
        tz_offset_min,
        min_time,
        max_time,
        parse_errors,
    }
}

#[cfg(test)]
#[path = "tests/parser.rs"]
mod tests;
