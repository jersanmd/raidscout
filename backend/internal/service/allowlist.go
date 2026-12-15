package service

// Разрешённые к вызову извне SQL-функции — срез, который реально дёргает фронт
// (снимок 2026-12-12: 138 имён из frontend/src через .rpc()).
// Без списка любой ходивший с токеном анонима мог бы вызвать любую функцию схемы,
// включая те, что PostgREST прячет только RLS-политиками.
var allowedRPC = map[string]bool{
	"add_member_to_party": true, "adjust_boss_rotation": true, "adjust_member_dkp": true,
	"adjust_member_points": true, "admin_forcespawn_all": true, "advance_boss_rotation": true,
	"approve_item": true, "assign_party_to_activity": true, "assign_party_to_boss": true,
	"auto_resolve_auction": true, "award_dkp_on_kill": true, "bulk_mark_bosses_alive": true,
	"can_create_server": true, "cancel_bid": true, "checkin_with_code": true,
	"close_activity_checkin": true, "close_checkin": true,
	"create_custom_activity": true, "create_custom_boss": true, "create_server_with_bosses": true,
	"create_static_party": true, "delete_auction": true, "delete_leaderboard_snapshot": true,
	"delete_static_party": true, "edit_death_record_time": true, "extend_server_subscription": true,
	"fetch_activity_attendance": true, "fetch_moderator_permissions": true, "fetch_pending_items": true,
	"fetch_point_adjustments": true,
	"fetch_static_parties":    true, "get_active_bids": true, "get_activity_checkin_status": true,
	"get_admin_user_ids": true, "get_all_admin_roles": true, "get_all_servers_with_counts": true,
	"get_all_users": true, "get_auction_bids": true, "get_audit_log": true, "get_boss_owner_guild": true,
	"get_checkin_status": true, "get_cron_test_status": true, "get_database_stats": true,
	"get_deaths_in_window": true, "get_gear_summary": true, "get_guild_weekly_totals": true,
	"get_infra_metrics": true, "get_item_bids": true, "get_item_distribution_stats": true,
	"get_latest_deaths": true, "get_leaderboard": true, "get_member_activity_attendance": true,
	"get_member_attendance_history": true, "get_member_dkp": true, "get_member_dkp_history": true,
	"get_member_growth": true, "get_member_loot_history": true, "get_member_scores": true,
	"get_member_verification": true, "get_my_claims": true, "get_open_checkins": true,
	"get_pending_claims": true, "get_plan_usage": true, "get_point_multiplier": true,
	"get_resolved_bids": true, "get_server_by_viewer_key": true, "get_server_dkp_rankings": true,
	"get_server_invite_code": true, "get_server_members": true, "get_server_stats": true,
	"get_server_time": true, "get_server_viewer_key": true, "get_top_cp_growth": true,
	"get_top_recipients": true, "get_user_id_by_email": true, "get_user_servers": true,
	"get_weekly_attendance": true, "join_server_by_invite": true, "mark_activity_attendance": true,
	"mark_item_for_bid": true, "open_activity_checkin": true, "open_checkin": true,
	"place_bid": true, "regenerate_invite_code": true, "regenerate_viewer_key": true,
	"reject_item": true, "remove_member_from_party": true, "rename_static_party": true,
	"reset_all_dkp": true, "reset_member_password": true, "resolve_auction": true,
	"restore_server": true, "review_claim_request": true, "search_items_by_game": true,
	"seed_from_game": true, "set_activity_parties": true, "set_activity_party_leaders": true,
	"set_activity_rally_images": true, "set_boss_points": true, "set_boss_rotation": true,
	"set_boss_salary": true, "set_death_owner_guild": true, "set_member_avatar": true,
	"set_member_character": true, "set_member_contact": true, "set_member_multiplier": true,
	"set_notification_prefix": true, "set_party_leader": true, "set_server_webhook": true,
	"soft_delete_boss": true, "submit_claim_request": true, "toggle_activity_enabled": true,
	"toggle_boss_enabled": true, "toggle_item_distributed": true, "toggle_viewer_can_edit": true,
	"toggle_viewer_can_mark_died": true, "transfer_dkp": true, "transfer_server_ownership": true, "unlink_member": true,
	"unlink_party": true, "unmark_item_from_bid": true, "update_custom_activity": true,
	"update_custom_boss": true, "upsert_boss_guild_points": true, "upsert_moderator_permissions": true,
	"viewer_add_attendance": true, "viewer_delete_death_record": true, "viewer_insert_death_record": true,
	"viewer_remove_attendance": true, "viewer_upsert_member": true, "write_audit_entry": true,
	"cancel_dkp_transfer": true, "add_catalog_item_to_server": true, "search_game_catalog": true,
	"get_item_stats": true, "add_to_waitlist": true, "close_waitlist": true,
	"distribute_item": true, "undistribute_item": true, "kill_screenshots": true,
}

func Allowed(fn string) bool { return allowedRPC[fn] }

func AllowedCount() int { return len(allowedRPC) }
