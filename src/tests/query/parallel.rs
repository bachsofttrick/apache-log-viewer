use super::*;
use rayon::ThreadPoolBuilder;

const IPS: [&str; 8] = [
    "1.1.1.1", "2.2.2.2", "3.3.3.3", "4.4.4.4", "5.5.5.5", "6.6.6.6", "7.7.7.7", "8.8.8.8",
];
const UAS: [&str; 4] = ["UA-A", "UA-B", "UA-C", "UA-D"];

fn large_fixture() -> LogData {
    let specs: Vec<Spec> = (0..10_000)
        .map(|i| {
            let status = if i % 3 == 0 { 404 } else { 200 };
            spec(
                IPS[i % IPS.len()],
                status,
                i as i64 % 1000,
                UAS[i % UAS.len()],
                i as i64,
            )
        })
        .collect();
    build(&specs)
}

fn without_timing(result: &QueryResult) -> serde_json::Value {
    let mut value = serde_json::to_value(result).unwrap();
    value.as_object_mut().unwrap().remove("elapsedMs");
    value
}

#[test]
fn parallel_scan_matches_single_thread_result() {
    let data = large_fixture();
    let single = ThreadPoolBuilder::new().num_threads(1).build().unwrap();
    let parallel = ThreadPoolBuilder::new().num_threads(4).build().unwrap();

    let cases = [
        QueryParams::default(),
        QueryParams {
            dir: "asc".to_string(),
            ..Default::default()
        },
        QueryParams {
            sort: "bytes".to_string(),
            ..Default::default()
        },
        QueryParams {
            sort: "ip".to_string(),
            dir: "asc".to_string(),
            offset: 100,
            limit: 200,
            ..Default::default()
        },
        QueryParams {
            status: vec!["404".to_string()],
            ..Default::default()
        },
        QueryParams {
            q: "ua-a".to_string(),
            ..Default::default()
        },
        QueryParams {
            facet_focus: "ip".to_string(),
            facet_query: "1.1.1.1".to_string(),
            ..Default::default()
        },
        QueryParams {
            bytes_min: Some(100),
            bytes_max: Some(500),
            ..Default::default()
        },
    ];

    for params in cases {
        let one = single.install(|| query(&data, params.clone()));
        let many = parallel.install(|| query(&data, params));
        assert_eq!(without_timing(&one), without_timing(&many));
    }
}

#[test]
fn chunked_scan_aggregates_every_row() {
    let data = large_fixture();
    let result = query(
        &data,
        QueryParams {
            limit: 5,
            ..Default::default()
        },
    );
    assert_eq!(result.total, 10_000);
    assert_eq!(indices(&result), vec![9999, 9998, 9997, 9996, 9995]);
    assert_eq!(
        result.facets["status"]
            .values
            .iter()
            .map(|entry| entry.count)
            .sum::<usize>(),
        10_000
    );
    let status_counts: Vec<(&str, usize)> = values(&result.facets["status"])
        .into_iter()
        .filter(|(_, count)| *count > 0)
        .collect();
    assert_eq!(status_counts, vec![("200", 6666), ("404", 3334)]);
    assert_eq!(result.stats.status_totals[2], 6666);
    assert_eq!(result.stats.status_totals[4], 3334);
    assert_eq!(result.bandwidth.total_bytes, result.stats.bytes_sum);
}
