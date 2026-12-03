
use super::*;

#[test]
fn sorting_honors_time_order_columns_and_direction() {
    let data = fixture();
    let desc = query(&data, QueryParams::default());
    assert_eq!(indices(&desc), vec![5, 2, 4, 0, 3, 1]);
    assert_eq!(desc.rows[0].raw, "raw line 5");

    let asc = query(
        &data,
        QueryParams {
            sort: "time".to_string(),
            dir: "asc".to_string(),
            ..Default::default()
        },
    );
    assert_eq!(indices(&asc), vec![1, 3, 0, 4, 2, 5]);
    assert_eq!(asc.rows[0].time, "2023-11-14 14:13:30");

    let bytes_asc = query(
        &data,
        QueryParams {
            sort: "bytes".to_string(),
            dir: "asc".to_string(),
            ..Default::default()
        },
    );
    assert_eq!(indices(&bytes_asc), vec![3, 0, 1, 2, 4, 5]);
    let bytes_desc = query(
        &data,
        QueryParams {
            sort: "bytes".to_string(),
            ..Default::default()
        },
    );
    assert_eq!(indices(&bytes_desc), vec![5, 4, 2, 1, 0, 3]);

    let status_asc = query(
        &data,
        QueryParams {
            sort: "status".to_string(),
            dir: "asc".to_string(),
            ..Default::default()
        },
    );
    assert_eq!(indices(&status_asc), vec![0, 5, 3, 4, 1, 2]);
    let status_desc = query(
        &data,
        QueryParams {
            sort: "status".to_string(),
            ..Default::default()
        },
    );
    assert_eq!(indices(&status_desc), vec![2, 1, 4, 3, 5, 0]);
}

#[test]
fn pagination_clamps_limit_and_offset() {
    let data = fixture();
    assert_eq!(query(&data, QueryParams::default()).rows.len(), 6);
    let page = query(
        &data,
        QueryParams {
            offset: 1,
            limit: 2,
            ..Default::default()
        },
    );
    assert_eq!(indices(&page), vec![2, 4]);
    assert_eq!(page.total, 6);
    let capped = query(
        &data,
        QueryParams {
            limit: 500,
            ..Default::default()
        },
    );
    assert_eq!(capped.rows.len(), 6);
    let past_end = query(
        &data,
        QueryParams {
            offset: 100,
            ..Default::default()
        },
    );
    assert!(past_end.rows.is_empty());
    assert_eq!(past_end.total, 6);
}
