// ── Barrel file — re-exports all API modules ────────────────
// This preserves backward compatibility: all imports from "./supabase" still work.

// Client (must come first — used by all other modules)
export {
  supabase,
  isSupabaseConfigured,
  setCurrentServerId,
  getCurrentServerId,
  setCurrentViewerKey,
  getCurrentViewerKey,
} from "@/shared/api/client";

// Servers & moderation
export {
  createServer,
  canCreateServer,
  updateServerName,
  updateServerTimezone,
  deleteServer,
  restoreServer,
  transferServerOwnership,
  transferServerOwnershipByEmail,
  addServerModerator,
  addServerModeratorById,
  removeServerModerator,
  fetchServerMembers,
  resetMemberPassword,
  fetchModeratorPermissions,
  updateModeratorPermissions,
  toggleViewerCanEdit,
  toggleViewerCanMarkDied,
  DEFAULT_MODERATOR_PERMISSIONS,
} from "@/entities/server/servers";
export type { ServerMember, ModeratorPermissions } from "@/entities/server/servers";

// Games & image uploads
export {
  fetchGames,
  fetchVisibleGames,
  createGame,
  updateGame,
  deleteGame,
  uploadGameIcon,
  deleteGameIcon,
  uploadBossImage,
  uploadActivityImage,
  uploadItemImage,
  fetchItemCatalog,
  fetchItemCatalogPaginated,
  fetchPendingItems,
  fetchApprovedCommunityItems,
  approveItem,
  rejectItem,
  createItemCatalogItem,
  deleteItemCatalogItem,
  updateItemCatalogItem,
  uploadItemCatalogImage,
  fetchItemCategories,
  createItemCategory,
  deleteItemCategory,
  updateItemCategory,
  fetchItemRarities,
  createItemRarity,
  deleteItemRarity,
  updateItemRarity,
  fetchGearSlots,
  createGearSlot,
  deleteGearSlot,
  updateGearSlot,
  fetchGearSlotCategories,
  assignGearSlotCategory,
  removeGearSlotCategory,
} from "@/entities/server/games";

// Templates
export {
  fetchBossTemplates,
  fetchActivityTemplates,
  createBossTemplate,
  updateBossTemplate,
  deleteBossTemplate,
  createActivityTemplate,
  updateActivityTemplate,
  deleteActivityTemplate,
} from "@/entities/server/templates";

// Bosses & boss-guild assignments
export {
  fetchBosses,
  setBossPoints,
  setBossSalary,
  setBossRotation,
  advanceBossRotation,
  adjustBossRotation,
  fetchAllBossesForServer,
  fetchAllActivitiesForServer,
  createCustomBoss,
  createCustomActivity,
  updateCustomBoss,
  updateCustomActivity,
  toggleBossEnabled,
  toggleActivityEnabled,
  deleteActivity,
  finishActivity,
  recordActivityEnd,
  setBossSpawnTime,
  fetchSpawnOverrides,
  markAllUnknownAlive,
  fetchBossGuilds,
  fetchAllBossGuildsForServer,
  setBossGuilds,
  upsertBossGuildPoints,
  batchSetGuildSalary,
  getBossOwnerGuild,
} from "@/entities/boss/bosses";

// Deaths
export {
  fetchDeathRecords,
  insertDeathRecord,
  deleteDeathRecord,
  editDeathTime,
  setDeathDisplayGuild,
} from "@/entities/death/deaths";

// Realtime
export {
  subscribeToDeathRecords,
  subscribeToBosses,
  subscribeToActivityInstances,
  subscribeToServerSettings,
  subscribeToSpawnAlerts,
  cleanupChannel,
  uniqueChannelName,
} from "@/entities/realtime/realtime";

// Members
export {
  fetchMembers,
  upsertMember,
  bulkAddMembers,
  updateMemberName,
  deleteMember,
} from "@/entities/member/members";

// Static Parties
export {
  fetchStaticParties,
  createParty,
  deleteParty,
  addMemberToParty,
  removeMemberFromParty,
  assignPartyToBoss,
  assignPartyToActivity,
  unlinkParty,
} from "@/entities/party/parties";
export type { StaticParty } from "@/entities/party/parties";
export { fetchRoster, fetchParties, setMemberCharacter, createStaticParty, renameStaticParty, deleteStaticParty, putInParty, takeOutOfParty, setPartyLeader } from "@/entities/member/characters";
export type { RosterMember, PartyRow } from "@/entities/member/characters";

// Guilds
export {
  fetchGuilds,
  createGuild,
  updateGuildName,
  deleteGuild,
  setMemberGuild,
  fetchBossAssists,
  toggleBossAssist,
} from "@/entities/guild/guilds";

// Attendance
export {
  fetchAttendanceForDeath,
  addAttendance,
  removeAttendance,
  clearAllData,
  copyAttendanceToDeath,
} from "@/entities/attendance/attendance";

// Leaderboard
export {
  fetchLeaderboardResetAt,
  fetchLeaderboard,
  fetchLeaderboardByPeriod,
  resetGuildPoints,
  adjustMemberPoints,
  fetchPointAdjustments,
  fetchMemberKills,
  fetchMemberActivityHistory,
  saveLeaderboardSnapshot,
  deleteLeaderboardSnapshot,
  fetchLeaderboardSnapshots,
  fetchSnapshotById,
} from "@/entities/leaderboard/leaderboard";
export type { MemberBossKill, MemberActivityAttendance } from "@/entities/leaderboard/leaderboard";

