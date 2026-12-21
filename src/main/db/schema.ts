export const CURRENT_SCHEMA_VERSION = 68

/**
 * "Implement document" flow (v55). `document_runs` is one spec document turned into tickets
 * and merged, ticket by ticket, into an integration branch; `runner_client_id` /
 * `runner_heartbeat_at` are the single-owner lease of the client driving it.
 * `document_run_items` are its extracted tickets with their orchestration state (`item_key` is
 * the document's own task id: "key" is an SQL keyword). `document_run_events` is the
 * append-only audit log, ordered by its autoincrement id. `session_final_messages` keeps the
 * last turn state each session reported (one row per session: a turn end with its final
 * message, a blocking question or permission, or busy again), which a run reads when its
 * renderer was not watching.
 * Only the run → project and item / event → run links are foreign keys: worktree rows are
 * archived rather than deleted, and markdown-backed boards have no kanban_tickets row, so
 * `integration_worktree_id`, `worktree_id`, `ticket_id` and the session ids are plain ids.
 * `document_runs.ticket_id` (v57) is the run's own board ticket, the one that is moved to Done
 * to merge the integration branch. `migration_session_id` / `migration_started_at` /
 * `migration_owner_pid` (v58) are the session executing a finished run's migrations, while one
 * is, and the app instance it runs in. A run on a connection project (v60) has an integration
 * INSTANCE instead of an integration worktree: `integration_connection_id` /
 * `integration_connection_path` and `members` (JSON, one integration worktree per member
 * project); its items have `connection_id` and `members` (JSON, one worktree per member with
 * that member's merge bookkeeping) instead of `worktree_id`. The `document_update_*` item
 * columns (v65) track the post-merge step in which a merged ticket's session updates the run's
 * source document; `document_update_report` is JSON. `document_runs.source_kind` (v61) says
 * where a run's tickets come from: `document` (extracted from `source_path`), or `tickets`
 * (adopted from the board, `source_path` = '', items linked to their tickets from the start).
 * `document_run_items.worktree_cleaned_at` (v62) is when the run cleaned a finished ticket's
 * worktree of what git does not track; set once and never cleared.
 * `document_run_items.worktree_clean_status` (v63) is `cleaning` while that clean is running,
 * null otherwise.
 * CREATE TABLE IF NOT EXISTS, replayed by ensureDocumentFlowTables() in database.ts.
 */
