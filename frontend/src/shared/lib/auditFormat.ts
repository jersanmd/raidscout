import { tr, LOCALE } from "@/shared/i18n";
// ── Shared Activity Log detail formatter ────────────────────
//
// Both audit views used to carry their own copy of this switch. AdminPanelView's
// was a fork that stopped being maintained: it labelled 86 actions to
// ServerSettingsView's 119, so ~35 actions rendered as raw key-value dumps for
// super-admins while reading correctly for server owners. This is the complete
// version, imported by both, so a new action can never be labelled in one view
// and not the other.
//
// timeZone is the only thing the two views differ on: server settings renders in
// the server's timezone, the super-admin panel in UTC.

export function formatAuditDetails(entry: any, timeZone: string = "UTC"): string {
  const d = entry.details || {};
  // Game taxonomy/template entries carry their entity in details.kind ("rarity",
  // "gear slot", "boss"…), which reads better sentence-initial.
  const cap = (s?: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "Item");
  const fmtTime = (iso: string) => {
    try { return new Date(iso).toLocaleString(LOCALE, { timeZone, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); }
    catch { return iso; }
  };
  switch (entry.action) {
    case "boss_kill": return tr("{boss_name} — {attendees} attendees{v1}", { boss_name: d.boss_name || "?", attendees: d.attendees ?? 0, v1: d.guild ? ` (${d.guild})` : "" });
    case "attendance_copy": return tr("Copied {copied} attendees from {from_boss}{v1} → {to_boss}{v2}{v3}", { copied: d.copied ?? 0, from_boss: d.from_boss || "?", v1: d.from_time ? ` (${d.from_time})` : "", to_boss: d.to_boss || "?", v2: d.to_time ? ` (${d.to_time})` : "", v3: d.skipped ? tr(" ({skipped} skipped)", { skipped: d.skipped }) : "" });
    case "attendance_add": return tr("{member_name} attended {boss_name}{v1}", { member_name: d.member_name || "?", boss_name: d.boss_name || "?", v1: d.death_time ? ` (${fmtTime(d.death_time)})` : "" });
    case "attendance_remove": return tr("{member_name} removed from {boss_name}{v1}", { member_name: d.member_name || "?", boss_name: d.boss_name || "?", v1: d.death_time ? ` (${fmtTime(d.death_time)})` : "" });
    case "member_multiplier_change": {
      const text = tr("{member_name}: points multiplier ×{old} → ×{new}", { member_name: d.member_name || "?", old: d.old != null ? Number(d.old) : "?", new: d.new != null ? Number(d.new) : "?" });
      // set by the constant party (sync_party_multiplier), not by hand
      if (d.reason === "party_join") return `${text} · ${tr("joined {party}", { party: d.party_name || "?" })}`;
      if (d.reason === "party_leave") return `${text} · ${tr("left the constant party")}`;
      return text;
    }
    case "attendance_checkin": return tr("{member_name} checked in to {boss_name} by code{v1}", { member_name: d.member_name || "?", boss_name: d.boss_name || d.activity_name || "?", v1: d.death_time ? ` (${fmtTime(d.death_time)})` : "" });
    case "member_cp_add": case "member_cp_update": return `${d.player_name || "?"}: ${d.old_cp != null ? Number(d.old_cp).toLocaleString() : "—"} → ${d.new_cp != null ? Number(d.new_cp).toLocaleString() : "?"}${d.discord_username ? ` · Discord: ${d.discord_username}` : ""}${d.date ? ` · ${new Date(d.date).toLocaleDateString(LOCALE, { month: "short", day: "numeric" })}` : ""}`;
    case "member_cp_delete": return tr("Deleted CP update for {player_name}", { player_name: d.player_name || "?" });
    case "member_cp_reminder": return tr("CP update reminder sent to Discord");
    case "member_add": return `${d.member_name || "—"}${d.class ? ` · ${d.class}` : ""}${d.cp ? ` · ${d.cp} CP` : ""}${d.guild_name ? ` · ${d.guild_name}` : ""}`;
    case "member_remove": return d.member_name || tr("Member removed");
    case "member_claim_accept": return tr("Claim accepted: {requested_name}{v1}", { requested_name: d.requested_name || "?", v1: d.user_email ? ` (${d.user_email})` : "" });
    case "member_unlink": return tr("Unlinked from user: {member_name}", { member_name: d.member_name || "?" });
    case "member_password_reset": return tr("Temporary password issued for {email}", { email: d.email || "?" });
    case "member_claim_decline": return tr("Claim declined: {requested_name}{v1}{v2}", { requested_name: d.requested_name || "?", v1: d.user_email ? ` (${d.user_email})` : "", v2: d.reason ? ` — ${d.reason}` : "" });
    case "member_class_set": return tr("{member_name}: class set to {class}", { member_name: d.member_name || "?", class: d.class || tr("none") });
    case "member_active_toggle": return tr("{member_name} marked {v1}", { member_name: d.member_name || "?", v1: d.is_active ? tr("active") : tr("inactive") });
    case "member_guild_change": return tr("{member_name}: guild changed from {old_guild} to {new_guild}", { member_name: d.member_name || "?", old_guild: d.old_guild || "?", new_guild: d.new_guild || "?" });
    case "member_name_edit": return tr("\"{old_name}\" renamed to \"{new_name}\"", { old_name: d.old_name || "?", new_name: d.new_name || "?" });
    case "member_bulk_add": return tr("{count} members added{v1}{v2}", { count: d.count ?? 0, v1: d.guild_name ? tr(" to {guild_name}", { guild_name: d.guild_name }) : "", v2: d.names ? `: ${(d.names as string[]).slice(0, 5).join(", ")}${(d.names as string[]).length > 5 ? ` +${(d.names as string[]).length - 5} more` : ""}` : "" });
    case "member_note_add": return d.note_preview || "—";
    case "member_note_delete": return tr("Deleted note");
    case "moderator_add": return d.target_email || tr("Moderator added");
    case "moderator_remove": return d.target_email || tr("Moderator removed");
    case "mod_perms_update": return d.target_email || d.target_user_id?.substring(0,8) + "…" || "—";
    case "ownership_transfer": return tr("Owner changed");
    case "boss_create": case "boss_update": return `${d.boss_name || d.name || "—"}${d.spawn_type ? ` · ${d.spawn_type}` : ""}${d.respawn_hours ? ` · ${d.respawn_hours}h` : ""}${d.points != null ? ` · ${d.points}pts` : ""}${d.changes ? ` · ${d.changes}` : ""}`;
    case "boss_delete": return d.boss_name || d.name || "—";
    case "boss_toggle": return `${d.boss_name || "?"} ${d.enabled ? "enabled" : "disabled"}`;
    case "boss_time_edit": return `${d.boss_name || d.activity_name || "?"}: ${d.old_time && d.new_time ? `${d.old_time} → ${d.new_time}` : d.new_time ? `changed to ${d.new_time}` : "time changed"}${d.direction ? ` (${d.direction > 0 ? "+" : ""}${d.direction})` : ""}`;
    case "boss_rotation_advance": return tr("{boss_name}: rotation advanced{v1}{v2}", { boss_name: d.boss_name || "?", v1: d.target_guild ? tr(" to {target_guild}", { target_guild: d.target_guild }) : "", v2: d.mode ? ` (${d.mode})` : "" });
    case "boss_guilds_set": return tr("Boss guilds updated{v1}{v2}", { v1: d.boss_name ? tr(" for \"{boss_name}\"", { boss_name: d.boss_name }) : "", v2: d.guild_count ? tr(" ({guild_count} guilds, {mode})", { guild_count: d.guild_count, mode: d.mode }) : "" });
    case "boss_spawn_set": return tr("{boss_name}: spawn set to {spawn_date}", { boss_name: d.boss_name || "?", spawn_date: d.spawn_date || "?" });
    case "activity_create": case "activity_update": return `${d.activity_name || d.name || "—"}${d.schedule_type ? ` · ${d.schedule_type}` : ""}${d.points != null ? ` · ${d.points}pts` : ""}${d.party_size ? ` · ${d.party_size}p` : ""}${d.changes ? ` · ${d.changes}` : ""}`;
    case "activity_delete": return d.activity_name || d.name || "—";
    case "activity_toggle": return `${d.activity_name || "?"} ${d.enabled ? "enabled" : "disabled"}${d.reason ? ` (${d.reason})` : ""}`;
    case "activity_time_edit": return tr("Activity time edited{v1}", { v1: d.activity_name ? tr(" for \"{activity_name}\"", { activity_name: d.activity_name }) : "" });
    case "activity_finalize": case "activity_end_record": return tr("{activity_name} completed{v1}{v2}{v3}", { activity_name: d.activity_name || "?", v1: d.attendees ? tr(" ({attendees} attendees)", { attendees: d.attendees }) : "", v2: d.attendee_names ? `: ${d.attendee_names}` : "", v3: d.end_time ? tr(" at {end_time}", { end_time: d.end_time }) : "" });
    case "activity_guilds_set": return tr("Activity guilds updated{v1}{v2}", { v1: d.activity_name ? tr(" for \"{activity_name}\"", { activity_name: d.activity_name }) : "", v2: d.guild_count ? tr(" ({guild_count} guilds, {mode})", { guild_count: d.guild_count, mode: d.mode }) : "" });
    case "activity_rotation_advance": return tr("Activity rotation advanced{v1}{v2}", { v1: d.activity_name ? tr(" for \"{activity_name}\"", { activity_name: d.activity_name }) : "", v2: d.rotated_to ? ` → ${d.rotated_to}` : "" });
    case "boss_guild_points_edit": return tr("{boss_name} · {guild_name}: points → {points}", { boss_name: d.boss_name || "?", guild_name: d.guild_name || "?", points: d.points ?? "—" });
    case "boss_guild_salary_edit": return tr("{boss_name} · {guild_name}: salary {v1}", { boss_name: d.boss_name || "?", guild_name: d.guild_name || "?", v1: d.has_salary ? tr("ON") : tr("OFF") });
    case "boss_guild_salary_batch": return tr("{guild_name}: salary {v1} for {boss_count} bosses", { guild_name: d.guild_name || "?", v1: d.has_salary ? tr("ON") : tr("OFF"), boss_count: d.boss_count ?? 0 });
    case "boss_assist_toggle": return tr("{boss_name}: {assistant_guild} {v1} assist{v2}", { boss_name: d.boss_name || "?", assistant_guild: d.assistant_guild || "?", v1: d.added ? tr("added as") : tr("removed from"), v2: d.owner_guild ? tr(" (owner: {owner_guild})", { owner_guild: d.owner_guild }) : "" });
    case "activity_guild_points_edit": return tr("{activity_name} · {guild_name}: points → {points}", { activity_name: d.activity_name || "?", guild_name: d.guild_name || "?", points: d.points ?? "—" });
    case "activity_guild_salary_edit": return tr("{activity_name} · {guild_name}: salary {v1}", { activity_name: d.activity_name || "?", guild_name: d.guild_name || "?", v1: d.has_salary ? tr("ON") : tr("OFF") });
    case "activity_assist_toggle": return tr("{activity_name}: {assistant_guild} {v1} assist{v2}", { activity_name: d.activity_name || "?", assistant_guild: d.assistant_guild || "?", v1: d.added ? tr("added as") : tr("removed from"), v2: d.owner_guild ? tr(" (owner: {owner_guild})", { owner_guild: d.owner_guild }) : "" });
    case "guild_create": return tr("Guild \"{guild_name}\" created", { guild_name: d.guild_name || "?" });
    case "guild_update": return tr("Guild \"{old_name}\" → \"{guild_name}\"", { old_name: d.old_name || "?", guild_name: d.guild_name || "?" });
    case "guild_delete": return tr("Guild \"{guild_name}\" deleted", { guild_name: d.guild_name || "?" });
    case "gear_equip": return d.changes ? `${d.member_name || "?"} · ${(d.changes as string[]).join(" · ")}` : tr("{member_name} equipped {item_name}{v1}", { member_name: d.member_name || "?", item_name: d.item_name || "?", v1: d.enhancement ? ` (+${d.enhancement})` : "" });
    case "item_create": return `${d.item_name || d.name || "?"}${d.rarity ? ` · ${d.rarity}` : ""}${d.category ? ` · ${d.category}` : ""}${d.game ? ` · ${d.game}` : ""}${d.description ? ` · ${d.description}` : ""}${d.has_image !== undefined ? (d.has_image ? " · with image" : " · no image") : ""}`;
    case "item_update": case "item_delete": return d.item_name || d.name || "—";
    case "item_distribute": return `${d.item_name || "?"} → ${d.player_name || "?"}${d.quantity ? ` x${d.quantity}` : ""}${d.reason ? ` · ${d.reason}` : ""}`;
    case "item_distribute_delete": return tr("Distribution deleted: {item_name} → {player_name}{v1}", { item_name: d.item_name || "?", player_name: d.player_name || "?", v1: d.quantity ? ` x${d.quantity}` : "" });
    case "item_approve": case "item_reject": return d.item_name || "—";
    case "collection_create": return tr("{collection_name} created", { collection_name: d.collection_name || "?" });
    case "collection_delete": return tr("{collection_name} deleted", { collection_name: d.collection_name || "?" });
    case "collection_item_add": return tr("{item_name} added to {collection_name}", { item_name: d.item_name || "?", collection_name: d.collection_name || tr("collection") });
    case "collection_item_remove": return tr("{item_name} removed from {collection_name}", { item_name: d.item_name || "?", collection_name: d.collection_name || tr("collection") });
    case "collection_ownership_set": return `${d.player_name || "?"} ${d.owned ? "obtained" : "lost"} ${d.item_name || "?"}${d.collection_name ? ` in ${d.collection_name}` : ""}`;
    case "collection_ownership_remove": return tr("{player_name} ownership override removed for {item_name}{v1}", { player_name: d.player_name || "?", item_name: d.item_name || "?", v1: d.collection_name ? tr(" in {collection_name}", { collection_name: d.collection_name }) : "" });
    case "party_create": return `${d.party_name || d.name || "—"}${d.guild_name ? ` · ${d.guild_name}` : ""}${d.member_count ? ` · ${d.member_count} members` : ""}${d.boss_name && d.boss_name !== "—" ? ` · ${d.boss_name}` : ""}`;
    case "party_delete": return d.party_name || tr("Party deleted");
    case "party_assign": return tr("{party_name}{v1} assigned to {boss_name}", { party_name: d.party_name || "?", v1: d.guild_name ? ` (${d.guild_name})` : "", boss_name: d.boss_name || d.activity_name || "?" });
    case "party_unlink": return tr("{party_name}{v1} unlinked from {boss_name}", { party_name: d.party_name || "?", v1: d.guild_name ? ` (${d.guild_name})` : "", boss_name: d.boss_name || "?" });
    case "party_member_add": return tr("{member_name} added to {party_name}", { member_name: d.member_name || "?", party_name: d.party_name || tr("party") });
    case "party_member_remove": return tr("{member_name} removed from {party_name}", { member_name: d.member_name || "?", party_name: d.party_name || tr("party") });
    case "party_leaders_set": return tr("Party leaders set for {boss_name}: {leaders}", { boss_name: d.boss_name || "?", leaders: d.leaders || "—" });
    case "looted_by_set": return tr("Looted by set for {boss_name}: {looted_by}", { boss_name: d.boss_name || "?", looted_by: d.looted_by || "—" });
    case "class_create": return tr("{class_name} created{v1}{v2}", { class_name: d.class_name || d.name || "?", v1: d.icon ? tr(" · icon: {icon}", { icon: d.icon }) : "", v2: d.color ? tr(" · color: {color}", { color: d.color }) : "" });
    case "class_delete": return tr("{class_name} deleted", { class_name: d.class_name || d.name || "?" });
    case "rally_image_delete": return tr("Deleted screenshot");
    case "leaderboard_finalize": return tr("{period}: {rankings} players · {from} → {to}", { period: d.period || "?", rankings: d.rankings ?? 0, from: d.from || "?", to: d.to || "?" });
    case "leaderboard_reset": return `${d.unfinalized ? "Undo finalization" : "Finalized"}${d.guild ? ` (${d.guild})` : ""}${d.period ? ` · ${d.period.replace("weekly:", "Weekly ")}` : ""} · ${d.from ? new Date(d.from).toLocaleDateString(LOCALE, { month: "short", day: "numeric" }) : "?"} → ${d.to ? new Date(d.to).toLocaleDateString(LOCALE, { month: "short", day: "numeric" }) : "?"}`;
    case "leaderboard_adjust_points": return `${d.member_name ? d.member_name + ": " : ""}${d.points != null ? (d.points > 0 ? "+" : "") + d.points + " pts" : "?"}${d.reason ? ` — ${d.reason}` : ""}`;
    case "leaderboard_reset_guild": return tr("{guild_name} guild points reset: {deleted_attendance} attendance, {deleted_adjustments} adjustments", { guild_name: d.guild_name || "?", deleted_attendance: d.deleted_attendance ?? 0, deleted_adjustments: d.deleted_adjustments ?? 0 });
    case "point_rule_create": case "point_rule_update": return tr("Point rule for {guild_name}: {v1}", { guild_name: d.guild_name || "?", v1: d.enabled !== undefined ? (d.enabled ? tr("enabled") : tr("disabled")) : tr("{multiplier}x · {start_hour}:00–{end_hour}:00", { multiplier: d.multiplier ?? "?", start_hour: d.start_hour ?? "?", end_hour: d.end_hour ?? "?" }) });
    case "point_rule_delete": return tr("Point rule for {guild_name} deleted", { guild_name: d.guild_name || "?" });
    case "death_guild_set": return tr("{boss_name}: owner guild changed from {old_guild} to {new_guild}{v1}", { boss_name: d.boss_name || "?", old_guild: d.old_guild || "?", new_guild: d.new_guild || "?", v1: d.death_time ? ` · ${fmtTime(d.death_time)}` : "" });
    case "death_guild_clear": return tr("{boss_name}: display guild cleared", { boss_name: d.boss_name || "?" });
    case "death_time_edit": return tr("{boss_name}: spawn set to {v1}", { boss_name: d.boss_name || "?", v1: d.new_time ? fmtTime(d.new_time) : (d.formatted_time || "?") });
    case "settings_update": {
      const entries = Object.entries(d).filter(([k]) => k !== "discord_user");
      return entries.map(([k,v]) => `${k.replace(/_/g, " ")}: ${v}`).join(", ") || tr("Settings updated");
    }
    case "viewer_edit_toggle": return tr("Viewer can edit spawns: {v1}", { v1: d.enabled ? tr("ON") : tr("OFF") });
    case "viewer_mark_died_toggle": return tr("Viewer can mark died: {v1}", { v1: d.enabled ? tr("ON") : tr("OFF") });
    case "invite_regenerate": return tr("Regenerated invite code");
    case "viewer_key_regenerate": return tr("Regenerated viewer key");
    case "seed_from_game": return tr("{game_name}: {bosses} bosses, {activities} activities seeded", { game_name: d.game_name || "?", bosses: d.bosses ?? 0, activities: d.activities ?? 0 });
    case "force_spawn": return tr("{boss_name} force-spawned", { boss_name: d.boss_name || d.activity_name || tr("{boss_count} bosses", { boss_count: d.boss_count ?? 0 }) });
    case "subscription_extend": return tr("+{days} days", { days: d.days ?? 30 });
    case "dkp_config_update": return tr("DKP settings: {v1}{v2}{v3}", { v1: d.enabled !== undefined ? (d.enabled ? tr("enabled") : tr("disabled")) : "", v2: d.dkp_multiplier != null ? tr(" · {dkp_multiplier}x", { dkp_multiplier: d.dkp_multiplier }) : "", v3: d.bid_duration_minutes != null ? tr(" · {bid_duration_minutes}min bids", { bid_duration_minutes: d.bid_duration_minutes }) : "" });
    case "dkp_adjust": return `${d.member_name || "?"}: ${d.amount != null ? (d.amount > 0 ? "+" : "") + d.amount + " DKP" : "?"}${d.reason ? ` — ${d.reason}` : ""}`;
    case "dkp_bid_placed": return tr("{member_name}: bid {bid_amount} DKP on {item_name}", { member_name: d.member_name || "?", bid_amount: d.bid_amount ?? "?", item_name: d.item_name || "?" });
    case "dkp_bid_cancelled": return tr("{member_name}: cancelled bid on {item_name} (+{bid_amount} DKP refunded)", { member_name: d.member_name || "?", item_name: d.item_name || "?", bid_amount: d.bid_amount ?? "?" });
    case "dkp_bid_won": return tr("{member_name}: won {item_name} for {bid_amount} DKP", { member_name: d.member_name || "?", item_name: d.item_name || "?", bid_amount: d.bid_amount ?? "?" });
    case "dkp_item_marked": return tr("{item_name}: marked for bid · {dkp_cost} DKP", { item_name: d.item_name || "?", dkp_cost: d.dkp_cost ?? "?" });
    case "game_create": case "game_update": case "game_delete": return d.game_name || "—";
    case "game_taxonomy_create": return tr("{cap} \"{name}\" created{v1}", { cap: cap(d.kind), name: d.name || "?", v1: d.game ? ` · ${d.game}` : "" });
    case "game_taxonomy_update": return `${cap(d.kind)} ${d.old_name && d.old_name !== d.name ? `"${d.old_name}" → "${d.name || "?"}"` : `"${d.name || "?"}" updated`}${d.game ? ` · ${d.game}` : ""}`;
    case "game_taxonomy_delete": return tr("{cap} \"{name}\" deleted{v1}", { cap: cap(d.kind), name: d.name || "?", v1: d.game ? ` · ${d.game}` : "" });
    case "game_template_create": return tr("{cap} template \"{name}\" created", { cap: cap(d.kind), name: d.name || "?" });
    case "game_template_update": return tr("{cap} template {v1}", { cap: cap(d.kind), v1: d.old_name && d.old_name !== d.name ? `"${d.old_name}" → "${d.name || "?"}"` : tr("\"{name}\" updated", { name: d.name || "?" }) });
    case "game_template_delete": return tr("{cap} template \"{name}\" deleted", { cap: cap(d.kind), name: d.name || "?" });
    case "server_create": case "server_delete": case "server_restore": return d.server_name || "—";
    case "discord_link_add": return tr("Linked Discord server {discord_guild_id}{v1} · prefix \"{prefix}\"", { discord_guild_id: d.discord_guild_id || "?", v1: d.label ? ` ("${d.label}")` : "", prefix: d.prefix || "!" });
    case "discord_link_remove": return tr("Unlinked Discord server {discord_guild_id}", { discord_guild_id: d.discord_guild_id || "?" });
    case "discord_channels_set": return tr("Channels updated{v1}{v2}{v3}", { v1: d.alert ? tr(" · alert: {alert}", { alert: d.alert }) : "", v2: d.command ? tr(" · command: {command}", { command: d.command }) : "", v3: d.progress ? tr(" · progress: {progress}", { progress: d.progress }) : "" });
    case "discord_channel_clear": return tr("Cleared {field} channel{v1}", { field: d.field || "?", v1: d.value ? tr(" (was: {value})", { value: d.value }) : "" });
    case "discord_threads_set": return tr("Auto-threads configured{v1}{v2}", { v1: d.channel ? tr(" · channel: {channel}", { channel: d.channel }) : "", v2: d.guild_count ? tr(" · {guild_count} guilds", { guild_count: d.guild_count }) : "" });
    case "discord_aliases_set": {
      if (d.changes && typeof d.changes === "object") {
        const entries = Object.entries(d.changes as Record<string, { old: string; new: string }>);
        if (entries.length === 0) return tr("No alias changes");
        return entries.map(([cmd, c]) => `${cmd}: "${c.old}" → "${c.new}"`).join(" · ");
      }
      return tr("{count} aliases updated", { count: d.count ?? 0 });
    }
    case "discord_ping_set": return tr("Notification ping set to \"{ping}\"", { ping: d.ping || tr("(default)") });
    // dkp_item_distributed has 1,082 rows in production and had no label in
    // either view, so every one of them rendered as a raw key dump.
    case "dkp_item_distributed": return `${d.item_name || "?"} → ${d.recipient_name || d.winner_name || "?"}${d.quantity ? ` x${d.quantity}` : ""}${d.winning_bid != null ? ` · ${d.winning_bid} DKP` : ""}`;
    case "dkp_auction_deleted": return tr("Auction deleted{v1}{v2}", { v1: d.item_name ? `: ${d.item_name}` : "", v2: d.bid_count != null ? tr(" ({bid_count} bids)", { bid_count: d.bid_count }) : "" });
    case "maintenance_on": return tr("Maintenance mode ON{v1}", { v1: d.message ? ` — ${d.message}` : "" });
    case "maintenance_off": return tr("Maintenance mode OFF");
    case "rally_image_add": return tr("Rally screenshot added{v1}", { v1: d.boss_name ? tr(" to {boss_name}", { boss_name: d.boss_name }) : "" });
    case "rally_scan_save": return tr("Rally scan saved{v1}{v2}", { v1: d.boss_name ? tr(" for {boss_name}", { boss_name: d.boss_name }) : "", v2: d.detected != null ? tr(" · {detected} names detected", { detected: d.detected }) : "" });
    default: return Object.entries(d).filter(([k]) => k !== "discord_user").slice(0, 2).map(([k,v]) => `${k}: ${v}`).join(", ") || "—";
  }
}
