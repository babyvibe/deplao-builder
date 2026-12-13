/**
 * WhatsApp-only side tables. Conversations and messages live in the shared contacts / messages tables (channel 'whatsapp');
 * these keep what has no shared column:
 *  - wa_lid_map: LID <-> phone of a person (spec 3.3), also the account's own LID;
 *  - wa_people: names / about / picture of people that need not be a conversation (group senders, mentions);
 *  - wa_groups: group / community / newsletter details (parent, announce, size, role...);
 *  - wa_poll_votes: the latest vote of each voter, aggregated into the poll attachment.
 */
import type { WaDb } from './waIngestDeps';

const ready = new Set<string>();

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS wa_lid_map (
    owner_zalo_id TEXT NOT NULL,
    lid TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    is_self INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner_zalo_id, lid)
  );
  CREATE INDEX IF NOT EXISTS idx_wa_lid_map_phone ON wa_lid_map(owner_zalo_id, phone);
  CREATE TABLE IF NOT EXISTS wa_people (
    owner_zalo_id TEXT NOT NULL,
    person_id TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    push_name TEXT NOT NULL DEFAULT '',
    full_name TEXT NOT NULL DEFAULT '',
    first_name TEXT NOT NULL DEFAULT '',
    business_name TEXT NOT NULL DEFAULT '',
    about TEXT NOT NULL DEFAULT '',
    picture_id TEXT NOT NULL DEFAULT '',
    avatar TEXT NOT NULL DEFAULT '',
    is_business INTEGER NOT NULL DEFAULT 0,
    blocked INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner_zalo_id, person_id)
  );
  CREATE TABLE IF NOT EXISTS wa_groups (
    owner_zalo_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'group',
    parent_id TEXT NOT NULL DEFAULT '',
    is_default_sub INTEGER NOT NULL DEFAULT 0,
    announce INTEGER NOT NULL DEFAULT 0,
    locked INTEGER NOT NULL DEFAULT 0,
    join_approval INTEGER NOT NULL DEFAULT 0,
    member_add_mode TEXT NOT NULL DEFAULT '',
    addressing_mode TEXT NOT NULL DEFAULT '',
    ephemeral_sec INTEGER NOT NULL DEFAULT 0,
    size INTEGER NOT NULL DEFAULT 0,
    topic TEXT NOT NULL DEFAULT '',
    owner_id TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL DEFAULT 0,
    left_at INTEGER DEFAULT NULL,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner_zalo_id, group_id)
  );
  CREATE TABLE IF NOT EXISTS wa_poll_votes (
    owner_zalo_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    msg_id TEXT NOT NULL,
    voter_id TEXT NOT NULL,
    options TEXT NOT NULL DEFAULT '[]',
    voted_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner_zalo_id, thread_id, msg_id, voter_id)
  );
`;

/** Creates the side tables once per database file. */
export function ensureWaTables(db: WaDb): void {
  const key = String((db as any).getDbPath?.() ?? 'default');
  if (ready.has(key)) return;
  for (const stmt of SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) db.run(stmt);
  ready.add(key);
}

/** Tests: forget which databases already have the tables. */
export function resetWaSchemaCacheForTests(): void {
  ready.clear();
}
