import type { DatabaseSync } from 'node:sqlite'

// Storage limits are independent of the smaller per-response limits.
export const retainedEvents = 128
export const retainedReviews = 32

// Called under the Tasks constructor's write lock. Count submissions before trimming
// so old review numbers can never refer to new work, even after many restarts.
export function installRetention(db: DatabaseSync) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='task_totals'").get()) return
  db.exec(`
    CREATE TABLE task_totals(task TEXT PRIMARY KEY, events INTEGER NOT NULL, submissions INTEGER NOT NULL);
    INSERT INTO task_totals
      SELECT task, count(*), sum(action='submit') FROM task_events GROUP BY task;

    DELETE FROM task_events WHERE rowid IN (
      SELECT id FROM (
        SELECT rowid id, row_number() OVER (PARTITION BY task ORDER BY rowid DESC) n FROM task_events
      ) WHERE n > ${retainedEvents}
    );
    DELETE FROM task_reviews WHERE rowid IN (
      SELECT id FROM (
        SELECT rowid id, row_number() OVER (PARTITION BY task ORDER BY rowid DESC) n FROM task_reviews
      ) WHERE n > ${retainedReviews}
    );

    CREATE TRIGGER retain_task_events AFTER INSERT ON task_events BEGIN
      INSERT INTO task_totals VALUES(NEW.task, 1, NEW.action='submit')
        ON CONFLICT(task) DO UPDATE SET events=events+1, submissions=submissions+excluded.submissions;
      DELETE FROM task_events WHERE task=NEW.task AND rowid <= (
        SELECT rowid FROM task_events WHERE task=NEW.task ORDER BY rowid DESC LIMIT 1 OFFSET ${retainedEvents}
      );
    END;
    CREATE TRIGGER retain_task_reviews AFTER INSERT ON task_reviews BEGIN
      DELETE FROM task_reviews WHERE task=NEW.task AND rowid <= (
        SELECT rowid FROM task_reviews WHERE task=NEW.task ORDER BY rowid DESC LIMIT 1 OFFSET ${retainedReviews}
      );
    END;
  `)
}
