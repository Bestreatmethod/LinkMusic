// 验证 tauri-plugin-sql 底层 bundled SQLite 是否编译了 FTS5 模块。
// 这是 v1 搜索功能的前置条件（否则回退到 LIKE）。
use sqlx::sqlite::SqlitePool;

#[tokio::test]
async fn fts5_virtual_table_works() {
    let pool = SqlitePool::connect("sqlite::memory:")
        .await
        .expect("open in-memory db");

    // 建一张 FTS5 虚拟表，模拟曲库搜索索引
    sqlx::query(
        "CREATE VIRTUAL TABLE tracks_fts USING fts5(title, artist, album)",
    )
    .execute(&pool)
    .await
    .expect("create fts5 virtual table (FTS5 module must be compiled in)");

    // 插入样例
    sqlx::query("INSERT INTO tracks_fts (title, artist, album) VALUES (?, ?, ?)")
        .bind("Bohemian Rhapsody")
        .bind("Queen")
        .bind("A Night at the Opera")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO tracks_fts (title, artist, album) VALUES (?, ?, ?)")
        .bind("We Will Rock You")
        .bind("Queen")
        .bind("News of the World")
        .execute(&pool)
        .await
        .unwrap();

    // MATCH 查询
    let titles: Vec<String> = sqlx::query_scalar(
        "SELECT title FROM tracks_fts WHERE tracks_fts MATCH ? ORDER BY rowid",
    )
    .bind("Queen")
    .fetch_all(&pool)
    .await
    .expect("fts5 MATCH query");

    assert_eq!(titles.len(), 2, "expected both Queen tracks");
    assert!(titles.contains(&"Bohemian Rhapsody".to_string()));

    // 验证编译选项里确实有 FTS5（双重确认）
    let opts: Vec<String> =
        sqlx::query_scalar("PRAGMA compile_options")
            .fetch_all(&pool)
            .await
            .unwrap();
    let has_fts5 = opts.iter().any(|o| o.contains("FTS5"));
    assert!(has_fts5, "SQLite compiled without FTS5: {:?}", opts);
}
