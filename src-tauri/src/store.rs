use rusqlite::{Connection, OptionalExtension, params};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::path::Path;

pub struct Store(Connection);
type Result<T> = rusqlite::Result<T>;

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path)?;
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON;
  CREATE TABLE IF NOT EXISTS checkpoint(id INTEGER PRIMARY KEY, snapshot TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS ledger(channel TEXT, game TEXT, player TEXT, name TEXT, month TEXT, points INTEGER, won INTEGER, votes INTEGER, PRIMARY KEY(channel,game,player));
  CREATE TEMP TABLE session AS SELECT * FROM ledger LIMIT 0;")?;
        Ok(Self(db))
    }
    pub fn restore<T: DeserializeOwned>(&self) -> Result<Option<T>> {
        self.restore_row(1)
    }
    pub fn restore_library<T: DeserializeOwned>(&self) -> Result<T> {
        self.restore_row(2)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }
    fn restore_row<T: DeserializeOwned>(&self, id: i64) -> Result<Option<T>> {
        self.0
            .query_row("SELECT snapshot FROM checkpoint WHERE id=?1", [id], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
            .map(|s| serde_json::from_str(&s).map_err(|_| rusqlite::Error::InvalidQuery))
            .transpose()
    }
    // The score transaction and the recovery checkpoint move together. Only the
    // session table sees simulated people. Never persist viewer messages here.
    #[cfg(test)]
    pub fn save(
        &mut self,
        state: &impl Serialize,
        finish: Option<(&str, &Value, bool)>,
        undo: Option<(&str, &str)>,
    ) -> Result<()> {
        self.save_with_library(state, None, finish, undo)
    }
    pub fn save_with_library(
        &mut self,
        state: &impl Serialize,
        library: Option<String>,
        finish: Option<(&str, &Value, bool)>,
        undo: Option<(&str, &str)>,
    ) -> Result<()> {
        let snapshot = serde_json::to_string(state).map_err(|_| rusqlite::Error::InvalidQuery)?;
        self.save_snapshot(snapshot, library, finish, undo)
    }
    fn save_snapshot(
        &mut self,
        snapshot: String,
        library: Option<String>,
        finish: Option<(&str, &Value, bool)>,
        undo: Option<(&str, &str)>,
    ) -> Result<()> {
        let tx = self.0.transaction()?;
        tx.execute("INSERT OR REPLACE INTO checkpoint VALUES(1,?1)", [snapshot])?;
        // Row 2 changes only on a library edit or the first save after startup.
        if let Some(packs) = library {
            tx.execute("INSERT OR REPLACE INTO checkpoint VALUES(2,?1)", [packs])?;
        }
        if let Some((channel, game)) = undo {
            tx.execute(
                "DELETE FROM session WHERE channel=?1 AND game=?2",
                [channel, game],
            )?;
            tx.execute(
                "DELETE FROM ledger WHERE channel=?1 AND game=?2",
                [channel, game],
            )?;
        }
        if let Some((channel, host, history)) = finish {
            let month = chrono::Local::now().format("%Y-%m").to_string();
            let game = host["matchId"].as_str().unwrap();
            for score in host["scores"].as_array().unwrap() {
                let args = params![
                    channel,
                    game,
                    score["id"].as_str(),
                    score["name"].as_str(),
                    month,
                    score["points"].as_i64(),
                    score["champion"].as_bool(),
                    score["votes"].as_i64()
                ];
                tx.execute("INSERT INTO session VALUES(?,?,?,?,?,?,?,?)", args)?;
                if history && channel.starts_with("twitch:") {
                    tx.execute(
                        "INSERT OR REPLACE INTO ledger VALUES(?,?,?,?,?,?,?,?)",
                        args,
                    )?;
                }
            }
        }
        tx.commit()
    }
    pub fn records(&self, channel: &str, period: &str) -> Result<Value> {
        let query = match period {
            "session" => {
                "SELECT player,name,sum(points),sum(won),max(points),sum(votes) FROM session WHERE channel=?1 GROUP BY player ORDER BY 3 DESC,4 DESC"
            }
            "month" => {
                "SELECT player,name,sum(points),sum(won),max(points),sum(votes) FROM ledger WHERE channel=?1 AND month=strftime('%Y-%m','now','localtime') GROUP BY player ORDER BY 4 DESC,5 DESC"
            }
            "all" => {
                "SELECT player,name,sum(points),sum(won),max(points),sum(votes) FROM ledger WHERE channel=?1 GROUP BY player ORDER BY 4 DESC,5 DESC"
            }
            _ => return Err(rusqlite::Error::InvalidQuery),
        };
        Self::read_totals(self.0.prepare(query)?, channel)
    }
    // All three reporting periods share this column contract. Reject an invalid
    // row rather than rendering a partial table that looks complete.
    fn read_totals(mut stmt: rusqlite::Statement<'_>, channel: &str) -> Result<Value> {
        let rows = stmt.query_map([channel], |r| {
            Ok(json!({
                "id":r.get::<_,String>(0)?,
                "name":r.get::<_,String>(1)?,
                "points":r.get::<_,i64>(2)?,
                "wins":r.get::<_,i64>(3)?,
                "best":r.get::<_,i64>(4)?,
                "votes":r.get::<_,i64>(5)?
            }))
        })?;
        Ok(Value::Array(rows.collect::<Result<Vec<_>>>()?))
    }
    pub fn erase(&mut self, channel: &str, id: Option<String>) -> Result<()> {
        let tx = self.0.transaction()?;
        tx.execute(
            "DELETE FROM ledger WHERE channel=?1 AND (?2 IS NULL OR player=?2)",
            params![channel, id],
        )?;
        tx.execute(
            "DELETE FROM session WHERE channel=?1 AND (?2 IS NULL OR player=?2)",
            params![channel, id],
        )?;
        tx.commit()
    }
}
#[test]
fn archive_is_private_and_reversible() {
    let mut db = Store::open(Path::new(":memory:")).unwrap();
    let scores = json!({"matchId":"1","scores":[{"id":"p","name":"A","points":6,"champion":true,"votes":3}]});
    assert!(db.restore::<Value>().unwrap().is_none());
    for (key, persist) in [("offline", true), ("twitch:2", false), ("twitch:3", true)] {
        db.save(&1, Some((key, &scores, persist)), None).unwrap();
        assert_eq!(db.records(key, "session").unwrap()[0]["wins"], 1);
        assert_eq!(
            db.records(key, "all").unwrap().as_array().unwrap().len(),
            usize::from(key == "twitch:3")
        );
    }
    assert_eq!(db.restore::<u64>().unwrap(), Some(1));
    assert!(db.restore::<String>().is_err());
    assert!(db.records("offline", "wrong").is_err());
    assert_eq!(db.records("twitch:3", "month").unwrap()[0]["votes"], 3);
    db.save(&2, None, Some(("twitch:3", "1"))).unwrap();
    assert_eq!(db.records("twitch:3", "all").unwrap(), json!([]));
    db.erase("offline", Some("p".into())).unwrap();
    db.erase("twitch:2", None).unwrap();
    assert_eq!(db.records("offline", "session").unwrap(), json!([]));
    assert_eq!(db.records("twitch:2", "session").unwrap(), json!([]));
}
#[cfg(test)]
mod failure_tests {
    use super::*;
    fn fixture() -> Store {
        let mut db = Store::open(Path::new(":memory:")).unwrap();
        db.save(&1, None, None).unwrap();
        db
    }
    #[test]
    fn library_and_game_save_atomically_and_unchanged_packs_are_reused() {
        let mut db = fixture();
        assert!(db.restore_library::<u64>().is_err());
        db.save_with_library(&2, Some("42".into()), None, None)
            .unwrap();
        db.save(&3, None, None).unwrap();
        assert_eq!(db.restore_library::<u64>().unwrap(), 42);
        assert!(db.restore_library::<String>().is_err());
        db.0.execute_batch("CREATE TRIGGER fail BEFORE INSERT ON checkpoint WHEN new.id=2 BEGIN SELECT RAISE(ABORT, 'full'); END;").unwrap();
        assert!(
            db.save_with_library(&4, Some("100".into()), None, None)
                .is_err()
        );
        assert_eq!(db.restore::<u64>().unwrap(), Some(3));
        assert_eq!(db.restore_library::<u64>().unwrap(), 42);
    }
    #[test]
    fn checkpoint_and_archive_roll_back_as_one_unit() {
        let host = json!({"matchId":"number2","scores":[{"id":"001","name":"A","points":5,"champion":true,"votes":4}]});
        let key = "twitch:123";
        for table in ["ledger", "session"] {
            let mut db = fixture();
            db.0.execute_batch(&format!("DROP TABLE {table}")).unwrap();
            assert!(db.save(&2, Some((key, &host, true)), None).is_err());
            assert!(db.save(&3, None, Some((key, "number2"))).is_err());
            assert!(db.erase(key, None).is_err());
            assert_eq!(db.restore::<u64>().unwrap(), Some(1));
            if table == "ledger" {
                assert_eq!(db.records(key, "session").unwrap(), json!([]));
                assert!(db.records(key, "month").is_err());
            }
        }
        let mut db = fixture();
        db.0.execute_batch("BEGIN IMMEDIATE").unwrap();
        assert!(db.save(&2, None, None).is_err());
        assert!(db.erase(key, None).is_err());
        db.0.execute_batch("ROLLBACK").unwrap();
        let mut malformed = std::collections::BTreeMap::from([(vec![1, 2], 3)]);
        assert!(db.save(&malformed, None, None).is_err());
        assert_eq!(db.restore::<u64>().unwrap(), Some(1));
        malformed.clear();
        db.save(&malformed, None, None).unwrap();
        assert_eq!(db.restore::<Value>().unwrap(), Some(json!({})));
        db.0.execute_batch("DROP TABLE checkpoint").unwrap();
        assert!(db.save(&2, None, None).is_err());
        assert!(db.restore::<Value>().is_err());
    }
    #[test]
    fn invalid_rows_fail_without_partial_output() {
        let db = fixture();
        let unscoped = db.0.prepare("SELECT 'a','A',6,1,6,1").unwrap();
        assert!(matches!(
            Store::read_totals(unscoped, "twitch:1"),
            Err(rusqlite::Error::InvalidParameterCount(..))
        ));
        let missing_best =
            db.0.prepare("SELECT 'a','A',6,1,NULL,1 WHERE ?1='twitch:1'")
                .unwrap();
        assert!(matches!(
            Store::read_totals(missing_best, "twitch:1"),
            Err(rusqlite::Error::InvalidColumnType(4, ..))
        ));
        for field in ["player", "name", "points", "won", "votes"] {
            let db = fixture();
            db.0.execute_batch(&format!(
                "INSERT INTO ledger VALUES('twitch:1','a','1','A','2024-10',4,1,9);
               INSERT INTO ledger VALUES('twitch:1','b','2','B','2024-10',3,0,8);
               UPDATE ledger SET {field}=NULL WHERE game='b';"
            ))
            .unwrap();
            assert!(db.records("twitch:1", "all").is_err());
        }
    }
    #[test]
    fn reopen_before_and_after_erase() {
        let tmp = std::env::temp_dir().join(format!(
            "acro-db-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        assert!(Store::open(&tmp.join("missing").join("store.sqlite")).is_err());
        std::fs::create_dir(&tmp).unwrap();
        let corrupt = tmp.join("corrupt.sqlite");
        std::fs::write(&corrupt, [0x77u8; 512]).unwrap();
        assert!(Store::open(&corrupt).is_err());
        std::fs::remove_file(corrupt).unwrap();
        let file = tmp.join("store.sqlite");
        {
            let mut db = Store::open(&file).unwrap();
            for n in 1..=2 {
                let scores = json!({"matchId":n.to_string(),"scores":[{"id":"abc","name":"A","champion":n==2,"points":n*4,"votes":n+2},{"id":"def","name":"B","champion":false,"points":1,"votes":1}]});
                db.save(&n, Some(("twitch:1", &scores, true)), None)
                    .unwrap();
            }
            db.0.execute_batch("UPDATE ledger SET month='2000-01' WHERE game='1'")
                .unwrap();
            assert_eq!(db.records("twitch:1", "session").unwrap()[0]["points"], 12);
        }
        {
            let mut db = Store::open(&file).unwrap();
            assert_eq!(db.restore::<i64>().unwrap(), Some(2));
            assert_eq!(db.records("twitch:1", "session").unwrap(), json!([]));
            assert_eq!(db.records("twitch:1", "month").unwrap()[0]["points"], 8);
            assert_eq!(
                db.records("twitch:1", "all").unwrap()[0],
                json!({"id":"abc","name":"A","best":8,"wins":1,"points":12,"votes":7})
            );
            db.erase("twitch:1", Some("abc".into())).unwrap();
            assert_eq!(db.records("twitch:1", "all").unwrap()[0]["id"], "def");
            db.erase("twitch:1", None).unwrap();
        }
        assert_eq!(
            Store::open(&file)
                .unwrap()
                .records("twitch:1", "all")
                .unwrap(),
            json!([])
        );
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(tmp).unwrap();
    }
}
