use super::{Bandwidth, BandwidthLeader, IpBytes, UaBytes};
use crate::model::{LogData, UNKNOWN_COUNTRY};
use std::collections::BTreeMap;

#[derive(Default)]
pub(super) struct Agg {
    pub(super) bytes: i64,
    pub(super) requests: usize,
    pub(super) uas: BTreeMap<u32, i64>,
    pub(super) ips: BTreeMap<u32, i64>,
}

fn sorted_uas(data: &LogData, uas: &BTreeMap<u32, i64>) -> Vec<UaBytes> {
    let mut result: Vec<UaBytes> = uas
        .iter()
        .map(|(id, bytes)| UaBytes {
            ua: data
                .dict_ua
                .values
                .get(*id as usize)
                .cloned()
                .unwrap_or_default(),
            bytes: *bytes,
        })
        .collect();
    result.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.ua.cmp(&b.ua)));
    result
}

fn sorted_ips(data: &LogData, ips: &BTreeMap<u32, i64>) -> Vec<IpBytes> {
    let mut result: Vec<IpBytes> = ips
        .iter()
        .map(|(id, bytes)| IpBytes {
            ip: data
                .dict_ip
                .values
                .get(*id as usize)
                .cloned()
                .unwrap_or_default(),
            bytes: *bytes,
        })
        .collect();
    result.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.ip.cmp(&b.ip)));
    result
}

fn share(bytes: i64, total: i64) -> f64 {
    if total == 0 {
        0.0
    } else {
        bytes as f64 / total as f64
    }
}

pub(super) fn bandwidth_of(data: &LogData, by_ip: &BTreeMap<u32, Agg>) -> Bandwidth {
    let total_bytes: i64 = by_ip.values().map(|stat| stat.bytes).sum();
    let mut leaders: Vec<BandwidthLeader> = by_ip
        .iter()
        .map(|(ip_id, stat)| {
            let country_id = *data.country_by_ip.get(*ip_id as usize).unwrap_or(&0) as usize;
            BandwidthLeader {
                ip: data
                    .dict_ip
                    .values
                    .get(*ip_id as usize)
                    .cloned()
                    .unwrap_or_default(),
                country: data
                    .country_codes
                    .get(country_id)
                    .cloned()
                    .unwrap_or_default(),
                country_name: data
                    .dict_country
                    .values
                    .get(country_id)
                    .cloned()
                    .unwrap_or_default(),
                bytes: stat.bytes,
                requests: stat.requests,
                share: share(stat.bytes, total_bytes),
                uas: sorted_uas(data, &stat.uas),
                ips: Vec::new(),
            }
        })
        .collect();
    leaders.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.ip.cmp(&b.ip)));
    leaders.truncate(5);
    Bandwidth {
        total_bytes,
        leaders,
    }
}

pub(super) fn country_bandwidth_of(data: &LogData, by_country: &BTreeMap<u16, Agg>) -> Bandwidth {
    let mut total_bytes = 0;
    let mut leaders: Vec<BandwidthLeader> = Vec::new();
    for (country_id, stat) in by_country {
        let name = data
            .dict_country
            .values
            .get(*country_id as usize)
            .map(String::as_str)
            .unwrap_or("");
        if name == UNKNOWN_COUNTRY {
            continue;
        }
        total_bytes += stat.bytes;
        leaders.push(BandwidthLeader {
            ip: String::new(),
            country: data
                .country_codes
                .get(*country_id as usize)
                .cloned()
                .unwrap_or_default(),
            country_name: name.to_string(),
            bytes: stat.bytes,
            requests: stat.requests,
            share: 0.0,
            uas: Vec::new(),
            ips: sorted_ips(data, &stat.ips),
        });
    }
    for leader in &mut leaders {
        leader.share = share(leader.bytes, total_bytes);
    }
    leaders.sort_by(|a, b| {
        b.bytes
            .cmp(&a.bytes)
            .then_with(|| a.country_name.cmp(&b.country_name))
    });
    leaders.truncate(5);
    Bandwidth {
        total_bytes,
        leaders,
    }
}

pub(super) fn average(bytes_sum: i64, bytes_count: usize) -> i64 {
    if bytes_count == 0 {
        return 0;
    }
    let count = bytes_count as i64;
    let quotient = bytes_sum / count;
    let remainder = bytes_sum % count;
    if remainder * 2 >= count {
        quotient + 1
    } else {
        quotient
    }
}
