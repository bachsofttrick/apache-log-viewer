use crate::model::{Dictionary, LogData};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default)]
pub struct QueryParams {
    pub q: String,
    pub ip: Vec<String>,
    pub method: Vec<String>,
    pub status: Vec<String>,
    pub path: Vec<String>,
    pub referer: Vec<String>,
    pub ua: Vec<String>,
    pub country: Vec<String>,
    #[serde(rename = "statusClass")]
    pub status_class: Vec<i32>,
    #[serde(rename = "dateFrom")]
    pub date_from: Option<i64>,
    #[serde(rename = "dateTo")]
    pub date_to: Option<i64>,
    #[serde(rename = "bytesMin")]
    pub bytes_min: Option<i64>,
    #[serde(rename = "bytesMax")]
    pub bytes_max: Option<i64>,
    pub sort: String,
    pub dir: String,
    pub offset: usize,
    pub limit: usize,
    #[serde(rename = "facetFocus")]
    pub facet_focus: String,
    #[serde(rename = "facetQuery")]
    pub facet_query: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FacetValue {
    pub value: String,
    pub count: usize,
    pub key: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Facet {
    pub values: Vec<FacetValue>,
    pub distinct: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct Row {
    pub index: u32,
    pub time: String,
    pub ip: String,
    pub country: String,
    #[serde(rename = "countryName")]
    pub country_name: String,
    pub method: String,
    pub status: String,
    pub bytes: String,
    pub path: String,
    pub referer: String,
    pub ua: String,
    pub raw: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct UaBytes {
    pub ua: String,
    pub bytes: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct IpBytes {
    pub ip: String,
    pub bytes: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct BandwidthLeader {
    pub ip: String,
    pub country: String,
    #[serde(rename = "countryName")]
    pub country_name: String,
    pub bytes: i64,
    pub requests: usize,
    pub share: f64,
    pub uas: Vec<UaBytes>,
    pub ips: Vec<IpBytes>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Bandwidth {
    #[serde(rename = "totalBytes")]
    pub total_bytes: i64,
    pub leaders: Vec<BandwidthLeader>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Stats {
    #[serde(rename = "bytesSum")]
    pub bytes_sum: i64,
    #[serde(rename = "bytesAvg")]
    pub bytes_avg: i64,
    pub bytes_count: usize,
    #[serde(rename = "statusTotals")]
    pub status_totals: [usize; 6],
}

#[derive(Debug, Clone, Serialize)]
pub struct QueryResult {
    pub total: usize,
    pub facets: BTreeMap<String, Facet>,
    pub rows: Vec<Row>,
    pub bandwidth: Bandwidth,
    #[serde(rename = "countryBandwidth")]
    pub country_bandwidth: Bandwidth,
    pub stats: Stats,
    #[serde(rename = "elapsedMs")]
    pub elapsed_ms: u64,
}

const FACET_FIELDS: [&str; 8] = [
    "ip",
    "method",
    "status",
    "statusClass",
    "path",
    "referer",
    "ua",
    "country",
];

struct Compiled {
    q: String,
    ip: BTreeSet<u32>,
    method: BTreeSet<u16>,
    status: BTreeSet<i32>,
    path: BTreeSet<u32>,
    referer: BTreeSet<u32>,
    ua: BTreeSet<u32>,
    country: BTreeSet<u16>,
    status_class: BTreeSet<i32>,
    sort: String,
    asc: bool,
    offset: usize,
    limit: usize,
    facet_focus: String,
    facet_query: String,
}

fn intern_ids(dict: &Dictionary, values: &[String]) -> BTreeSet<u32> {
    values
        .iter()
        .filter_map(|value| dict.map.get(value).copied())
        .collect()
}

fn compile(data: &LogData, params: &QueryParams) -> Compiled {
    let mut status = BTreeSet::new();
    for value in &params.status {
        if let Ok(code) = value.parse::<i32>() {
            status.insert(code);
        }
    }
    Compiled {
        q: params.q.to_lowercase(),
        ip: intern_ids(&data.dict_ip, &params.ip),
        method: intern_ids(&data.dict_method, &params.method)
            .into_iter()
            .map(|id| id as u16)
            .collect(),
        status,
        path: intern_ids(&data.dict_path, &params.path),
        referer: intern_ids(&data.dict_referer, &params.referer),
        ua: intern_ids(&data.dict_ua, &params.ua),
        country: intern_ids(&data.dict_country, &params.country)
            .into_iter()
            .map(|id| id as u16)
            .collect(),
        status_class: params
            .status_class
            .iter()
            .copied()
            .filter(|class| *class != 0)
            .collect(),
        sort: if params.sort.is_empty() {
            "time".to_string()
        } else {
            params.sort.clone()
        },
        asc: params.dir == "asc",
        offset: params.offset,
        limit: if params.limit == 0 {
            50
        } else {
            params.limit.min(200)
        },
        facet_focus: params.facet_focus.clone(),
        facet_query: params.facet_query.to_lowercase(),
    }
}

fn matches(
    data: &LogData,
    row: usize,
    params: &QueryParams,
    f: &Compiled,
    skip: Option<&str>,
) -> bool {
    if skip != Some("date") {
        if let Some(from) = params.date_from
            && data.time_ms[row] < from
        {
            return false;
        }
        if let Some(to) = params.date_to
            && data.time_ms[row] > to
        {
            return false;
        }
    }
    if skip != Some("bytes") {
        if let Some(min) = params.bytes_min
            && data.bytes[row] < min
        {
            return false;
        }
        if let Some(max) = params.bytes_max
            && data.bytes[row] > max
        {
            return false;
        }
    }
    if !f.q.is_empty() && skip != Some("q") {
        let found = data.dict_ip.lower[data.ip[row] as usize].contains(&f.q)
            || data.dict_method.lower[data.method[row] as usize].contains(&f.q)
            || data.dict_path.lower[data.path[row] as usize].contains(&f.q)
            || data.dict_referer.lower[data.referer[row] as usize].contains(&f.q)
            || data.dict_ua.lower[data.ua[row] as usize].contains(&f.q)
            || data.dict_country.lower[data.country[row] as usize].contains(&f.q)
            || data.status[row].to_string().contains(&f.q);
        if !found {
            return false;
        }
    }
    if skip != Some("ip") && !f.ip.is_empty() && !f.ip.contains(&data.ip[row]) {
        return false;
    }
    if skip != Some("method") && !f.method.is_empty() && !f.method.contains(&data.method[row]) {
        return false;
    }
    if skip != Some("status") && !f.status.is_empty() && !f.status.contains(&data.status[row]) {
        return false;
    }
    if skip != Some("path") && !f.path.is_empty() && !f.path.contains(&data.path[row]) {
        return false;
    }
    if skip != Some("referer") && !f.referer.is_empty() && !f.referer.contains(&data.referer[row]) {
        return false;
    }
    if skip != Some("ua") && !f.ua.is_empty() && !f.ua.contains(&data.ua[row]) {
        return false;
    }
    if skip != Some("country") && !f.country.is_empty() && !f.country.contains(&data.country[row]) {
        return false;
    }
    if skip != Some("statusClass") && !f.status_class.is_empty() {
        let class = data.status[row] / 100;
        if !f.status_class.contains(&class) {
            return false;
        }
    }
    true
}

fn column_value(data: &LogData, field: &str, row: usize) -> i64 {
    match field {
        "ip" => data.ip[row] as i64,
        "method" => data.method[row] as i64,
        "status" => data.status[row] as i64,
        "bytes" => data.bytes[row],
        "path" => data.path[row] as i64,
        "referer" => data.referer[row] as i64,
        "ua" => data.ua[row] as i64,
        "country" => data.country[row] as i64,
        _ => data.time_ms[row],
    }
}

fn dict_for<'a>(data: &'a LogData, field: &str) -> Option<&'a Dictionary> {
    match field {
        "ip" => Some(&data.dict_ip),
        "method" => Some(&data.dict_method),
        "path" => Some(&data.dict_path),
        "referer" => Some(&data.dict_referer),
        "ua" => Some(&data.dict_ua),
        "country" => Some(&data.dict_country),
        _ => None,
    }
}

fn selected_values<'a>(field: &str, params: &'a QueryParams, f: &'a Compiled) -> Vec<String> {
    match field {
        "ip" => params.ip.clone(),
        "method" => params.method.clone(),
        "status" => params.status.clone(),
        "path" => params.path.clone(),
        "referer" => params.referer.clone(),
        "ua" => params.ua.clone(),
        "country" => params.country.clone(),
        "statusClass" => f.status_class.iter().map(ToString::to_string).collect(),
        _ => Vec::new(),
    }
}

fn facet_values(data: &LogData, field: &str, params: &QueryParams, f: &Compiled) -> Facet {
    let focused = f.facet_focus == field && !f.facet_query.is_empty();
    let limit = if focused { 60 } else { 12 };
    let mut counts: BTreeMap<i64, usize> = BTreeMap::new();
    for row in 0..data.time_ms.len() {
        if !matches(data, row, params, f, Some(field)) {
            continue;
        }
        let key = if field == "statusClass" {
            (data.status[row] / 100) as i64
        } else {
            column_value(data, field, row)
        };
        *counts.entry(key).or_insert(0) += 1;
    }
    let distinct = counts.len();
    let dict = dict_for(data, field);
    let mut values: Vec<FacetValue> = counts
        .into_iter()
        .map(|(key, count)| {
            let value = match dict {
                Some(d) => d
                    .values
                    .get(key as usize)
                    .cloned()
                    .unwrap_or_else(|| key.to_string()),
                None => key.to_string(),
            };
            FacetValue {
                value,
                count,
                key: key.to_string(),
            }
        })
        .collect();
    if focused {
        values.retain(|entry| entry.value.to_lowercase().contains(&f.facet_query));
    }
    let mut seen: BTreeSet<String> = values.iter().map(|entry| entry.value.clone()).collect();
    for value in selected_values(field, params, f) {
        if seen.insert(value.clone()) {
            values.push(FacetValue {
                key: value.clone(),
                value,
                count: 0,
            });
        }
    }
    values.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.value.cmp(&b.value)));
    values.truncate(limit);
    Facet { values, distinct }
}

mod bandwidth;
use bandwidth::*;

pub fn run_query(data: &LogData, params: &QueryParams) -> QueryResult {
    let started = Instant::now();
    let f = compile(data, params);
    let n = data.time_ms.len();
    let mut matched: Vec<u32> = Vec::with_capacity(n);
    let mut by_ip: BTreeMap<u32, Agg> = BTreeMap::new();
    let mut by_country: BTreeMap<u16, Agg> = BTreeMap::new();
    let mut bytes_sum = 0;
    let mut bytes_count = 0;
    let mut status_totals = [0usize; 6];

    for k in 0..n {
        let row = if f.sort == "time" {
            if f.asc {
                data.order[k] as usize
            } else {
                data.order[n - 1 - k] as usize
            }
        } else {
            k
        };
        if !matches(data, row, params, &f, None) {
            continue;
        }
        matched.push(row as u32);
        let row_bytes = data.bytes[row].max(0);
        if data.bytes[row] >= 0 {
            bytes_sum += data.bytes[row];
            bytes_count += 1;
        }
        let ip_stat = by_ip.entry(data.ip[row]).or_default();
        ip_stat.bytes += row_bytes;
        ip_stat.requests += 1;
        *ip_stat.uas.entry(data.ua[row]).or_default() += row_bytes;
        let country_stat = by_country.entry(data.country[row]).or_default();
        country_stat.bytes += row_bytes;
        country_stat.requests += 1;
        *country_stat.ips.entry(data.ip[row]).or_default() += row_bytes;
        let class = data.status[row] / 100;
        if (1..=5).contains(&class) {
            status_totals[class as usize] += 1;
        }
    }

    if f.sort != "time" {
        let field = f.sort.as_str();
        matched.sort_by(|a, b| {
            let av = column_value(data, field, *a as usize);
            let bv = column_value(data, field, *b as usize);
            let cmp = av.cmp(&bv).then_with(|| a.cmp(b));
            if f.asc { cmp } else { cmp.reverse() }
        });
    }

    let rows = matched
        .iter()
        .skip(f.offset)
        .take(f.limit)
        .map(|&row| {
            let row = row as usize;
            Row {
                index: row as u32,
                time: data.format_time(row as u32),
                ip: data.dict_ip.values[data.ip[row] as usize].clone(),
                country: data.country_codes[data.country[row] as usize].clone(),
                country_name: data.dict_country.values[data.country[row] as usize].clone(),
                method: data.dict_method.values[data.method[row] as usize].clone(),
                status: if data.status[row] == 0 {
                    "-".to_string()
                } else {
                    data.status[row].to_string()
                },
                bytes: if data.bytes[row] < 0 {
                    "-".to_string()
                } else {
                    data.bytes[row].to_string()
                },
                path: data.dict_path.values[data.path[row] as usize].clone(),
                referer: data.dict_referer.values[data.referer[row] as usize].clone(),
                ua: data.dict_ua.values[data.ua[row] as usize].clone(),
                raw: data.raw_line(row as u32),
            }
        })
        .collect();

    let mut facets = BTreeMap::new();
    for field in FACET_FIELDS {
        facets.insert(field.to_string(), facet_values(data, field, params, &f));
    }

    QueryResult {
        total: matched.len(),
        facets,
        rows,
        bandwidth: bandwidth_of(data, &by_ip),
        country_bandwidth: country_bandwidth_of(data, &by_country),
        stats: Stats {
            bytes_sum,
            bytes_avg: average(bytes_sum, bytes_count),
            bytes_count,
            status_totals,
        },
        elapsed_ms: started.elapsed().as_millis() as u64,
    }
}

#[cfg(test)]
#[path = "tests/query/mod.rs"]
mod tests;
