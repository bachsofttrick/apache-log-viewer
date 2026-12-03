use crate::country::CountryLookup;
use crate::model::{Dictionary, LogData, RawSpan, UNKNOWN_COUNTRY};

pub struct InputFile {
    pub name: String,
    pub bytes: Vec<u8>,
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

    let mut spans = Vec::new();
    let mut time_ms = Vec::new();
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
            let line = String::from_utf8_lossy(&bytes[start..stop]);
            pos = end + 1;

            let Some((ip, time_raw, request, status_raw, byte_raw, referer, ua)) =
                parse_line(&line)
            else {
                parse_errors += 1;
                continue;
            };
            let (millis, offset) = parse_time(time_raw);
            if time_ms.is_empty() {
                tz_offset_min = offset;
            }
            let (method, path) = split_request(request);

            let row = time_ms.len();
            time_ms.push(millis);
            ip_ids.push(dict_ip.id_for(ip));
            method_ids.push(dict_method.id_for(method) as u16);
            path_ids.push(dict_path.id_for(path));
            statuses.push(if status_raw == "-" {
                0
            } else {
                status_raw.parse::<i32>().unwrap_or(0)
            });
            byte_counts.push(if byte_raw == "-" {
                -1
            } else {
                byte_raw.parse::<i64>().unwrap_or(0)
            });
            referer_ids.push(dict_referer.id_for(referer));
            ua_ids.push(dict_ua.id_for(ua));
            spans.push(RawSpan {
                file: file_index as u32,
                start: start as u32,
                end: stop as u32,
            });
            if row == 0 {
                min_time = millis;
                max_time = millis;
            } else {
                min_time = min_time.min(millis);
                max_time = max_time.max(millis);
            }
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
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn line(day: u32, ip: &str, status: &str, target: &str) -> String {
        format!(
            "{ip} - - [{day:02}/Nov/2026:00:00:47 -0800] \"GET {target} HTTP/1.1\" {status} 100 \"-\" \"UA\""
        )
    }

    fn input(name: &str, text: &str) -> InputFile {
        InputFile {
            name: name.to_string(),
            bytes: text.as_bytes().to_vec(),
        }
    }

    struct StubLookup {
        names: HashMap<&'static str, (&'static str, &'static str)>,
        calls: AtomicUsize,
    }

    impl StubLookup {
        fn new(names: Vec<(&'static str, (&'static str, &'static str))>) -> Self {
            Self {
                names: names.into_iter().collect(),
                calls: AtomicUsize::new(0),
            }
        }
    }

    impl CountryLookup for StubLookup {
        fn lookup(&self, ip: &str) -> Option<(String, String)> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.names
                .get(ip)
                .map(|&(name, code)| (name.to_string(), code.to_string()))
        }
    }

    #[test]
    fn parse_line_extracts_fields_and_allows_trailing_text() {
        let text = line(1, "1.1.1.1", "200", "/a");
        assert_eq!(
            parse_line(&text),
            Some((
                "1.1.1.1",
                "01/Nov/2026:00:00:47 -0800",
                "GET /a HTTP/1.1",
                "200",
                "100",
                "-",
                "UA"
            ))
        );
        assert_eq!(
            parse_line(&format!("{text} trailing")),
            Some((
                "1.1.1.1",
                "01/Nov/2026:00:00:47 -0800",
                "GET /a HTTP/1.1",
                "200",
                "100",
                "-",
                "UA"
            ))
        );
        assert_eq!(parse_line("1.1.1.1 - -"), None);
    }

