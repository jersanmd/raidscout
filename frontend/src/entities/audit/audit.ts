import { supabase } from "@/shared/api/client";

import { tr } from "@/shared/i18n";
/**
 * server_id for actions that aren't scoped to any one server — game catalog,
 * templates, maintenance mode. The audit log requires a server_id, so these
 * park on the nil UUID and surface only in the super-admin global log, never
 * in a server owner's Activity Log.
 */
export const GLOBAL_AUDIT_SERVER_ID = "00000000-0000-0000-0000-000000000000";

// ── Audit Action Constants ──────────────────────────────────

export const AuditAction = {
  // Server lifecycle
  SERVER_CREATE: "server_create",
  SERVER_DELETE: "server_delete",
  SERVER_RESTORE: "server_restore",

  // Roles & ownership
  OWNERSHIP_TRANSFER: "ownership_transfer",
  MODERATOR_ADD: "moderator_add",
  MODERATOR_REMOVE: "moderator_remove",
  MOD_PERMS_UPDATE: "mod_perms_update",

  // Bosses
  BOSS_KILL: "boss_kill",
  BOSS_CREATE: "boss_create",
  BOSS_UPDATE: "boss_update",
  BOSS_DELETE: "boss_delete",
  BOSS_TOGGLE: "boss_toggle",
  BOSS_TIME_EDIT: "boss_time_edit",
  BOSS_ROTATION_ADVANCE: "boss_rotation_advance",
  BOSS_GUILDS_SET: "boss_guilds_set",
  BOSS_SPAWN_SET: "boss_spawn_set",
  ATTENDANCE_COPY: "attendance_copy",
  ATTENDANCE_ADD: "attendance_add",
  ATTENDANCE_REMOVE: "attendance_remove",
  ATTENDANCE_CHECKIN: "attendance_checkin", // written by the checkin_with_code RPC
  MEMBER_MULTIPLIER_CHANGE: "member_multiplier_change", // written by the set_member_multiplier RPC

  // Activities
  ACTIVITY_CREATE: "activity_create",
  ACTIVITY_UPDATE: "activity_update",
  ACTIVITY_DELETE: "activity_delete",
  ACTIVITY_TOGGLE: "activity_toggle",
  ACTIVITY_TIME_EDIT: "activity_time_edit",
  ACTIVITY_FINALIZE: "activity_finalize",
  ACTIVITY_END_RECORD: "activity_end_record",
  ACTIVITY_GUILDS_SET: "activity_guilds_set",
  ACTIVITY_ROTATION: "activity_rotation_advance",

  // Members
  MEMBER_ADD: "member_add",
  MEMBER_REMOVE: "member_remove",
  MEMBER_CLAIM_ACCEPT: "member_claim_accept",
  MEMBER_UNLINK: "member_unlink",
  MEMBER_PASSWORD_RESET: "member_password_reset",
  MEMBER_CLAIM_DECLINE: "member_claim_decline",
  MEMBER_CLASS_SET: "member_class_set",
  MEMBER_ACTIVE_TOGGLE: "member_active_toggle",
  MEMBER_CP_ADD: "member_cp_add",
  MEMBER_CP_UPDATE: "member_cp_update",
  MEMBER_CP_DELETE: "member_cp_delete",
  MEMBER_CP_REMINDER: "member_cp_reminder",
  MEMBER_NOTE_ADD: "member_note_add",
  MEMBER_NOTE_DELETE: "member_note_delete",
  MEMBER_GUILD_CHANGE: "member_guild_change",
  MEMBER_NAME_EDIT: "member_name_edit",
  MEMBER_BULK_ADD: "member_bulk_add",

  // Gear
  GEAR_EQUIP: "gear_equip",

  // Parties & Classes
  PARTY_CREATE: "party_create",
  PARTY_DELETE: "party_delete",
  PARTY_ASSIGN: "party_assign",
  PARTY_UNLINK: "party_unlink",
  PARTY_MEMBER_ADD: "party_member_add",
  PARTY_MEMBER_REMOVE: "party_member_remove",
  PARTY_LEADERS_SET: "party_leaders_set",
  LOOTED_BY_SET: "looted_by_set",
  CLASS_CREATE: "class_create",
  CLASS_DELETE: "class_delete",

  // Inventory & Catalog
  ITEM_CREATE: "item_create",
  ITEM_UPDATE: "item_update",
  ITEM_DELETE: "item_delete",
  ITEM_DISTRIBUTE: "item_distribute",
  ITEM_DISTRIBUTE_DELETE: "item_distribute_delete",
  ITEM_APPROVE: "item_approve",
  ITEM_REJECT: "item_reject",
  COLLECTION_CREATE: "collection_create",
  COLLECTION_DELETE: "collection_delete",
  COLLECTION_ITEM_ADD: "collection_item_add",
  COLLECTION_ITEM_REMOVE: "collection_item_remove",
  COLLECTION_OWNERSHIP_SET: "collection_ownership_set",
  COLLECTION_OWNERSHIP_REMOVE: "collection_ownership_remove",

  // Rally / Screenshots
  RALLY_IMAGE_DELETE: "rally_image_delete",
  RALLY_IMAGE_ADD: "rally_image_add",
  RALLY_SCAN_SAVE: "rally_scan_save",

  // Leaderboard
  LEADERBOARD_FINALIZE: "leaderboard_finalize",
  LEADERBOARD_RESET: "leaderboard_reset",
  LEADERBOARD_ADJUST_POINTS: "leaderboard_adjust_points",
  LEADERBOARD_RESET_GUILD: "leaderboard_reset_guild",

  // Settings
  SETTINGS_UPDATE: "settings_update",
  INVITE_REGENERATE: "invite_regenerate",
  VIEWER_KEY_REGENERATE: "viewer_key_regenerate",
  VIEWER_EDIT_TOGGLE: "viewer_edit_toggle",
  VIEWER_MARK_DIED_TOGGLE: "viewer_mark_died_toggle",
  SEED_FROM_GAME: "seed_from_game",
  POINT_RULE_CREATE: "point_rule_create",
  POINT_RULE_UPDATE: "point_rule_update",
  POINT_RULE_DELETE: "point_rule_delete",

  // Guilds
  GUILD_CREATE: "guild_create",
  GUILD_UPDATE: "guild_update",
  GUILD_DELETE: "guild_delete",

  // Boss & Activity Points / Salary / Assists
  BOSS_GUILD_POINTS_EDIT: "boss_guild_points_edit",
  BOSS_GUILD_SALARY_EDIT: "boss_guild_salary_edit",
  BOSS_GUILD_SALARY_BATCH: "boss_guild_salary_batch",
  BOSS_ASSIST_TOGGLE: "boss_assist_toggle",
  ACTIVITY_GUILD_POINTS_EDIT: "activity_guild_points_edit",
  ACTIVITY_GUILD_SALARY_EDIT: "activity_guild_salary_edit",
  ACTIVITY_ASSIST_TOGGLE: "activity_assist_toggle",

  // Death Records
  DEATH_GUILD_SET: "death_guild_set",
  DEATH_GUILD_CLEAR: "death_guild_clear",
  DEATH_TIME_EDIT: "death_time_edit",

  // Subscription
  SUBSCRIPTION_EXTEND: "subscription_extend",

  // Admin-only
  FORCE_SPAWN: "force_spawn",
  MAINTENANCE_ON: "maintenance_on",
  MAINTENANCE_OFF: "maintenance_off",
  GAME_CREATE: "game_create",
  GAME_UPDATE: "game_update",
  GAME_DELETE: "game_delete",
  // Game-wide structure edited only from the Admin Panel. One action per verb
  // rather than per entity — details.kind carries "category" / "rarity" /
  // "gear slot" / "gear slot category", and "boss" / "activity" for templates.
  // Splitting them per entity would have added 17 near-identical filter rows.
  GAME_TAXONOMY_CREATE: "game_taxonomy_create",
  GAME_TAXONOMY_UPDATE: "game_taxonomy_update",
  GAME_TAXONOMY_DELETE: "game_taxonomy_delete",
  GAME_TEMPLATE_CREATE: "game_template_create",
  GAME_TEMPLATE_UPDATE: "game_template_update",
  GAME_TEMPLATE_DELETE: "game_template_delete",

  // Discord Integrations
  DISCORD_LINK_ADD: "discord_link_add",
  DISCORD_LINK_REMOVE: "discord_link_remove",
  DISCORD_CHANNELS_SET: "discord_channels_set",
  DISCORD_CHANNEL_CLEAR: "discord_channel_clear",
  DISCORD_THREADS_SET: "discord_threads_set",
  DISCORD_ALIASES_SET: "discord_aliases_set",
  DISCORD_PING_SET: "discord_ping_set",

  // DKP
  DKP_CONFIG_UPDATE: "dkp_config_update",
  DKP_ADJUST: "dkp_adjust",
  DKP_BID_PLACED: "dkp_bid_placed",
  DKP_BID_CANCELLED: "dkp_bid_cancelled",
  DKP_BID_WON: "dkp_bid_won",
  DKP_ITEM_MARKED: "dkp_item_marked",
  DKP_ITEM_DISTRIBUTED: "dkp_item_distributed",
  DKP_AUCTION_DELETED: "dkp_auction_deleted",
} as const;

