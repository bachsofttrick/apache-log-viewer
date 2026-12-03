
use super::*;

#[test]
fn status_and_status_class_filters() {
    let data = fixture();
    let by_status = query(
        &data,
        QueryParams {
            status: vec!["500".to_string()],
            ..Default::default()
        },
    );
    assert_eq!(by_status.total, 1);
    assert_eq!(indices(&by_status), vec![2]);
    assert_eq!(by_status.rows[0].ip, "2.2.2.2");
    assert_eq!(values(&by_status.facets["ip"]), vec![("2.2.2.2", 1)]);

    let by_class = query(
        &data,
        QueryParams {
            status_class: vec![5],
            ..Default::default()
        },
    );
    assert_eq!(indices(&by_class), indices(&by_status));
    // The statusClass facet skips its own filter, so it counts every class.
    assert_eq!(
        values(&by_class.facets["statusClass"]),
        vec![("2", 2), ("4", 2), ("3", 1), ("5", 1)]
    );

    let mixed = query(
        &data,
        QueryParams {
            status_class: vec![2, 4],
            ..Default::default()
        },
    );
    assert_eq!(mixed.total, 4);
    assert_eq!(mixed.stats.status_totals, [0, 0, 2, 0, 2, 0]);
    let zero_class = query(
        &data,
        QueryParams {
            status_class: vec![0],
            ..Default::default()
        },
    );
    assert_eq!(zero_class.total, 6);
}

#[test]
fn cross_filter_facet_counts() {
    let data = fixture();
    let by_status = query(
        &data,
        QueryParams {
            status: vec!["200".to_string()],
            ..Default::default()
        },
    );
    assert_eq!(
        values(&by_status.facets["ip"]),
        vec![("1.1.1.1", 1), ("2.2.2.2", 1)]
    );
    assert_eq!(values(&by_status.facets["method"]), vec![("GET", 2)]);
    assert_eq!(values(&by_status.facets["statusClass"]), vec![("2", 2)]);

    let by_ip = query(
        &data,
        QueryParams {
            ip: vec!["1.1.1.1".to_string()],
            ..Default::default()
        },
    );
    // The ip facet skips its own dimension, so all IPs are still counted.
    assert_eq!(
        values(&by_ip.facets["ip"]),
        vec![
            ("1.1.1.1", 2),
            ("2.2.2.2", 2),
            ("3.3.3.3", 1),
            ("4.4.4.4", 1)
        ]
    );
    // The status facet sees the ip filter.
    assert_eq!(
        values(&by_ip.facets["status"]),
        vec![("200", 1), ("404", 1)]
    );
    assert_eq!(by_ip.facets["ip"].distinct, 4);
}

#[test]
fn q_search_lowercases_and_searches_dictionaries_and_status() {
    let data = fixture();
    assert_eq!(
        query(
            &data,
            QueryParams {
                q: "GET".to_string(),
                ..Default::default()
            }
        )
        .total,
        6
    );
    assert_eq!(
        indices(&query(
            &data,
            QueryParams {
                q: "ua-c".to_string(),
                ..Default::default()
            }
        )),
        vec![5, 2]
    );
    assert_eq!(
        indices(&query(
            &data,
            QueryParams {
                q: "brazil".to_string(),
                ..Default::default()
            }
        )),
        vec![4]
    );
    assert_eq!(
        indices(&query(
            &data,
            QueryParams {
                q: "404".to_string(),
                ..Default::default()
            }
        )),
        vec![1]
    );
    assert_eq!(
        indices(&query(
            &data,
            QueryParams {
                q: "2.2.2.2".to_string(),
                ..Default::default()
            }
        )),
        vec![5, 2]
    );
}

#[test]
fn date_and_byte_bounds() {
    let data = fixture();
    let dates = query(
        &data,
        QueryParams {
            date_from: Some(1_700_000_000_000 + 20_000),
            date_to: Some(1_700_000_000_000 + 40_000),
            ..Default::default()
        },
    );
    assert_eq!(indices(&dates), vec![4, 0, 3]);

    let sized = query(
        &data,
        QueryParams {
            bytes_min: Some(200),
            bytes_max: Some(400),
            ..Default::default()
        },
    );
    assert_eq!(indices(&sized), vec![2, 4, 1]);

    let missing = query(
        &data,
        QueryParams {
            bytes_min: Some(-1),
            bytes_max: Some(-1),
            ..Default::default()
        },
    );
    assert_eq!(indices(&missing), vec![3]);
    assert_eq!(missing.rows[0].bytes, "-");
}
