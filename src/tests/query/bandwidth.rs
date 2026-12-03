
use super::*;

#[test]
fn bandwidth_ranks_all_matched_rows_and_uses_shares() {
    let data = fixture();
    let result = query(
        &data,
        QueryParams {
            limit: 1,
            ..Default::default()
        },
    );
    let bandwidth = &result.bandwidth;
    assert_eq!(bandwidth.total_bytes, 1500);
    assert_eq!(
        bandwidth
            .leaders
            .iter()
            .map(|l| l.ip.as_str())
            .collect::<Vec<_>>(),
        vec!["2.2.2.2", "4.4.4.4", "1.1.1.1", "3.3.3.3"]
    );
    assert_eq!(
        bandwidth
            .leaders
            .iter()
            .map(|l| l.bytes)
            .collect::<Vec<_>>(),
        vec![800, 400, 300, 0]
    );
    assert_eq!(bandwidth.leaders[0].requests, 2);
    assert_eq!(bandwidth.leaders[0].share, 800.0 / 1500.0);
    assert_eq!(bandwidth.leaders[3].share, 0.0);
    assert_eq!(bandwidth.leaders[3].requests, 1);
    assert!(bandwidth.leaders[0].ips.is_empty());
    assert_eq!(
        bandwidth.leaders[0]
            .uas
            .iter()
            .map(|u| (u.ua.as_str(), u.bytes))
            .collect::<Vec<_>>(),
        vec![("UA-C", 800)]
    );

    let filtered = query(
        &data,
        QueryParams {
            status: vec!["500".to_string()],
            ..Default::default()
        },
    );
    assert_eq!(filtered.bandwidth.total_bytes, 300);
    assert_eq!(filtered.bandwidth.leaders.len(), 1);
    assert_eq!(filtered.bandwidth.leaders[0].share, 1.0);

    let six = build(&[
        spec("1.1.1.1", 200, 100, "UA-A", 1),
        spec("2.2.2.2", 200, 200, "UA-A", 2),
        spec("3.3.3.3", 200, 300, "UA-A", 3),
        spec("4.4.4.4", 200, 400, "UA-A", 4),
        spec("5.5.5.5", 200, 500, "UA-A", 5),
        spec("6.6.6.6", 200, 600, "UA-A", 6),
    ]);
    let top = query(&six, QueryParams::default());
    assert_eq!(top.bandwidth.leaders.len(), 5);
    assert_eq!(
        top.bandwidth
            .leaders
            .iter()
            .map(|l| l.bytes)
            .collect::<Vec<_>>(),
        vec![600, 500, 400, 300, 200]
    );
}

#[test]
fn country_bandwidth_skips_unknown_country() {
    let data = fixture();
    let result = query(&data, QueryParams::default());
    let countries = &result.country_bandwidth;
    assert_eq!(countries.total_bytes, 1500);
    assert_eq!(
        countries
            .leaders
            .iter()
            .map(|l| (l.country_name.as_str(), l.bytes, l.requests))
            .collect::<Vec<_>>(),
        vec![
            ("Australia", 800, 2),
            ("Brazil", 400, 1),
            ("United States", 300, 2)
        ]
    );
    assert_eq!(countries.leaders[0].country, "AU");
    assert_eq!(countries.leaders[0].share, 800.0 / 1500.0);
    assert!(countries.leaders[0].uas.is_empty());
    assert_eq!(
        countries.leaders[0]
            .ips
            .iter()
            .map(|i| (i.ip.as_str(), i.bytes))
            .collect::<Vec<_>>(),
        vec![("2.2.2.2", 800)]
    );

    let only_unknown = build(&[spec("9.9.9.9", 200, 123, "UA-A", 1)]);
    assert_eq!(
        query(&only_unknown, QueryParams::default())
            .country_bandwidth
            .total_bytes,
        0
    );
}

#[test]
fn stats_count_non_negative_bytes_and_round_half_up() {
    let data = fixture();
    let stats = query(&data, QueryParams::default()).stats;
    assert_eq!(stats.bytes_sum, 1500);
    assert_eq!(stats.bytes_count, 5);
    assert_eq!(stats.bytes_avg, 300);
    assert_eq!(stats.status_totals, [0, 0, 2, 1, 2, 1]);

    let halves = build(&[
        spec("1.1.1.1", 200, 1, "UA-A", 1),
        spec("1.1.1.1", 200, 2, "UA-A", 2),
    ]);
    assert_eq!(query(&halves, QueryParams::default()).stats.bytes_avg, 2);
}