export type AuditActionType = (typeof AuditAction)[keyof typeof AuditAction];

// ── Audit Action Groups (for filter UI) ─────────────────────

export const AUDIT_ACTION_GROUPS: { label: string; actions: AuditActionType[] }[] = [
  {
    label: tr("Server"),
    actions: [AuditAction.SERVER_CREATE, AuditAction.SERVER_DELETE, AuditAction.SERVER_RESTORE],
  },
  {
    label: tr("Roles"),
    actions: [
      AuditAction.OWNERSHIP_TRANSFER,
      AuditAction.MODERATOR_ADD,
      AuditAction.MODERATOR_REMOVE,
      AuditAction.MOD_PERMS_UPDATE,
      AuditAction.VIEWER_EDIT_TOGGLE,
      AuditAction.VIEWER_MARK_DIED_TOGGLE,
    ],
  },
  {
    label: tr("Bosses"),
    actions: [
      AuditAction.BOSS_KILL,
      AuditAction.BOSS_CREATE,
      AuditAction.BOSS_UPDATE,
      AuditAction.BOSS_DELETE,
      AuditAction.BOSS_TOGGLE,
      AuditAction.BOSS_TIME_EDIT,
      AuditAction.BOSS_ROTATION_ADVANCE,
      AuditAction.BOSS_GUILDS_SET,
      AuditAction.BOSS_SPAWN_SET,
      AuditAction.ATTENDANCE_COPY,
      AuditAction.ATTENDANCE_ADD,
      AuditAction.ATTENDANCE_REMOVE,
    ],
  },
  {
    label: tr("Activities"),
    actions: [
      AuditAction.ACTIVITY_CREATE,
      AuditAction.ACTIVITY_UPDATE,
      AuditAction.ACTIVITY_DELETE,
      AuditAction.ACTIVITY_TOGGLE,
      AuditAction.ACTIVITY_TIME_EDIT,
      AuditAction.ACTIVITY_FINALIZE,
      AuditAction.ACTIVITY_END_RECORD,
      AuditAction.ACTIVITY_GUILDS_SET,
      AuditAction.ACTIVITY_ROTATION,
    ],
  },
  {
    label: tr("Death Records"),
    actions: [
      AuditAction.DEATH_GUILD_SET,
      AuditAction.DEATH_GUILD_CLEAR,
      AuditAction.DEATH_TIME_EDIT,
    ],
  },
  {
    label: tr("Members"),
    actions: [
      AuditAction.MEMBER_ADD,
      AuditAction.MEMBER_BULK_ADD,
      AuditAction.MEMBER_REMOVE,
      AuditAction.MEMBER_CLAIM_ACCEPT,
      AuditAction.MEMBER_CLAIM_DECLINE,
      AuditAction.MEMBER_UNLINK,
      AuditAction.MEMBER_PASSWORD_RESET,
      AuditAction.MEMBER_NAME_EDIT,
      AuditAction.MEMBER_GUILD_CHANGE,
      AuditAction.MEMBER_CLASS_SET,
      AuditAction.MEMBER_ACTIVE_TOGGLE,
      AuditAction.MEMBER_CP_ADD,
      AuditAction.MEMBER_CP_UPDATE,
      AuditAction.MEMBER_CP_DELETE,
      AuditAction.MEMBER_CP_REMINDER,
      AuditAction.MEMBER_NOTE_ADD,
      AuditAction.MEMBER_NOTE_DELETE,
    ],
  },
  {
    label: tr("Gear"),
    actions: [AuditAction.GEAR_EQUIP],
  },
  {
    label: tr("Parties & Classes"),
    actions: [
      AuditAction.PARTY_CREATE,
      AuditAction.PARTY_DELETE,
      AuditAction.PARTY_ASSIGN,
      AuditAction.PARTY_UNLINK,
      AuditAction.PARTY_MEMBER_ADD,
      AuditAction.PARTY_MEMBER_REMOVE,
      AuditAction.PARTY_LEADERS_SET,
      AuditAction.LOOTED_BY_SET,
      AuditAction.CLASS_CREATE,
      AuditAction.CLASS_DELETE,
    ],
  },
  {
    label: tr("Inventory"),
    actions: [
      AuditAction.ITEM_CREATE,
      AuditAction.ITEM_UPDATE,
      AuditAction.ITEM_DELETE,
      AuditAction.ITEM_DISTRIBUTE,
      AuditAction.ITEM_DISTRIBUTE_DELETE,
      AuditAction.ITEM_APPROVE,
      AuditAction.ITEM_REJECT,
      AuditAction.COLLECTION_CREATE,
      AuditAction.COLLECTION_DELETE,
      AuditAction.COLLECTION_ITEM_ADD,
      AuditAction.COLLECTION_ITEM_REMOVE,
      AuditAction.COLLECTION_OWNERSHIP_SET,
      AuditAction.COLLECTION_OWNERSHIP_REMOVE,
    ],
  },
  {
    label: tr("Leaderboard"),
    actions: [
      AuditAction.LEADERBOARD_FINALIZE,
      AuditAction.LEADERBOARD_RESET,
      AuditAction.LEADERBOARD_ADJUST_POINTS,
      AuditAction.LEADERBOARD_RESET_GUILD,
    ],
  },
  {
    label: tr("Guilds"),
    actions: [
      AuditAction.GUILD_CREATE,
      AuditAction.GUILD_UPDATE,
      AuditAction.GUILD_DELETE,
    ],
  },
  {
    label: tr("Discord Integrations"),
    actions: [
      AuditAction.DISCORD_LINK_ADD,
      AuditAction.DISCORD_LINK_REMOVE,
      AuditAction.DISCORD_CHANNELS_SET,
      AuditAction.DISCORD_CHANNEL_CLEAR,
      AuditAction.DISCORD_THREADS_SET,
      AuditAction.DISCORD_ALIASES_SET,
      AuditAction.DISCORD_PING_SET,
    ],
  },
  {
    label: tr("Points & Salary"),
    actions: [
      AuditAction.BOSS_GUILD_POINTS_EDIT,
      AuditAction.BOSS_GUILD_SALARY_EDIT,
      AuditAction.BOSS_GUILD_SALARY_BATCH,
      AuditAction.BOSS_ASSIST_TOGGLE,
      AuditAction.ACTIVITY_GUILD_POINTS_EDIT,
      AuditAction.ACTIVITY_GUILD_SALARY_EDIT,
      AuditAction.ACTIVITY_ASSIST_TOGGLE,
    ],
  },
  {
    label: tr("Settings"),
    actions: [
      AuditAction.SETTINGS_UPDATE,
      AuditAction.INVITE_REGENERATE,
      AuditAction.VIEWER_KEY_REGENERATE,
      AuditAction.SEED_FROM_GAME,
      AuditAction.RALLY_IMAGE_DELETE,
      AuditAction.RALLY_IMAGE_ADD,
      AuditAction.RALLY_SCAN_SAVE,
      AuditAction.POINT_RULE_CREATE,
      AuditAction.POINT_RULE_UPDATE,
      AuditAction.POINT_RULE_DELETE,
    ],
  },
  {
    label: tr("Subscription"),
    actions: [AuditAction.SUBSCRIPTION_EXTEND],
  },
  {
    label: tr("Admin"),
    actions: [
      AuditAction.FORCE_SPAWN,
      AuditAction.MAINTENANCE_ON,
      AuditAction.MAINTENANCE_OFF,
      AuditAction.GAME_CREATE,
      AuditAction.GAME_UPDATE,
      AuditAction.GAME_DELETE,
      AuditAction.GAME_TAXONOMY_CREATE,
      AuditAction.GAME_TAXONOMY_UPDATE,
      AuditAction.GAME_TAXONOMY_DELETE,
      AuditAction.GAME_TEMPLATE_CREATE,
      AuditAction.GAME_TEMPLATE_UPDATE,
      AuditAction.GAME_TEMPLATE_DELETE,
    ],
  },
  {
    label: tr("DKP"),
    actions: [
      AuditAction.DKP_CONFIG_UPDATE,
      AuditAction.DKP_ADJUST,
      AuditAction.DKP_BID_PLACED,
      AuditAction.DKP_BID_CANCELLED,
      AuditAction.DKP_BID_WON,
      AuditAction.DKP_ITEM_MARKED,
      AuditAction.DKP_ITEM_DISTRIBUTED,
      AuditAction.DKP_AUCTION_DELETED,
    ],
  },
];

