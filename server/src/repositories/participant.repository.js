import { query } from '../config/database.js';
import { config } from '../config/env.js';

function mapPublicSessionRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    description: row.description,
    sessionMode: row.session_mode,
    allowAnonymousJoining: row.allow_anonymous_joining,
    showResultsAutomatically: row.show_results_automatically,
    openEndedPrompt: row.open_ended_prompt || '',
    status: row.status,
  };
}

function mapParticipantRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    sessionId: row.session_id,
    displayName: row.display_name,
    isAnonymous: row.display_name === null,
    joinedAt: row.joined_at,
    lastSeenAt: row.last_seen_at,
  };
}

export async function findSessionByCode(code, dbConfig = config.db) {
  const result = await query(
    `SELECT id, code, title, description, session_mode,
            allow_anonymous_joining, show_results_automatically, open_ended_prompt, status
     FROM sessions
     WHERE UPPER(code) = UPPER($1)`,
    [code],
    dbConfig
  );
  return mapPublicSessionRow(result.rows[0]);
}

export async function insertParticipant(
  { sessionId, displayName, participantTokenHash },
  dbConfig = config.db
) {
  const result = await query(
    `INSERT INTO participants (session_id, display_name, participant_token_hash, last_seen_at)
     VALUES ($1, $2, $3, NOW())
     RETURNING id, session_id, display_name, joined_at, last_seen_at`,
    [sessionId, displayName ?? null, participantTokenHash],
    dbConfig
  );
  return mapParticipantRow(result.rows[0]);
}

export async function findParticipantBySessionAndTokenHash(
  sessionId,
  participantTokenHash,
  dbConfig = config.db
) {
  const result = await query(
    `SELECT id, session_id, display_name, joined_at, last_seen_at
     FROM participants
     WHERE session_id = $1 AND participant_token_hash = $2`,
    [sessionId, participantTokenHash],
    dbConfig
  );
  return mapParticipantRow(result.rows[0]);
}

export async function touchParticipantLastSeen(participantId, dbConfig = config.db) {
  const result = await query(
    `UPDATE participants
     SET last_seen_at = NOW()
     WHERE id = $1
     RETURNING id, session_id, display_name, joined_at, last_seen_at`,
    [participantId],
    dbConfig
  );
  return mapParticipantRow(result.rows[0]);
}

export async function findById(participantId, dbConfig = config.db) {
  const result = await query(
    `SELECT id, session_id, display_name, joined_at, last_seen_at
     FROM participants
     WHERE id = $1
     LIMIT 1`,
    [participantId],
    dbConfig
  );
  return mapParticipantRow(result.rows[0]);
}
