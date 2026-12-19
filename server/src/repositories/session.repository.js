import { query } from '../config/database.js';
import { config } from '../config/env.js';

function mapSessionRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    description: row.description,
    sessionMode: row.session_mode,
    allowAnonymousJoining: row.allow_anonymous_joining,
    showResultsAutomatically: row.show_results_automatically,
    qaModerationRequired: Boolean(row.qa_moderation_required),
    openEndedPrompt: row.open_ended_prompt || '',
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    participantCount: row.participant_count !== undefined ? Number(row.participant_count) : 0,
    pollCount: row.poll_count !== undefined ? Number(row.poll_count) : 0,
    questionCount: row.question_count !== undefined ? Number(row.question_count) : 0,
  };
}

export async function insertSession(
  {
    code,
    title,
    description,
    hostTokenHash,
    sessionMode,
    allowAnonymousJoining,
    showResultsAutomatically,
    status,
  },
  dbConfig = config.db
) {
  const startedAtSql = status === 'active' ? 'NOW()' : 'NULL';
  const result = await query(
    `INSERT INTO sessions (
       code, title, description, host_token_hash, session_mode,
       allow_anonymous_joining, show_results_automatically, status, started_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, ${startedAtSql})
     RETURNING id, code, title, description, session_mode,
               allow_anonymous_joining, show_results_automatically, status,
               created_at, updated_at, started_at, ended_at`,
    [
      code,
      title,
      description ?? null,
      hostTokenHash,
      sessionMode,
      allowAnonymousJoining,
      showResultsAutomatically,
      status,
    ],
    dbConfig
  );
  return mapSessionRow(result.rows[0]);
}

export async function findSessionByIdWithAuth(sessionId, dbConfig = config.db) {
  const result = await query(
    `SELECT s.id, s.code, s.title, s.description, s.host_token_hash, s.session_mode,
            s.allow_anonymous_joining, s.show_results_automatically, s.qa_moderation_required, s.open_ended_prompt, s.status,
            s.created_at, s.updated_at, s.started_at, s.ended_at,
            (SELECT COUNT(*) FROM participants p WHERE p.session_id = s.id) AS participant_count,
            (SELECT COUNT(*) FROM polls pl WHERE pl.session_id = s.id) AS poll_count,
            (SELECT COUNT(*) FROM qa_questions q WHERE q.session_id = s.id AND q.status <> 'deleted') AS question_count
     FROM sessions s
     WHERE s.id = $1`,
    [sessionId],
    dbConfig
  );

  const row = result.rows[0];
  if (!row) return null;
  return {
    ...mapSessionRow(row),
    hostTokenHash: row.host_token_hash,
  };
}

export async function findSessionsByTokenHashes(tokenHashes, dbConfig = config.db) {
  if (!Array.isArray(tokenHashes) || tokenHashes.length === 0) {
    return [];
  }

  const result = await query(
    `SELECT s.id, s.code, s.title, s.description, s.session_mode,
            s.allow_anonymous_joining, s.show_results_automatically, s.status,
            s.created_at, s.updated_at, s.started_at, s.ended_at,
            (SELECT COUNT(*) FROM participants p WHERE p.session_id = s.id) AS participant_count,
            (SELECT COUNT(*) FROM polls pl WHERE pl.session_id = s.id) AS poll_count,
            (SELECT COUNT(*) FROM qa_questions q WHERE q.session_id = s.id AND q.status <> 'deleted') AS question_count
     FROM sessions s
     WHERE s.host_token_hash = ANY($1::text[])
     ORDER BY s.created_at DESC
     LIMIT 50`,
    [tokenHashes],
    dbConfig
  );

  return result.rows.map(mapSessionRow);
}

export async function updateSessionSettings(sessionId, updates, dbConfig = config.db) {
  const fields = [];
  const values = [];
  let idx = 1;

  if (updates.title !== undefined) {
    fields.push(`title = $${idx++}`);
    values.push(updates.title);
  }
  if (updates.description !== undefined) {
    fields.push(`description = $${idx++}`);
    values.push(updates.description);
  }
  if (updates.sessionMode !== undefined) {
    fields.push(`session_mode = $${idx++}`);
    values.push(updates.sessionMode);
  }
  if (updates.allowAnonymousJoining !== undefined) {
    fields.push(`allow_anonymous_joining = $${idx++}`);
    values.push(updates.allowAnonymousJoining);
  }
  if (updates.showResultsAutomatically !== undefined) {
    fields.push(`show_results_automatically = $${idx++}`);
    values.push(updates.showResultsAutomatically);
  }
  if (updates.qaModerationRequired !== undefined) {
    fields.push(`qa_moderation_required = $${idx++}`);
    values.push(updates.qaModerationRequired);
  }
  if (updates.openEndedPrompt !== undefined) {
    fields.push(`open_ended_prompt = $${idx++}`);
    values.push(updates.openEndedPrompt);
  }
  if (updates.status !== undefined) {
    fields.push(`status = $${idx++}`);
    values.push(updates.status);
    if (updates.status === 'active') {
      fields.push('started_at = COALESCE(started_at, NOW())');
      fields.push('ended_at = NULL');
    } else if (updates.status === 'closed' || updates.status === 'completed') {
      fields.push('ended_at = NOW()');
    }
  }

  fields.push('updated_at = NOW()');
  values.push(sessionId);

  const result = await query(
    `UPDATE sessions
     SET ${fields.join(', ')}
     WHERE id = $${idx}
     RETURNING id, code, title, description, session_mode,
               allow_anonymous_joining, show_results_automatically, qa_moderation_required, open_ended_prompt, status,
               created_at, updated_at, started_at, ended_at`,
    values,
    dbConfig
  );

  return mapSessionRow(result.rows[0]);
}

export async function deleteDraftSession(sessionId, dbConfig = config.db) {
  const result = await query(
    `DELETE FROM sessions
     WHERE id = $1 AND status = 'draft'
     RETURNING id`,
    [sessionId],
    dbConfig
  );
  return result.rows[0] || null;
}

export const findById = findSessionByIdWithAuth;

export async function findByCode(code, dbConfig = config.db) {
  const result = await query(
    `SELECT id, code, title, description, session_mode,
            allow_anonymous_joining, show_results_automatically, qa_moderation_required, open_ended_prompt, status,
            created_at, updated_at, started_at, ended_at
     FROM sessions
     WHERE UPPER(code) = UPPER($1)
     LIMIT 1`,
    [String(code || '').trim()],
    dbConfig
  );
  return mapSessionRow(result.rows[0]);
}