// Analytics
export { fetchAnalytics } from "@/entities/analytics/analytics";
export type { AnalyticsData } from "@/entities/analytics/analytics";

// History
export { fetchHistoryFromSupabase, fetchLatestHistoryTimeBefore } from "@/entities/analytics/history";

// Discord
export {
  notifyDiscord,
  sendCpReminder,
  createProgressThread,
  updateThreadConfig,
  announceSpawns,
} from "@/entities/discord/discord";
export type { SpawnAnnounceBoss } from "@/entities/discord/discord";

// Points
export {
  fetchPointRules,
  createPointRule,
  updatePointRule,
  deletePointRule,
  getPointMultiplier,
} from "@/entities/dkp/points";

// Activities
export {
  setActivityParties,
  fetchActivityAttendance,
  markActivityAttendance,
  finalizeActivity,
  fetchActivityInstance,
  setActivityRallyImages,
  setActivityPartyLeaders,
} from "@/entities/activity/activities";

// Storage
export {
  uploadRallyImage,
  addRallyImageToDeath,
  removeRallyImageFromDeath,
  fetchDeathRallyImages,
  saveDeathScanResults,
  fetchDeathScanResults,
  saveActivityScanResults,
  fetchActivityScanResults,
} from "@/entities/storage/storage";

// Admin
export {
  fetchAllServers,
  fetchAllUsers,
  fetchAuditLog,
  fetchServerStats,
  fetchDatabaseStats,
  fetchPlanUsage,
  fetchCronStatus,
} from "@/entities/admin/admin";

// Audit log
export {
  AuditAction,
  AUDIT_ACTION_GROUPS,
  GLOBAL_AUDIT_SERVER_ID,
  writeAuditEntry,
  fetchAuditLog as fetchAuditLogPaginated,
} from "@/entities/audit/audit";
export type { AuditEntry } from "@/entities/audit/audit";

// Member claims
export {
  submitClaimRequest,
  requestToJoin,
  setJoinByRequest,
  getPendingClaims,
  getMyClaims,
  reviewClaimRequest,
  markClaimRead,
  unlinkMember,
} from "@/entities/claim/claims";
export type { ClaimRequest, PendingClaim } from "@/entities/claim/claims";

// DKP
export {
  awardDkpOnKill,
  adjustMemberDkp,
  resetAllDkp,
  getMemberDkp,
  getServerDkpRankings,
  getMemberDkpHistory,
  markItemForBid,
  unmarkItemFromBid,
  placeBid,
  cancelBid,
  getItemBids,
  resolveAuction,
  autoResolveAuction,
  getActiveBids,
  getActiveAuctions,
  getPastAuctions,
  deletePastAuction,
  toggleItemDistributed,
  getDkpConfig,
  saveDkpConfig,
} from "@/entities/dkp/dkp";
export type {
  DkpBalance,
  DkpTransaction,
  DkpRanking,
  DkpBid,
  ItemBid,
  DkpConfig,
  ActiveAuction,
  PastAuction,
} from "@/entities/dkp/dkp";

// Activity guilds
export {
  fetchActivityGuilds,
  fetchAllActivityGuildsForServer,
  setActivityGuilds,
  advanceActivityRotation,
  upsertActivityGuildPoints,
  fetchActivityAssists,
  toggleActivityAssist,
} from "@/entities/activity/activityGuilds";

// Member Management & Inventory
export {
  fetchCpUpdates,
  fetchMemberCpHistory,
  fetchPendingCpUpdates,
  submitCpUpdate,
  updateCpStatus,
  addBackdatedCpUpdate,
  editCpUpdate,
  deleteCpUpdate,
  fetchMemberNotes,
  addMemberNote,
  deleteMemberNote,
  fetchMemberProfile,
  fetchItems,
  fetchItemsPaginated,
  searchItemsByGame,
  createItem,
  deleteItem,
  updateItem,
  fetchDistributions,
  fetchDistributionsByDay,
  searchDistributions,
  createDistribution,
  deleteDistribution,
  fetchTopCpGrowth,
  fetchItemDistributionStats,
  fetchTopRecipients,
} from "@/entities/member/memberManagement";

// Item Collections
export {
  fetchCollections,
  createCollection,
  deleteCollection,
  fetchCollectionItems,
  addItemToCollection,
  removeItemFromCollection,
  reorderCollectionItem,
  fetchServerDistributions,
  fetchAllCollectionItemsForServer,
  fetchManualOwnership,
  setManualOwnership,
  removeManualOwnership,
} from "@/entities/member/collections";
export type { ItemCollection, ItemCollectionItem } from "@/entities/member/collections";
export type { PartyMultipliers } from "@/entities/checkin/checkin";
export { openCheckin, closeCheckin, getCheckinStatus, openActivityCheckin, closeActivityCheckin, getActivityCheckinStatus, checkinWithCode, uploadCheckinScreenshot, deleteCheckinScreenshot, getCheckinScreenshotUrls, setMemberMultiplier, MULTIPLIER_CHOICES, multiplierLabel, fetchPartyMultipliers, setPartyMultipliers, DEFAULT_PARTY_MULTIPLIERS, getOpenCheckins } from "@/entities/checkin/checkin";
export { countClanEvents, fetchClanEvents } from "@/entities/activity/clanEvents";
export type { CheckinSession, CheckinStatus, CheckinAttendee, CheckinResult, CheckinResultStatus, OpenCheckin, OpenCheckins } from "@/entities/checkin/checkin";