export const DOCUMENT_FLOW_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS document_runs (
    id                        TEXT PRIMARY KEY,
    project_id                TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title                     TEXT NOT NULL,
    source_kind               TEXT NOT NULL DEFAULT 'document',
    source_path               TEXT NOT NULL,
    run_dir                   TEXT NOT NULL,
    document_path             TEXT DEFAULT NULL,
    status                    TEXT NOT NULL DEFAULT 'extracting',
    error                     TEXT DEFAULT NULL,
    config                    TEXT NOT NULL DEFAULT '{}',
    extraction                TEXT DEFAULT NULL,
    base_branch               TEXT DEFAULT NULL,
    base_sha                  TEXT DEFAULT NULL,
    integration_branch        TEXT DEFAULT NULL,
    integration_worktree_id   TEXT DEFAULT NULL,
    integration_worktree_path TEXT DEFAULT NULL,
    integration_connection_id   TEXT DEFAULT NULL,
    integration_connection_path TEXT DEFAULT NULL,
    members                   TEXT DEFAULT NULL,
    ticket_id                 TEXT DEFAULT NULL,
    report                    TEXT DEFAULT NULL,
    migration_session_id      TEXT DEFAULT NULL,
    migration_started_at      TEXT DEFAULT NULL,
    migration_owner_pid       INTEGER DEFAULT NULL,
    runner_client_id          TEXT DEFAULT NULL,
    runner_heartbeat_at       TEXT DEFAULT NULL,
    created_at                TEXT NOT NULL,
    updated_at                TEXT NOT NULL,
    started_at                TEXT DEFAULT NULL,
    finished_at               TEXT DEFAULT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_document_runs_project ON document_runs(project_id, created_at);
  CREATE TABLE IF NOT EXISTS document_run_items (
    id                TEXT PRIMARY KEY,
    run_id            TEXT NOT NULL REFERENCES document_runs(id) ON DELETE CASCADE,
    item_key          TEXT NOT NULL,
    position          INTEGER NOT NULL DEFAULT 0,
    title             TEXT NOT NULL,
    summary           TEXT NOT NULL DEFAULT '',
    description       TEXT NOT NULL DEFAULT '',
    kind              TEXT NOT NULL DEFAULT 'change',
    depends_on        TEXT NOT NULL DEFAULT '[]',
    has_migration     INTEGER NOT NULL DEFAULT 0,
    size              TEXT DEFAULT NULL,
    conflict_risk     TEXT DEFAULT NULL,
    doc_status        TEXT NOT NULL DEFAULT 'unknown',
    selected          INTEGER NOT NULL DEFAULT 1,
    figures           TEXT NOT NULL DEFAULT '[]',
    open_questions    TEXT NOT NULL DEFAULT '[]',
    verification_suggested TEXT NOT NULL DEFAULT '[]',
    verification      TEXT NOT NULL DEFAULT '[]',
    verification_reason TEXT NOT NULL DEFAULT '',
    launch_config     TEXT DEFAULT NULL,
    status            TEXT NOT NULL DEFAULT 'pending',
    status_detail     TEXT DEFAULT NULL,
    ticket_id         TEXT DEFAULT NULL,
    worktree_id       TEXT DEFAULT NULL,
    connection_id     TEXT DEFAULT NULL,
    members           TEXT DEFAULT NULL,
    session_id        TEXT DEFAULT NULL,
    fix_ticket_id     TEXT DEFAULT NULL,
    fix_session_id    TEXT DEFAULT NULL,
    branch_name       TEXT DEFAULT NULL,
    verdict           TEXT DEFAULT NULL,
    nudge_count       INTEGER NOT NULL DEFAULT 0,
    conflict_attempts INTEGER NOT NULL DEFAULT 0,
    conflict_head TEXT DEFAULT NULL,
    fix_attempts      INTEGER NOT NULL DEFAULT 0,
    continue_attempts INTEGER NOT NULL DEFAULT 0,
    pre_merge_sha     TEXT DEFAULT NULL,
    merge_sha         TEXT DEFAULT NULL,
    last_prompt_at    TEXT DEFAULT NULL,
    last_checked_at   TEXT DEFAULT NULL,
    retry_at          TEXT DEFAULT NULL,
    wait_until        TEXT DEFAULT NULL,
    wait_timeouts     INTEGER NOT NULL DEFAULT 0,
    document_update_status      TEXT DEFAULT NULL,
    document_update_detail      TEXT DEFAULT NULL,
    document_update_queued_at   TEXT DEFAULT NULL,
    document_update_attempts    INTEGER NOT NULL DEFAULT 0,
    document_update_hash        TEXT DEFAULT NULL,
    document_update_report      TEXT DEFAULT NULL,
    document_update_finished_at TEXT DEFAULT NULL,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    started_at        TEXT DEFAULT NULL,
    finished_at       TEXT DEFAULT NULL,
    worktree_cleaned_at TEXT DEFAULT NULL,
    worktree_clean_status TEXT DEFAULT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_document_run_items_run ON document_run_items(run_id, position);
  CREATE TABLE IF NOT EXISTS document_run_events (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id  TEXT NOT NULL REFERENCES document_runs(id) ON DELETE CASCADE,
    item_id TEXT DEFAULT NULL,
    at      TEXT NOT NULL,
    type    TEXT NOT NULL,
    message TEXT NOT NULL,
    data    TEXT DEFAULT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_document_run_events_run ON document_run_events(run_id, id);
  CREATE TABLE IF NOT EXISTS session_final_messages (
    session_id TEXT PRIMARY KEY,
    state      TEXT NOT NULL DEFAULT 'ended',
    text       TEXT NOT NULL DEFAULT '',
    completion TEXT DEFAULT NULL,
    api_error  TEXT DEFAULT NULL,
    hook_event TEXT NOT NULL,
    detail     TEXT DEFAULT NULL,
    background_work INTEGER DEFAULT NULL,
    updated_at TEXT NOT NULL
  );
`

export const DOCUMENT_FLOW_TABLES_DROP_SQL = `
  DROP INDEX IF EXISTS idx_document_run_events_run;
  DROP INDEX IF EXISTS idx_document_run_items_run;
  DROP INDEX IF EXISTS idx_document_runs_project;
  DROP TABLE IF EXISTS session_final_messages;
  DROP TABLE IF EXISTS document_run_events;
  DROP TABLE IF EXISTS document_run_items;
  DROP TABLE IF EXISTS document_runs;
`

/**
 * Voice dictation history (v48): every transcript the local speech model produced, newest
 * first by `created_at`. `text` is the delivered text (after AI cleanup and dictionary passes),
 * `raw_text` the local transcript when it differed. CREATE TABLE IF NOT EXISTS, replayed by
 * ensureVoiceHistoryTable() in database.ts.
 */
export const VOICE_HISTORY_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS voice_history (
    id           TEXT PRIMARY KEY,
    text         TEXT NOT NULL,
    raw_text     TEXT DEFAULT NULL,
    duration_ms  INTEGER NOT NULL DEFAULT 0,
    cleaned      INTEGER NOT NULL DEFAULT 0,
    speech_model TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_voice_history_created ON voice_history(created_at);
`

export const VOICE_HISTORY_TABLES_DROP_SQL = `
  DROP INDEX IF EXISTS idx_voice_history_created;
  DROP TABLE IF EXISTS voice_history;
`

/**
 * Saved ticket labels (v66): the machine-wide catalog behind the coloured tags on kanban cards
 * (shared/lib/ticket-labels.ts), one list for every project on this Mac. `name` is stored as
 * typed (normalised, never upper-cased); `name_key` is its case-insensitive identity, computed
 * in JS (ticketLabelNameKey) because SQLite's NOCASE only folds ASCII, and is unique. `color` is
 * a palette token. A ticket carries snapshots of its labels in its own `labels` JSON column
 * (kanban_tickets.labels, markdown_kanban_card_state.labels, both added by safeAddColumn), so a
 * catalog edit rewrites those snapshots. One-off labels never get a row here. CREATE TABLE IF
 * NOT EXISTS, replayed by ensureTicketLabelTables() in database.ts.
 */
export const TICKET_LABELS_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS ticket_labels (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    name_key   TEXT NOT NULL,
    color      TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_ticket_labels_name_key ON ticket_labels(name_key);
`

export const TICKET_LABELS_TABLES_DROP_SQL = `
  DROP INDEX IF EXISTS idx_ticket_labels_name_key;
  DROP TABLE IF EXISTS ticket_labels;
`

/**
 * Last reported agent status per session (v65), so the Agents board survives a restart.
 * Statuses otherwise live only in memory. No foreign key on purpose: a row is dropped by age,
 * and the board joins `sessions` when reading, so a deleted session simply stops matching.
 * `updated_at` is epoch milliseconds.
 */
export const AGENT_STATUS_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS agent_session_status (
    session_id TEXT PRIMARY KEY,
    status     TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_agent_session_status_updated ON agent_session_status(updated_at);
`

export const AGENT_STATUS_TABLES_DROP_SQL = `
  DROP INDEX IF EXISTS idx_agent_session_status_updated;
  DROP TABLE IF EXISTS agent_session_status;
`

/**
 * In-app notification inbox (v66): one row per event worth the user's attention (an agent
 * finished, asked a question, needs a permission, has a plan ready). No foreign keys on purpose:
 * the inbox is history and must outlive the sessions, worktrees and projects it points at; the
 * ids are only used to navigate, and a stale target is handled by the caller. `read_at` NULL
 * means unread.
 */
export const NOTIFICATIONS_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS notifications (
    id          TEXT PRIMARY KEY,
    kind        TEXT NOT NULL,
    title       TEXT NOT NULL,
    body        TEXT NOT NULL,
    project_id  TEXT,
    worktree_id TEXT,
    session_id  TEXT,
    created_at  TEXT NOT NULL,
    read_at     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at);
  CREATE INDEX IF NOT EXISTS idx_notifications_read ON notifications(read_at);
`

/**
 * Automations (v67): scheduled agent runs. `schedule_cron` is the compiled expression the
 * scheduler evaluates (the preset / time / day columns only round-trip the editor).
 * `next_run_at` is epoch ms and doubles as the compare-and-swap token that makes a due slot
 * fire exactly once even when two app instances share the database. Runs keep their worktree
 * and session ids without foreign keys: history must outlive a deleted worktree.
 */
export const AUTOMATIONS_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS automations (
    id                   TEXT PRIMARY KEY,
    name                 TEXT NOT NULL,
    project_id           TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    prompt               TEXT NOT NULL,
    agent_sdk            TEXT NOT NULL,
    model_provider_id    TEXT,
    model_id             TEXT,
    model_variant        TEXT,
    mode                 TEXT NOT NULL DEFAULT 'build',
    workspace_mode       TEXT NOT NULL DEFAULT 'new_per_run',
    worktree_id          TEXT REFERENCES worktrees(id) ON DELETE SET NULL,
    base_branch          TEXT,
    schedule_preset      TEXT NOT NULL,
    schedule_time        TEXT NOT NULL,
    schedule_day         INTEGER NOT NULL DEFAULT 1,
    schedule_cron        TEXT NOT NULL,
    timezone             TEXT NOT NULL,
    enabled              INTEGER NOT NULL DEFAULT 1,
    missed_grace_minutes INTEGER NOT NULL DEFAULT 720,
    next_run_at          INTEGER,
    last_run_at          INTEGER,
    created_at           TEXT NOT NULL,
    updated_at           TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_automations_due ON automations(enabled, next_run_at);
  CREATE INDEX IF NOT EXISTS idx_automations_project ON automations(project_id);

  CREATE TABLE IF NOT EXISTS automation_runs (
    id               TEXT PRIMARY KEY,
    automation_id    TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
    run_number       INTEGER NOT NULL,
    title            TEXT NOT NULL,
    trigger          TEXT NOT NULL,
    scheduled_for    INTEGER NOT NULL,
    status           TEXT NOT NULL,
    worktree_id      TEXT,
    session_id       TEXT,
    output_snapshot  TEXT,
    error            TEXT,
    error_code       TEXT,
    occurrence_count INTEGER NOT NULL DEFAULT 1,
    created_at       INTEGER NOT NULL,
    started_at       INTEGER,
    finished_at      INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_automation_runs_automation ON automation_runs(automation_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_automation_runs_status ON automation_runs(status);
  -- One Hive process runs the scheduler at a time; the others wait for its lease to lapse.
  CREATE TABLE IF NOT EXISTS automation_scheduler_lease (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    owner      TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
`

export const AUTOMATIONS_TABLES_DROP_SQL = `
  DROP TABLE IF EXISTS automation_scheduler_lease;
  DROP INDEX IF EXISTS idx_automation_runs_status;
  DROP INDEX IF EXISTS idx_automation_runs_automation;
  DROP TABLE IF EXISTS automation_runs;
  DROP INDEX IF EXISTS idx_automations_project;
  DROP INDEX IF EXISTS idx_automations_due;
  DROP TABLE IF EXISTS automations;
`

export const NOTIFICATIONS_TABLES_DROP_SQL = `
  DROP INDEX IF EXISTS idx_notifications_read;
  DROP INDEX IF EXISTS idx_notifications_created;
  DROP TABLE IF EXISTS notifications;
`

/**
 * Data projects (v66): database connections shown in the sidebar next to git projects
 * (src/shared/data-projects/types.ts). A table of their own, never rows in `projects`: the
 * relay / peer / mobile protocols and every `projects` consumer stay untouched, and an older
 * build sharing this file simply ignores it. `sort_order` shares one integer space with
 * `projects.sort_order` so the sidebar is one ordered list (createProject /
 * createConnectionProject / createDataProject shift both tables; reorderSidebar writes both).
 * `config` and `icon` are JSON TEXT (non-secret connection fields only); booleans are 0/1.
 * `secret_ciphertext` is the `v1:<base64>` Electron safeStorage blob of the JSON secrets, never
 * plaintext; `secret_state` is what was last written ('none' | 'stored' | 'session').
 * `data_query_history` is capped to the newest 1000 rows per project on insert (the index
 * serves both the newest-first listing and the prune); `data_saved_queries` are the user's
 * named queries. Both cascade with their data project. CREATE TABLE IF NOT EXISTS, replayed by
 * ensureDataProjectTables() in database.ts.
 */
export const DATA_PROJECT_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS data_projects (
    id                   TEXT PRIMARY KEY,
    name                 TEXT NOT NULL,
    engine               TEXT NOT NULL,
    config               TEXT NOT NULL DEFAULT '{}',
    icon                 TEXT DEFAULT NULL,
    icon_color           TEXT DEFAULT NULL,
    environment          TEXT NOT NULL DEFAULT 'development',
    color                TEXT DEFAULT NULL,
    safe_mode            TEXT NOT NULL DEFAULT 'half-safe',
    default_limit        INTEGER NOT NULL DEFAULT 1000,
    allow_ai_data_access INTEGER NOT NULL DEFAULT 0,
    pinned               INTEGER NOT NULL DEFAULT 0,
    secret_ciphertext    TEXT DEFAULT NULL,
    secret_state         TEXT NOT NULL DEFAULT 'none',
    sort_order           INTEGER NOT NULL DEFAULT 0,
    created_at           TEXT NOT NULL,
    last_accessed_at     TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_data_projects_sort ON data_projects(sort_order);
  CREATE TABLE IF NOT EXISTS data_query_history (
    id              TEXT PRIMARY KEY,
    data_project_id TEXT NOT NULL REFERENCES data_projects(id) ON DELETE CASCADE,
    database_name   TEXT DEFAULT NULL,
    text            TEXT NOT NULL,
    status          TEXT NOT NULL,
    duration_ms     INTEGER DEFAULT NULL,
    row_count       INTEGER DEFAULT NULL,
    error           TEXT DEFAULT NULL,
    executed_at     TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_data_query_history_project
    ON data_query_history(data_project_id, executed_at DESC);
  CREATE TABLE IF NOT EXISTS data_saved_queries (
    id              TEXT PRIMARY KEY,
    data_project_id TEXT NOT NULL REFERENCES data_projects(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    text            TEXT NOT NULL,
    database_name   TEXT DEFAULT NULL,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_data_saved_queries_project
    ON data_saved_queries(data_project_id);
`

export const DATA_PROJECT_TABLES_DROP_SQL = `
  DROP INDEX IF EXISTS idx_data_saved_queries_project;
  DROP TABLE IF EXISTS data_saved_queries;
  DROP INDEX IF EXISTS idx_data_query_history_project;
  DROP TABLE IF EXISTS data_query_history;
  DROP INDEX IF EXISTS idx_data_projects_sort;
  DROP TABLE IF EXISTS data_projects;
`

export const SCHEMA_SQL = `
-- Projects table
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  description TEXT,
  tags TEXT,
  language TEXT,
  setup_script TEXT DEFAULT NULL,
  run_script TEXT DEFAULT NULL,
  archive_script TEXT DEFAULT NULL,
  worktree_create_script TEXT DEFAULT NULL,
  custom_commands TEXT DEFAULT NULL,
  shell_commands TEXT DEFAULT NULL,
  custom_icon TEXT DEFAULT NULL,
  detected_icon TEXT DEFAULT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  auto_assign_port INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_accessed_at TEXT NOT NULL
);

-- Worktrees table
CREATE TABLE IF NOT EXISTS worktrees (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  branch_name TEXT NOT NULL,
  path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  is_default INTEGER DEFAULT 0,
  branch_renamed INTEGER NOT NULL DEFAULT 0,
  last_message_at INTEGER DEFAULT NULL,
  session_titles TEXT DEFAULT '[]',
  last_model_provider_id TEXT,
  last_model_id TEXT,
  last_model_variant TEXT,
  attachments TEXT DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0,
  context TEXT DEFAULT NULL,
  github_pr_number INTEGER DEFAULT NULL,
  github_pr_url TEXT DEFAULT NULL,
  teleported_to TEXT DEFAULT NULL,
  created_at TEXT NOT NULL,
  last_accessed_at TEXT NOT NULL
);

-- Sessions table
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  worktree_id TEXT REFERENCES worktrees(id) ON DELETE SET NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  opencode_session_id TEXT,
  claude_session_id TEXT,
  mode TEXT NOT NULL DEFAULT 'build',
  draft_input TEXT DEFAULT NULL,
  pinned_to_board INTEGER NOT NULL DEFAULT 0,
  model_provider_id TEXT,
  model_id TEXT,
  model_variant TEXT,
  remote_launch TEXT DEFAULT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);

-- Session messages table (legacy fallback only).
-- NOTE: Keep this table during OpenCode transcript migration; drop in a follow-up
-- migration after stabilization.
CREATE TABLE IF NOT EXISTS session_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  opencode_message_id TEXT,
  opencode_message_json TEXT,
  opencode_parts_json TEXT,
  opencode_timeline_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_activities (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  agent_session_id TEXT,
  thread_id TEXT,
  turn_id TEXT,
  item_id TEXT,
  request_id TEXT,
  kind TEXT NOT NULL,
  tone TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload_json TEXT,
  sequence INTEGER,
  created_at TEXT NOT NULL
);

-- Settings table
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Spaces table
CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  icon_type TEXT NOT NULL DEFAULT 'default',
  icon_value TEXT NOT NULL DEFAULT 'Folder',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Project-Space assignments
CREATE TABLE IF NOT EXISTS project_spaces (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, space_id)
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_worktrees_project ON worktrees(project_id);
CREATE INDEX IF NOT EXISTS idx_sessions_worktree ON sessions(worktree_id);
CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id);
CREATE INDEX IF NOT EXISTS idx_messages_session ON session_messages(session_id);
CREATE INDEX IF NOT EXISTS idx_messages_session_opencode
  ON session_messages(session_id, opencode_message_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_session_opencode_unique
  ON session_messages(session_id, opencode_message_id)
  WHERE opencode_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_session_activities_session_created
  ON session_activities(session_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_session_activities_session_turn
  ON session_activities(session_id, turn_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at);
CREATE INDEX IF NOT EXISTS idx_projects_accessed ON projects(last_accessed_at);
CREATE INDEX IF NOT EXISTS idx_project_spaces_space ON project_spaces(space_id);
CREATE INDEX IF NOT EXISTS idx_project_spaces_project ON project_spaces(project_id);

CREATE TABLE IF NOT EXISTS discord_resources (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  worktree_id TEXT REFERENCES worktrees(id) ON DELETE CASCADE,
  discord_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('category','channel')),
  guild_id TEXT NOT NULL,
  managed_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_discord_resources_project ON discord_resources(project_id);
CREATE INDEX IF NOT EXISTS idx_discord_resources_guild ON discord_resources(guild_id);
`

export interface Migration {
  version: number
  name: string
  up: string
  down: string
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    up: SCHEMA_SQL,
    down: `
      DROP INDEX IF EXISTS idx_project_spaces_project;
      DROP INDEX IF EXISTS idx_project_spaces_space;
      DROP INDEX IF EXISTS idx_discord_resources_guild;
      DROP INDEX IF EXISTS idx_discord_resources_project;
      DROP TABLE IF EXISTS discord_resources;
      DROP INDEX IF EXISTS idx_projects_accessed;
      DROP INDEX IF EXISTS idx_sessions_updated;
      DROP INDEX IF EXISTS idx_messages_session_opencode_unique;
      DROP INDEX IF EXISTS idx_messages_session_opencode;
      DROP INDEX IF EXISTS idx_messages_session;
      DROP INDEX IF EXISTS idx_session_activities_session_turn;
      DROP INDEX IF EXISTS idx_session_activities_session_created;
      DROP INDEX IF EXISTS idx_sessions_project;
      DROP INDEX IF EXISTS idx_sessions_worktree;
      DROP INDEX IF EXISTS idx_worktrees_project;
      DROP TABLE IF EXISTS project_spaces;
      DROP TABLE IF EXISTS spaces;
      DROP TABLE IF EXISTS settings;
      DROP TABLE IF EXISTS session_activities;
      DROP TABLE IF EXISTS session_messages;
      DROP TABLE IF EXISTS sessions;
      DROP TABLE IF EXISTS worktrees;
      DROP TABLE IF EXISTS projects;
    `
  },
  {
    version: 2,
    name: 'add_agent_sdk_column',
    up: `-- NOTE: ALTER TABLE for agent_sdk is handled idempotently by
         -- ensureConnectionTables() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 3,
    name: 'add_connections',
    up: `
      CREATE TABLE IF NOT EXISTS connections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        pinned INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS connection_members (
        id TEXT PRIMARY KEY,
        connection_id TEXT NOT NULL,
        worktree_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        symlink_name TEXT NOT NULL,
        added_at TEXT NOT NULL,
        FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE,
        FOREIGN KEY (worktree_id) REFERENCES worktrees(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_connection_members_connection ON connection_members(connection_id);
      CREATE INDEX IF NOT EXISTS idx_connection_members_worktree ON connection_members(worktree_id);

      -- NOTE: ALTER TABLE for connection_id is handled idempotently by
      -- ensureConnectionTables() in database.ts to avoid "duplicate column" errors.

      CREATE INDEX IF NOT EXISTS idx_sessions_connection ON sessions(connection_id);
    `,
    down: `
      DROP INDEX IF EXISTS idx_sessions_connection;
      DROP INDEX IF EXISTS idx_connection_members_worktree;
      DROP INDEX IF EXISTS idx_connection_members_connection;
      DROP TABLE IF EXISTS connection_members;
      DROP TABLE IF EXISTS connections;
    `
  },
  {
    version: 4,
    name: 'add_connection_color',
    up: `-- NOTE: ALTER TABLE for color is handled idempotently by
         -- ensureConnectionTables() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 5,
    name: 'add_connection_custom_name',
    up: `-- NOTE: ALTER TABLE for custom_name is handled idempotently by
         -- ensureConnectionTables() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 6,
    name: 'add_worktree_attachments',
    up: `ALTER TABLE worktrees ADD COLUMN attachments TEXT DEFAULT '[]'`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 7,
    name: 'add_pinned_columns',
    up: `-- NOTE: ALTER TABLE for pinned is handled idempotently by
         -- ensureConnectionTables() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 8,
    name: 'add_worktree_context',
    up: `ALTER TABLE worktrees ADD COLUMN context TEXT DEFAULT NULL`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 9,
    name: 'add_session_activities',
    up: `
      CREATE TABLE IF NOT EXISTS session_activities (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        agent_session_id TEXT,
        thread_id TEXT,
        turn_id TEXT,
        item_id TEXT,
        request_id TEXT,
        kind TEXT NOT NULL,
        tone TEXT NOT NULL,
        summary TEXT NOT NULL,
        payload_json TEXT,
        sequence INTEGER,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_session_activities_session_created
        ON session_activities(session_id, created_at, id);
      CREATE INDEX IF NOT EXISTS idx_session_activities_session_turn
        ON session_activities(session_id, turn_id, created_at);
    `,
    down: `
      DROP INDEX IF EXISTS idx_session_activities_session_turn;
      DROP INDEX IF EXISTS idx_session_activities_session_created;
      DROP TABLE IF EXISTS session_activities;
    `
  },
  {
    version: 10,
    name: 'add_worktree_github_pr',
    up: `ALTER TABLE worktrees ADD COLUMN github_pr_number INTEGER DEFAULT NULL;
         ALTER TABLE worktrees ADD COLUMN github_pr_url TEXT DEFAULT NULL`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 11,
    name: 'add_kanban_tickets',
    up: `
      CREATE TABLE IF NOT EXISTS kanban_tickets (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT,
        attachments TEXT NOT NULL DEFAULT '[]',
        "column" TEXT NOT NULL DEFAULT 'todo',
        sort_order REAL NOT NULL DEFAULT 0,
        current_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        worktree_id TEXT REFERENCES worktrees(id) ON DELETE SET NULL,
        mode TEXT,
        plan_ready INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_kanban_tickets_project ON kanban_tickets(project_id);
      CREATE INDEX IF NOT EXISTS idx_kanban_tickets_session ON kanban_tickets(current_session_id);
      CREATE INDEX IF NOT EXISTS idx_kanban_tickets_worktree ON kanban_tickets(worktree_id);
    `,
    down: `
      DROP INDEX IF EXISTS idx_kanban_tickets_worktree;
      DROP INDEX IF EXISTS idx_kanban_tickets_session;
      DROP INDEX IF EXISTS idx_kanban_tickets_project;
      DROP TABLE IF EXISTS kanban_tickets;
    `
  },
  {
    version: 12,
    name: 'add_kanban_archived_at',
    up: `ALTER TABLE kanban_tickets ADD COLUMN archived_at TEXT DEFAULT NULL`,
    down: `-- SQLite cannot drop columns; no-op for safety`
  },
  {
    version: 13,
    name: 'add_ticket_followup_messages',
    up: `
      CREATE TABLE IF NOT EXISTS ticket_followup_messages (
        id TEXT PRIMARY KEY,
        ticket_id TEXT NOT NULL REFERENCES kanban_tickets(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'build',
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        source TEXT NOT NULL DEFAULT 'direct',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ticket_followup_messages_ticket
        ON ticket_followup_messages(ticket_id, created_at);
    `,
    down: `
      DROP INDEX IF EXISTS idx_ticket_followup_messages_ticket;
      DROP TABLE IF EXISTS ticket_followup_messages;
    `
  },
  {
    version: 14,
    name: 'add_ticket_followup_messages_role',
    up: `
      ALTER TABLE ticket_followup_messages ADD COLUMN role TEXT NOT NULL DEFAULT 'user';
    `,
    down: `
      ALTER TABLE ticket_followup_messages DROP COLUMN role;
    `
  },
  {
    version: 15,
    name: 'add_kanban_ticket_external_source',
    up: `
      ALTER TABLE kanban_tickets ADD COLUMN external_provider TEXT DEFAULT NULL;
      ALTER TABLE kanban_tickets ADD COLUMN external_id TEXT DEFAULT NULL;
      ALTER TABLE kanban_tickets ADD COLUMN external_url TEXT DEFAULT NULL;
      CREATE INDEX IF NOT EXISTS idx_kanban_tickets_external
        ON kanban_tickets(external_provider, external_id);
    `,
    down: `
      DROP INDEX IF EXISTS idx_kanban_tickets_external;
      ALTER TABLE kanban_tickets DROP COLUMN external_url;
      ALTER TABLE kanban_tickets DROP COLUMN external_id;
      ALTER TABLE kanban_tickets DROP COLUMN external_provider;
    `
  },
  {
    version: 16,
    name: 'add_composite_performance_indexes',
    up: `
      CREATE INDEX IF NOT EXISTS idx_sessions_worktree_status
        ON sessions(worktree_id, status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sessions_connection_status
        ON sessions(connection_id, status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_worktrees_project_status
        ON worktrees(project_id, status, last_accessed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_worktrees_status_message
        ON worktrees(status, last_message_at DESC);
    `,
    down: `
      DROP INDEX IF EXISTS idx_sessions_worktree_status;
      DROP INDEX IF EXISTS idx_sessions_connection_status;
      DROP INDEX IF EXISTS idx_worktrees_project_status;
      DROP INDEX IF EXISTS idx_worktrees_status_message;
    `
  },
  {
    version: 17,
    name: 'add_worktree_base_branch',
    up: `ALTER TABLE worktrees ADD COLUMN base_branch TEXT DEFAULT NULL`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 18,
    name: 'add_ticket_total_tokens',
    up: `ALTER TABLE kanban_tickets ADD COLUMN total_tokens INTEGER NOT NULL DEFAULT 0`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 19,
    name: 'add_project_detected_icon',
    up: `ALTER TABLE projects ADD COLUMN detected_icon TEXT DEFAULT NULL`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 20,
    name: 'add_pinned_to_board_and_ticket_pr',
    up: `ALTER TABLE sessions ADD COLUMN pinned_to_board INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE kanban_tickets ADD COLUMN github_pr_number INTEGER DEFAULT NULL;
         ALTER TABLE kanban_tickets ADD COLUMN github_pr_url TEXT DEFAULT NULL;`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 21,
    name: 'add_ticket_mark',
    up: `ALTER TABLE kanban_tickets ADD COLUMN mark TEXT DEFAULT NULL`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 22,
    name: 'add_ticket_dependencies',
    up: `CREATE TABLE IF NOT EXISTS ticket_dependencies (
  dependent_id TEXT NOT NULL REFERENCES kanban_tickets(id) ON DELETE CASCADE,
  blocker_id TEXT NOT NULL REFERENCES kanban_tickets(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (dependent_id, blocker_id)
);
CREATE INDEX idx_ticket_deps_dependent ON ticket_dependencies(dependent_id);
CREATE INDEX idx_ticket_deps_blocker ON ticket_dependencies(blocker_id);
ALTER TABLE kanban_tickets ADD COLUMN pending_launch_config TEXT DEFAULT NULL;`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 23,
    name: 'add_session_type',
    up: `ALTER TABLE sessions ADD COLUMN session_type TEXT NOT NULL DEFAULT 'default'`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 24,
    name: 'add_ticket_note',
    up: `ALTER TABLE kanban_tickets ADD COLUMN note TEXT DEFAULT NULL`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 25,
    name: 'add_diff_comments',
    up: `CREATE TABLE IF NOT EXISTS diff_comments (
  id TEXT PRIMARY KEY,
  worktree_id TEXT NOT NULL REFERENCES worktrees(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  line_start INTEGER NOT NULL,
  line_end INTEGER,
  anchor_text TEXT,
  anchor_context_before TEXT,
  anchor_context_after TEXT,
  body TEXT NOT NULL,
  is_outdated INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_diff_comments_worktree ON diff_comments(worktree_id);
CREATE INDEX IF NOT EXISTS idx_diff_comments_worktree_file ON diff_comments(worktree_id, file_path);`,
    down: `DROP INDEX IF EXISTS idx_diff_comments_worktree_file;
DROP INDEX IF EXISTS idx_diff_comments_worktree;
DROP TABLE IF EXISTS diff_comments;`
  },
  {
    version: 26,
    name: 'add_ticket_goal',
    up: `
      ALTER TABLE kanban_tickets ADD COLUMN goal_mode INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE kanban_tickets ADD COLUMN goal_success_criteria TEXT DEFAULT NULL;
    `,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 28,
    name: 'add_project_custom_commands',
    up: `ALTER TABLE projects ADD COLUMN custom_commands TEXT DEFAULT NULL`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 29,
    name: 'add_project_worktree_create_script',
    up: `ALTER TABLE projects ADD COLUMN worktree_create_script TEXT DEFAULT NULL`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  // Migrations added on the claude-ui-terminal branch. Appended at the end
  // (v30+) rather than inserted mid-sequence so they never collide with or
  // renumber migrations that already shipped on main. (v27 is intentionally
  // skipped — it briefly held add_claude_session_id before this reordering.)
  {
    version: 30,
    name: 'add_claude_session_id',
    up: `ALTER TABLE sessions ADD COLUMN claude_session_id TEXT DEFAULT NULL`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 31,
    name: 'add_saved_usage_accounts',
    up: `
      CREATE TABLE IF NOT EXISTS saved_usage_accounts (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL CHECK (provider IN ('anthropic','openai')),
        email TEXT NOT NULL,
        credentials_json TEXT NOT NULL,
        last_usage_json TEXT DEFAULT NULL,
        last_fetched_at TEXT DEFAULT NULL,
        status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','stale','error')),
        last_error TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_saved_usage_accounts_provider_email
        ON saved_usage_accounts(provider, email);
      CREATE INDEX IF NOT EXISTS idx_saved_usage_accounts_provider_created
        ON saved_usage_accounts(provider, created_at);
    `,
    down: `
      DROP INDEX IF EXISTS idx_saved_usage_accounts_provider_created;
      DROP INDEX IF EXISTS idx_saved_usage_accounts_provider_email;
      DROP TABLE IF EXISTS saved_usage_accounts;
    `
  },
  {
    version: 32,
    name: 'add_discord_resources',
    up: `
      CREATE TABLE IF NOT EXISTS discord_resources (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        worktree_id TEXT REFERENCES worktrees(id) ON DELETE CASCADE,
        discord_id TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('category','channel')),
        guild_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_discord_resources_project ON discord_resources(project_id);
      CREATE INDEX IF NOT EXISTS idx_discord_resources_guild ON discord_resources(guild_id);
    `,
    down: `
      DROP INDEX IF EXISTS idx_discord_resources_guild;
      DROP INDEX IF EXISTS idx_discord_resources_project;
      DROP TABLE IF EXISTS discord_resources;
    `
  },
  {
    version: 33,
    name: 'add_discord_managed_session_link',
    up: `-- NOTE: ALTER TABLE for managed_session_id is handled idempotently by
         -- ensureConnectionTables() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 34,
    name: 'add_worktree_teleported_to',
    up: `-- NOTE: ALTER TABLE for teleported_to is handled idempotently by
         -- ensureConnectionTables() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 35,
    name: 'add_markdown_kanban_mode',
    up: `
      ALTER TABLE projects ADD COLUMN kanban_storage_mode TEXT NOT NULL DEFAULT 'internal';
      ALTER TABLE projects ADD COLUMN kanban_markdown_config TEXT DEFAULT NULL;
      CREATE TABLE IF NOT EXISTS markdown_kanban_card_state (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        card_id TEXT NOT NULL,
        current_session_id TEXT DEFAULT NULL REFERENCES sessions(id) ON DELETE SET NULL,
        worktree_id TEXT DEFAULT NULL REFERENCES worktrees(id) ON DELETE SET NULL,
        note TEXT DEFAULT NULL,
        attachments TEXT NOT NULL DEFAULT '[]',
        plan_ready INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        pending_launch_config TEXT DEFAULT NULL,
        last_seen_path TEXT DEFAULT NULL,
        orphaned_at TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, card_id)
      );
      CREATE INDEX IF NOT EXISTS idx_markdown_kanban_card_state_session
        ON markdown_kanban_card_state(current_session_id);
      CREATE INDEX IF NOT EXISTS idx_markdown_kanban_card_state_worktree
        ON markdown_kanban_card_state(worktree_id);
      CREATE INDEX IF NOT EXISTS idx_markdown_kanban_card_state_project_card
        ON markdown_kanban_card_state(project_id, card_id);
    `,
    down: `
      DROP INDEX IF EXISTS idx_markdown_kanban_card_state_project_card;
      DROP INDEX IF EXISTS idx_markdown_kanban_card_state_worktree;
      DROP INDEX IF EXISTS idx_markdown_kanban_card_state_session;
      DROP TABLE IF EXISTS markdown_kanban_card_state;
      -- SQLite cannot drop project columns safely; no-op for those columns.
    `
  },
  {
    version: 36,
    name: 'add_connection_history',
    up: `
      CREATE TABLE IF NOT EXISTS connection_history (
        id TEXT PRIMARY KEY,
        project_set_key TEXT NOT NULL UNIQUE,
        project_ids TEXT NOT NULL,
        last_used_at TEXT NOT NULL,
        use_count INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_connection_history_last_used
        ON connection_history(last_used_at DESC);
    `,
    down: `
      DROP INDEX IF EXISTS idx_connection_history_last_used;
      DROP TABLE IF EXISTS connection_history;
    `
  },
  {
    version: 37,
    name: 'add_connection_history_note',
    up: `-- NOTE: ALTER TABLE for connection_history.note is handled idempotently by
         -- ensureConnectionTables() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 38,
    name: 'add_ticket_auto_approve_plan',
    up: `-- NOTE: ALTER TABLE for kanban_tickets.auto_approve_plan and
         -- markdown_kanban_card_state.auto_approve_plan is handled idempotently by
         -- safeAddColumn() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 39,
    name: 'add_session_remote_launch',
    up: `-- NOTE: ALTER TABLE for sessions.remote_launch is handled idempotently by
         -- safeAddColumn() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 40,
    name: 'add_ticket_model_columns',
    up: `-- NOTE: ALTER TABLE for kanban_tickets.model_provider_id/model_id/model_variant/
         -- variant_group_id and the same four columns on markdown_kanban_card_state is
         -- handled idempotently by safeAddColumn() in database.ts to avoid
         -- "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 41,
    name: 'add_session_usage_state',
    up: `
      CREATE TABLE IF NOT EXISTS session_usage_state (
        hive_session_id TEXT PRIMARY KEY,
        state_json TEXT NOT NULL,
        last_reported_json TEXT DEFAULT NULL,
        updated_at TEXT NOT NULL
      );
    `,
    down: `DROP TABLE IF EXISTS session_usage_state;`
  },
  {
    version: 42,
    name: 'add_ticket_column_changed_at',
    up: `-- NOTE: ALTER TABLE for kanban_tickets.column_changed_at and
         -- markdown_kanban_card_state.column_changed_at / .last_known_column is
         -- handled idempotently by safeAddColumn() in database.ts to avoid
         -- "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 43,
    name: 'add_favorite_tickets',
    up: `
      CREATE TABLE IF NOT EXISTS favorite_tickets (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT,
        goal_mode INTEGER NOT NULL DEFAULT 0,
        goal_success_criteria TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
    down: `DROP TABLE IF EXISTS favorite_tickets;`
  },
  {
    version: 44,
    name: 'add_connection_projects',
    up: `-- NOTE: ALTER TABLE for projects.kind, projects.member_project_ids and
         -- connections.saved_project_id is handled idempotently by
         -- ensureConnectionTables() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 45,
    name: 'add_connection_base_instances',
    up: `-- NOTE: ALTER TABLE for connections.is_base (the base instance of a
         -- connection project, mirroring worktrees.is_default) is handled
         -- idempotently by ensureConnectionTables() in database.ts.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 46,
    name: 'add_ticket_unread',
    up: `-- NOTE: ALTER TABLE for kanban_tickets.unread and
         -- markdown_kanban_card_state.unread is handled idempotently by
         -- safeAddColumn() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 47,
    name: 'add_project_trust_check',
    up: `-- NOTE: ALTER TABLE for projects.trust_check_done is handled idempotently by
         -- safeAddColumn() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 48,
    name: 'add_voice_history',
    // Voice dictation history. CREATE TABLE IF NOT EXISTS, replayed by
    // ensureVoiceHistoryTable() in database.ts.
    up: VOICE_HISTORY_TABLES_SQL,
    down: VOICE_HISTORY_TABLES_DROP_SQL
  },
  {
    version: 49,
    name: 'add_session_native_id_indexes',
    // Lookups by the provider's own session id (getSessionByOpenCodeSessionId /
    // getSessionByClaudeSessionId) ran as full table scans; the usage sweep does
    // thousands of them per pass on the main thread.
    up: `
      CREATE INDEX IF NOT EXISTS idx_sessions_opencode_session_id
        ON sessions(opencode_session_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_claude_session_id
        ON sessions(claude_session_id);
    `,
    down: `
      DROP INDEX IF EXISTS idx_sessions_opencode_session_id;
      DROP INDEX IF EXISTS idx_sessions_claude_session_id;
    `
  },
  {
    version: 50,
    name: 'add_ticket_awaiting_completion',
    up: `-- NOTE: ALTER TABLE for kanban_tickets.awaiting_completion and
         -- markdown_kanban_card_state.awaiting_completion is handled idempotently
         -- by safeAddColumn() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 51,
    name: 'add_shell_commands',
    up: `-- NOTE: ALTER TABLE for projects.shell_commands and sessions.shell_command is
         -- handled idempotently by safeAddColumn() in database.ts to avoid
         -- "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 52,
    name: 'add_document_flow',
    // "Implement document" runs, their tickets and audit log, plus the final message each CLI
    // session reported. CREATE TABLE IF NOT EXISTS, replayed by ensureDocumentFlowTables() in
    // database.ts.
    up: DOCUMENT_FLOW_TABLES_SQL,
    down: DOCUMENT_FLOW_TABLES_DROP_SQL
  },
  {
    version: 53,
    name: 'add_document_run_ticket',
    up: `-- NOTE: ALTER TABLE for document_runs.ticket_id is handled idempotently by
         -- safeAddColumn() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 54,
    name: 'add_document_run_migration_session',
    up: `-- NOTE: ALTER TABLE for document_runs.migration_session_id,
         -- document_runs.migration_started_at and document_runs.migration_owner_pid is
         -- handled idempotently by safeAddColumn() in database.ts to avoid
         -- "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 55,
    name: 'add_document_run_item_verification',
    up: `-- NOTE: ALTER TABLE for document_run_items.verification_suggested,
         -- document_run_items.verification and document_run_items.verification_reason is
         -- handled idempotently by safeAddColumn() in database.ts to avoid
         -- "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 56,
    name: 'add_document_run_connection_project',
    // Document runs on connection projects: an integration instance (connection) with one
    // integration worktree per member, and per-item member worktrees.
    up: `-- NOTE: ALTER TABLE for document_runs.integration_connection_id,
         -- document_runs.integration_connection_path, document_runs.members,
         -- document_run_items.connection_id and document_run_items.members is handled
         -- idempotently by safeAddColumn() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 57,
    name: 'add_kanban_ticket_keys',
    // Jira-like ticket keys (TD-12): kanban_tickets.ticket_prefix / ticket_number /
    // parent_ticket_id, the ticket_counters sequence table and the one-time backfill of
    // existing rows. All of it lives in ensureTicketKeys() in database.ts (safeAddColumn,
    // CREATE IF NOT EXISTS, idempotent backfill) because it must also repair a database an
    // older build wrote to after this migration ran.
    up: `-- NOTE: handled idempotently by ensureTicketKeys() in database.ts.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 58,
    name: 'add_document_run_item_document_update',
    // The post-merge step that has a merged ticket's session update the run's source document.
    up: `-- NOTE: ALTER TABLE for document_run_items.document_update_status,
         -- document_run_items.document_update_detail, document_run_items.document_update_queued_at,
         -- document_run_items.document_update_attempts, document_run_items.document_update_hash,
         -- document_run_items.document_update_report and
         -- document_run_items.document_update_finished_at is handled idempotently by
         -- safeAddColumn() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 59,
    name: 'add_ticket_labels',
    // The saved ticket-label catalog. CREATE TABLE IF NOT EXISTS, replayed by
    // ensureTicketLabelTables() in database.ts. The per-ticket snapshot columns
    // kanban_tickets.labels and markdown_kanban_card_state.labels are handled idempotently by
    // safeAddColumn() in database.ts to avoid "duplicate column" errors.
    up: TICKET_LABELS_TABLES_SQL,
    down: TICKET_LABELS_TABLES_DROP_SQL
  },
  {
    version: 60,
    name: 'add_data_projects',
    // Data projects (database clients in the sidebar), their query history and saved queries.
    // CREATE TABLE IF NOT EXISTS, replayed by ensureDataProjectTables() in database.ts.
    up: DATA_PROJECT_TABLES_SQL,
    down: DATA_PROJECT_TABLES_DROP_SQL
  },
  {
    version: 61,
    name: 'add_document_run_source_kind',
    // Orchestrators made from board tickets: document_runs.source_kind ('document' | 'tickets').
    up: `-- NOTE: ALTER TABLE for document_runs.source_kind is handled idempotently by
         -- safeAddColumn() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 62,
    name: 'add_document_run_item_worktree_cleaned_at',
    // When a run cleaned a finished ticket's worktree of what git does not track (once).
    up: `-- NOTE: ALTER TABLE for document_run_items.worktree_cleaned_at is handled idempotently by
         -- safeAddColumn() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 63,
    name: 'add_document_run_item_worktree_clean_status',
    // `cleaning` while a finished ticket's worktree is being cleaned, for the ticket to say so.
    up: `-- NOTE: ALTER TABLE for document_run_items.worktree_clean_status is handled idempotently by
         -- safeAddColumn() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 64,
    name: 'add_saved_usage_account_org_uuid',
    // The organization a saved usage account's requests are billed to, as Anthropic names it in
    // the anthropic-organization-id response header. Null until it is learned.
    up: `-- NOTE: ALTER TABLE for saved_usage_accounts.org_uuid is handled idempotently by
         -- safeAddColumn() in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  },
  {
    version: 65,
    name: 'add_agent_session_status',
    up: AGENT_STATUS_TABLES_SQL,
    down: AGENT_STATUS_TABLES_DROP_SQL
  },
  {
    version: 66,
    name: 'add_notifications',
    up: NOTIFICATIONS_TABLES_SQL,
    down: NOTIFICATIONS_TABLES_DROP_SQL
  },
  {
    version: 67,
    name: 'add_automations',
    // automations.connection_id / automation_runs.connection_id (automations on a connection
    // project) are added idempotently by safeAddColumn() in database.ts.
    up: AUTOMATIONS_TABLES_SQL,
    down: AUTOMATIONS_TABLES_DROP_SQL
  },
  {
    version: 68,
    name: 'add_ticket_shortcut_tag',
    // The follow-up shortcut last sent to a ticket's session, as the card draws it (JSON, see
    // shared/lib/ticket-shortcut-tag.ts). NULL, which every row from before the column reads,
    // is a ticket no shortcut was sent to since its last prompt.
    up: `-- NOTE: ALTER TABLE for kanban_tickets.shortcut_tag and
         -- markdown_kanban_card_state.shortcut_tag is handled idempotently by safeAddColumn()
         -- in database.ts to avoid "duplicate column" errors.`,
    down: `-- SQLite cannot drop columns; this is a no-op for safety`
  }
]
