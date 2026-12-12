import type { Actor } from '../service/context';
import type { Link } from './schemas';

export interface ChangeLogEntry {
  linkId: string;
  actor: Actor;
  action: 'create' | 'update' | 'delete';
  before: Link | null;
  after: Link | null;
  at: string;
  // the link's updated_at once the rest of the batch has run: the row
  // is written only if the link is in that state, so it never records
  // a change that did not happen
  guardUpdatedAt: string;
}

// The change_log row of one link change, for the change's own batch.
// before and after are the API's Link objects, so the log reads like
// the API.
export function changeLogStatement(db: D1Database, e: ChangeLogEntry): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO change_log (id, link_id, actor_kind, actor_id, action,
         batch_id, before_json, after_json, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, NULL, ?6, ?7, ?8
       WHERE EXISTS (SELECT 1 FROM link WHERE id = ?2 AND updated_at = ?9)`,
    )
    .bind(
      crypto.randomUUID(),
      e.linkId,
      e.actor.kind,
      e.actor.id,
      e.action,
      e.before === null ? null : JSON.stringify(e.before),
      e.after === null ? null : JSON.stringify(e.after),
      e.at,
      e.guardUpdatedAt,
    );
}