// ── Audit API ───────────────────────────────────────────────

export interface AuditEntry {
  id: number;
  actor_id: string | null;
  actor_email: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  details: Record<string, any>;
  server_id: string | null;
  viewer_key: string | null;
  created_at: string;
}

/** Write an audit entry. Uses the SECURITY DEFINER RPC so owners & moderators can write. */
export async function writeAuditEntry(entry: {
  action: string;
  server_id: string;
  target_type?: string;
  target_id?: string;
  details?: Record<string, any>;
  viewer_key?: string;
  discord_actor?: string;
}): Promise<void> {
  const { error } = await supabase
    .rpc("write_audit_entry", {
      p_action: entry.action,
      p_server_id: entry.server_id,
      p_target_type: entry.target_type || null,
      p_target_id: entry.target_id || null,
      p_details: entry.details || {},
      p_viewer_key: entry.viewer_key || null,
      p_discord_actor: entry.discord_actor || null,
    });
  if (error) {
    console.warn("[audit] write failed:", error.message, error.code);
    throw error;
  }
}

/** Fetch audit log entries with cursor pagination (by id) and optional action filter. */
export async function fetchAuditLog(
  limit = 200,
  serverId?: string | null,
  cursor?: number | null,
  actionFilter?: string | null,
  since?: string | null,
  until?: string | null
): Promise<AuditEntry[]> {
  const { data, error } = await supabase.rpc("get_audit_log", {
    p_server_id: serverId || null,
    p_limit: limit,
    p_cursor: cursor || null,
    p_action_filter: actionFilter || null,
    p_since: since || null,
    p_until: until || null,
  });
  if (error) throw error;
  return (data as AuditEntry[]) ?? [];
}
