import type { Actor } from '../service/context';
import type { Link } from './schemas';

export interface ChangeLogEntry {
  // the row's id, and the write's token: the batch's later statements
  // run only if this row exists (EXISTS ... change_log WHERE id = ?)
  id: string;
  linkId: string;
  actor: Actor;
  action: 'create' | 'update' | 'delete';
  before: Link | null;
  after: Link | null;
  at: string;
  // the link's updated_at when this statement runs: the row is written
  // only if the link is in that state, so it never records a change
  // that did not happen
  guardUpdatedAt: string;
  // the bulk plan this change applies, if any
  batchId?: string;
}

// The change_log row of one link change, for the change's own batch.
// before and after are the API's Link objects, so the log reads like
// the API. An update or delete puts it first, guarded by the updated_at
// it read, and guards every later statement on this row's id, which is
// unique to the write: two writers that compute the same new
// updated_at cannot both write (Decision 10).
export function changeLogStatement(db: D1Database, e: ChangeLogEntry): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO change_log (id, link_id, actor_kind, actor_id, action,
         batch_id, before_json, after_json, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?10, ?6, ?7, ?8
       WHERE EXISTS (SELECT 1 FROM link WHERE id = ?2 AND updated_at = ?9)`,
    )
    .bind(
      e.id,
      e.linkId,
      e.actor.kind,
      e.actor.id,
      e.action,
      e.before === null ? null : JSON.stringify(e.before),
      e.after === null ? null : JSON.stringify(e.after),
      e.at,
      e.guardUpdatedAt,
      e.batchId ?? null,
    );
}