    #[test]
    fn multi_file_crlf_garbage_and_raw_lines() {
        let first = format!(
            "{}\n{}\n",
            line(1, "1.1.1.1", "200", "/a"),
            line(2, "2.2.2.2", "404", "/b")
        );
        let second = format!(
            "{}\r\n{}",
            line(3, "3.3.3.3", "500", "/c"),
            line(4, "4.4.4.4", "301", "/d")
        );
        let data = parse_files(
            vec![input("a.log", &first), input("b.log", &second)],
            &NoLookup,
        );

        assert_eq!(data.file_names, ["a.log", "b.log"]);
        assert_eq!(data.time_ms.len(), 4);
        assert_eq!(data.parse_errors, 0);
        assert_eq!(data.tz_offset_min, -480);
        assert_eq!(data.min_time, 1_793_520_047_000);
        assert_eq!(data.max_time, 1_793_779_247_000);
        assert_eq!(data.dict_ip.values.len(), 4);
        assert_eq!(
            data.spans.iter().map(|span| span.file).collect::<Vec<_>>(),
            [0, 0, 1, 1]
        );
        assert_eq!(
            data.raw_lines(),
            [
                line(1, "1.1.1.1", "200", "/a"),
                line(2, "2.2.2.2", "404", "/b"),
                line(3, "3.3.3.3", "500", "/c"),
                line(4, "4.4.4.4", "301", "/d"),
            ]
        );
        assert_eq!(data.order, [0, 1, 2, 3]);
    }

    #[test]
    fn garbage_lines_are_counted_and_excluded() {
        let text = format!(
            "garbage\n{}\n\n{}\n",
            line(1, "1.1.1.1", "200", "/a"),
            line(3, "3.3.3.3", "500", "/c")
        );
        let data = parse_files(vec![input("a.log", &text)], &NoLookup);
        assert_eq!(data.time_ms.len(), 2);
        assert_eq!(data.parse_errors, 2);
        assert_eq!(data.dict_ip.values, ["1.1.1.1", "3.3.3.3"]);
        assert_eq!(
            data.raw_lines(),
            [
                line(1, "1.1.1.1", "200", "/a"),
                line(3, "3.3.3.3", "500", "/c")
            ]
        );
    }

    #[test]
    fn empty_files_and_missing_final_newline() {
        let empty = parse_files(vec![input("empty.log", "")], &NoLookup);
        assert!(empty.time_ms.is_empty());
        assert_eq!(
            (
                empty.parse_errors,
                empty.min_time,
                empty.max_time,
                empty.tz_offset_min
            ),
            (0, 0, 0, 0)
        );

        let one_line = line(1, "1.1.1.1", "200", "/a");
        let data = parse_files(vec![input("a.log", &one_line)], &NoLookup);
        assert_eq!(data.time_ms.len(), 1);
        assert_eq!(data.parse_errors, 0);

        let two_empty = parse_files(
            vec![
                input("empty.log", ""),
                input(
                    "b.log",
                    &format!(
                        "{}\r\n{}\r\n",
                        line(3, "3.3.3.3", "500", "/c"),
                        line(4, "4.4.4.4", "301", "/d")
                    ),
                ),
            ],
            &NoLookup,
        );
        assert_eq!(two_empty.time_ms.len(), 2);
        assert_eq!(two_empty.parse_errors, 0);
    }

    #[test]
    fn empty_referer_status_and_bytes_dashes() {
        let text = "1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] \"GET /a HTTP/1.1\" - - \"\" \"\"\n";
        let data = parse_files(vec![input("a.log", text)], &NoLookup);
        assert_eq!(data.time_ms.len(), 1);
        assert_eq!((data.status[0], data.bytes[0]), (0, -1));
        assert_eq!(data.dict_referer.values, [""]);
        assert_eq!(data.dict_ua.values, [""]);
    }

    #[test]
    fn method_and_path_splitting() {
        let text = concat!(
            "1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] \"POST /submit HTTP/1.1\" 200 1 \"-\" \"UA\"\n",
            "1.1.1.1 - - [02/Nov/2026:00:00:47 -0800] \"GET /raw\" 200 1 \"-\" \"UA\"\n",
            "1.1.1.1 - - [03/Nov/2026:00:00:47 -0800] \"GET /a b  HTTP/2.0\" 200 1 \"-\" \"UA\"\n",
            "1.1.1.1 - - [04/Nov/2026:00:00:47 -0800] \"OPTIONS * HTTP/1.0\" 200 1 \"-\" \"UA\"\n",
        );
        let data = parse_files(vec![input("a.log", text)], &NoLookup);
        assert_eq!(data.dict_method.values, ["POST", "GET", "OPTIONS"]);
        assert_eq!(data.dict_path.values, ["/submit", "/raw", "/a b", "*"]);
        assert_eq!(data.dict_ip.values.len(), 1);
    }

