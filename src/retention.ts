import type { DatabaseSync } from 'node:sqlite'

export type Retention = {
  events?: number | null
  reviews?: number | null
}

function limit(name: string, value: number | null | undefined): number | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1)
    throw Error('Invalid retention.' + name + ': expected a positive integer or null.')
  return value
}

export function normalizeRetention(retention?: Retention): { events: number | null; reviews: number | null } {
  if (retention !== undefined && (typeof retention !== 'object' || retention === null || Array.isArray(retention)))
    throw Error('Invalid retention config: expected an object with optional events and reviews limits.')
  return {
    events: limit('events', retention?.events),
    reviews: limit('reviews', retention?.reviews),
  }
}

// Called under the Tasks constructor's write lock. Count submissions before any
// trimming so old review numbers can never refer to new work, even after restarts.
// By default full history is preserved; existing 0.3.0 trimming triggers are removed
// unless positive caps are explicitly configured.
export function installRetention(db: DatabaseSync, retention?: Retention) {
  const { events, reviews } = normalizeRetention(retention)
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='task_totals'").get()) {
    db.exec(`
      CREATE TABLE task_totals(task TEXT PRIMARY KEY, events INTEGER NOT NULL, submissions INTEGER NOT NULL);
      INSERT INTO task_totals
        SELECT task, count(*), sum(action='submit') FROM task_events GROUP BY task;
    `)
  }
  db.exec(`
    DROP TRIGGER IF EXISTS count_task_events;
    DROP TRIGGER IF EXISTS retain_task_events;
    DROP TRIGGER IF EXISTS retain_task_reviews;

    CREATE TRIGGER count_task_events AFTER INSERT ON task_events BEGIN
      INSERT INTO task_totals VALUES(NEW.task, 1, NEW.action='submit')
        ON CONFLICT(task) DO UPDATE SET events=events+1, submissions=submissions+excluded.submissions;
    END;
  `)
  if (events !== null) {
    db.exec(`
      DELETE FROM task_events WHERE rowid IN (
        SELECT id FROM (
          SELECT rowid id, row_number() OVER (PARTITION BY task ORDER BY rowid DESC) n FROM task_events
        ) WHERE n > ${events}
      );
      CREATE TRIGGER retain_task_events AFTER INSERT ON task_events BEGIN
        DELETE FROM task_events WHERE task=NEW.task AND rowid <= (
          SELECT rowid FROM task_events WHERE task=NEW.task ORDER BY rowid DESC LIMIT 1 OFFSET ${events}
        );
      END;
    `)
  }
  if (reviews !== null) {
    db.exec(`
      DELETE FROM task_reviews WHERE rowid IN (
        SELECT id FROM (
          SELECT rowid id, row_number() OVER (PARTITION BY task ORDER BY rowid DESC) n FROM task_reviews
        ) WHERE n > ${reviews}
      );
      CREATE TRIGGER retain_task_reviews AFTER INSERT ON task_reviews BEGIN
        DELETE FROM task_reviews WHERE task=NEW.task AND rowid <= (
          SELECT rowid FROM task_reviews WHERE task=NEW.task ORDER BY rowid DESC LIMIT 1 OFFSET ${reviews}
        );
      END;
    `)
  }
}