    #[test]
    fn timezone_conversion_and_first_valid_offset() {
        let text = concat!(
            "1.1.1.1 - - [01/Jan/2020:00:30:00 +0530] \"GET /a HTTP/1.1\" 200 1 \"-\" \"UA\"\n",
            "2.2.2.2 - - [29/Nov/2026:00:00:47 -0800] \"GET /b HTTP/1.1\" 200 1 \"-\" \"UA\"\n",
            "3.3.3.3 - - [bogus/time] \"GET /c HTTP/1.1\" 200 1 \"-\" \"UA\"\n",
        );
        let data = parse_files(vec![input("a.log", text)], &NoLookup);
        assert_eq!(data.tz_offset_min, 330);
        assert_eq!(data.time_ms, [1_577_818_800_000, 1_795_939_247_000, 0]);
        assert_eq!(data.min_time, 0);
        assert_eq!(data.max_time, 1_795_939_247_000);
        assert_eq!(data.parse_errors, 0);
    }

    #[test]
    fn invalid_status_or_byte_count_is_not_a_row() {
        let text = concat!(
            "1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] \"GET /a HTTP/1.1\" 2000 1 \"-\" \"UA\"\n",
            "1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] \"GET /a HTTP/1.1\" 200 x \"-\" \"UA\"\n",
            "1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] \"GET /a HTTP/1.1\" 200 12 \"-\" \"UA\" trailing\n",
        );
        let data = parse_files(vec![input("a.log", text)], &NoLookup);
        assert_eq!(data.time_ms.len(), 1);
        assert_eq!(data.bytes, [12]);
        assert_eq!(data.parse_errors, 2);
    }

    #[test]
    fn order_is_stable_for_equal_timestamps() {
        let text = format!(
            "{}\n{}\n{}\n",
            line(1, "3.3.3.3", "200", "/a"),
            line(1, "2.2.2.2", "200", "/b"),
            line(1, "1.1.1.1", "200", "/c"),
        );
        let data = parse_files(vec![input("a.log", &text)], &NoLookup);
        assert_eq!(data.order, [0, 1, 2]);
    }

    #[test]
    fn country_enrichment_uses_one_lookup_per_distinct_ip() {
        let first = format!(
            "{}\n{}\n",
            line(1, "1.1.1.1", "200", "/a"),
            line(2, "2.2.2.2", "200", "/b")
        );
        let second = format!(
            "{}\n{}\n",
            line(3, "3.3.3.3", "200", "/a"),
            line(4, "1.1.1.1", "200", "/a")
        );
        let lookup = StubLookup::new(vec![
            ("1.1.1.1", ("Australia", "AU")),
            ("2.2.2.2", ("Australia", "wrong-code")),
        ]);
        let data = parse_files(
            vec![input("a.log", &first), input("b.log", &second)],
            &lookup,
        );

        assert_eq!(lookup.calls.load(Ordering::SeqCst), 3);
        assert_eq!(data.dict_country.values, [UNKNOWN_COUNTRY, "Australia"]);
        assert_eq!(data.country_codes, ["", "AU"]);
        assert_eq!(data.country_by_ip, [1, 1, 0]);
        assert_eq!(data.country, [1, 1, 0, 1]);
        assert_eq!(data.meta(String::new(), 0, 2, 0, true).distinct.country, 1);
    }

    struct NoLookup;

    impl CountryLookup for NoLookup {
        fn lookup(&self, _ip: &str) -> Option<(String, String)> {
            None
        }
    }

    trait RawLines {
        fn raw_lines(&self) -> Vec<String>;
    }

    impl RawLines for LogData {
        fn raw_lines(&self) -> Vec<String> {
            (0..self.time_ms.len() as u32)
                .map(|row| self.raw_line(row))
                .collect()
        }
    }
}
