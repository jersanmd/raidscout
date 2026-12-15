import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { SELF_HOSTED } from "@/shared/config/selfHosted";
import { useSearchParams, useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  fetchItemsPaginated, fetchItems, createItem, deleteItem, updateItem, searchItemsByGame,
  fetchDistributions, fetchDistributionsByDay, searchDistributions, createDistribution, deleteDistribution,
  fetchItemDistributionStats, fetchTopRecipients,
  fetchMembers, isSupabaseConfigured,
  supabase as supabaseClient,
  fetchItemCategories, fetchItemRarities, fetchGuilds,
  fetchCollections, createCollection, deleteCollection,
  fetchCollectionItems, addItemToCollection, removeItemFromCollection, reorderCollectionItem,
  fetchServerDistributions, fetchAllCollectionItemsForServer,
  fetchManualOwnership, setManualOwnership, removeManualOwnership,
} from "@/entities";
import { useServerId, useServer } from "@/entities/server/ServerContext";
import { useAuth } from "@/entities/session/AuthContext";
import { ExpiredGate } from "@/features/server/ui/ExpiredGate";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { useToast } from "@/shared/ui/ToastContext";
import { useEscapeKey } from "@/shared/hooks/useEscapeKey";
import { guildColor } from "@/shared/config/constants";
import type { Item, Distribution, ItemRarity } from "@/shared/types";
import {
  Package, Plus, Trash2, Loader2, Search, Gift, History, BarChart3,
  X, ChevronRight, ChevronUp, ChevronDown, ArrowUpDown, ArrowLeft, Image, Star, Upload, Minus, Pencil, Box, Users, Check, Clock,
  Sword, Swords, HandMetal, Shield, ShieldHalf, ShieldCheck, Gavel, Axe, Crosshair, Target, Wand, Heart, Zap, Flame, Snowflake, Skull, Crown, Anchor, Footprints, Eye,
} from "lucide-react";

import { rarityColorMap } from "@/entities/boss/rarity";
import { ItemStatsPopup, GradeBadge, GRADE_COLOR } from "@/features/item/ui/ItemStatsPopup";
import { isStackable } from "@/entities/item/stack";
import { markItemForBid, getDkpConfig } from "@/entities/dkp/dkp";
import { WaitlistSection } from "@/features/item/ui/WaitlistSection";
import { CatalogPicker } from "@/features/item/ui/CatalogPicker";
import { addCatalogItemToServer, resolveCatalogGame } from "@/entities/item/catalog";
import { distributeItem, undistributeItem } from "@/entities/item/stock";

import { tr, trj, LOCALE } from "@/shared/i18n";
const RARITY_ORDER: ItemRarity[] = ["mythic", "legendary", "epic", "rare", "uncommon", "common"];
// грейд не берём из отфильтрованных строк: чипы и кнопки формы обязаны быть постоянными
const ITEM_GRADES = ["NG", "D", "C", "B", "A", "S", "S-80"];

const CLASS_ICONS = [
  { name: "Sword", icon: Sword, label: tr("Sword / Greatsword") },
  { name: "Swords", icon: Swords, label: tr("Dual Daggers / Blades") },
  { name: "HandMetal", icon: HandMetal, label: tr("Knuckles / Fist") },
  { name: "ShieldIcon", icon: Shield, label: tr("Tank / Defense") },
  { name: "ShieldHalf", icon: ShieldHalf, label: tr("Sword & Shield") },
  { name: "ShieldCheck", icon: ShieldCheck, label: tr("Battle Shield / Paladin") },
  { name: "Gavel", icon: Gavel, label: tr("Hammer / Warhammer") },
  { name: "Axe", icon: Axe, label: tr("Axe / Great Axe") },
  { name: "Crosshair", icon: Crosshair, label: tr("Ranger / Crossbow") },
  { name: "Target", icon: Target, label: tr("Bow / Marksman") },
  { name: "Wand", icon: Wand, label: tr("Staff / Battlestaff") },
  { name: "Heart", icon: Heart, label: tr("Healer / Support") },
  { name: "Zap", icon: Zap, label: tr("Lightning / Elemental") },
  { name: "Flame", icon: Flame, label: tr("Fire Mage / Pyro") },
  { name: "Snowflake", icon: Snowflake, label: tr("Ice Mage / Cryo") },
  { name: "SkullIcon", icon: Skull, label: tr("Dark / Necromancer") },
  { name: "Star", icon: Star, label: tr("Rare / Special") },
  { name: "Crown", icon: Crown, label: tr("Leader / Officer") },
  { name: "Anchor", icon: Anchor, label: tr("Defense / Anchor") },
  { name: "Footprints", icon: Footprints, label: tr("Scout / Rogue") },
];

const getClassIcon = (iconName: string) => {
  if (!iconName) return null;
  const entry = CLASS_ICONS.find(c => c.name === iconName);
  return entry ? entry.icon : null;
};

// ── Infinite scroll sentinel ────────────────────────────────
function Sentinel({ onVisible, loading }: { onVisible: () => void; loading: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const cbRef = useRef(onVisible);
  cbRef.current = onVisible;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !loading) cbRef.current();
      },
      { rootMargin: "200px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
    // Reconnect when loading toggles so observer fires on next intersection check
  }, [loading]);

  return (
    <div ref={ref} className="flex justify-center py-4">
      {loading && <Loader2 className="w-5 h-5 text-(--g-a1a1aa) animate-spin" />}
    </div>
  );
}

/** A day key in the viewer's local timezone, matching how the history list groups
 *  rows. `toISOString().slice(0, 10)` would give the UTC day instead. */
const localDateKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** The expiry gate sits in a wrapper so it can never change the hook count of the
 *  view below it. `currentServer` resolves asynchronously, so an early return inside
 *  the view itself drops ~60 hooks on the second render and crashes React with
 *  "rendered fewer hooks than expected". */
export function InventoryView() {
  const { currentServer } = useServer();
  if (currentServer?.isExpired) return <ExpiredGate page={tr("Inventory")} />;
  return <InventoryViewContent />;
}

function InventoryViewContent() {
  const serverId = useServerId();
  const { currentServer } = useServer();
  const { isViewer, user, userRole } = useAuth();
  // зеркало проверки в mark_item_for_bid: иначе кнопка есть, а RPC отбивается
  const canManageItems = currentServer?.role === "owner" || currentServer?.role === "moderator" || userRole === "admin";
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const configured = isSupabaseConfigured();

  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const tab = (searchParams.get("tab") as "catalog" | "collections" | "history" | "analytics" | "recipients" | "waitlist") || "catalog";
  const setTab = (t: "catalog" | "collections" | "history" | "analytics" | "recipients" | "waitlist") => {
    if (t === "catalog") {
      navigate("/inventory", { replace: true });
    } else {
      navigate(`/inventory?tab=${t}`, { replace: true });
    }
  };

  // Viewers can only see history, recipients, and analytics
  const VIEWER_TABS = ["history", "recipients", "analytics"] as const;
  const visibleTabs = isViewer
    ? (["history", "recipients", "analytics"] as const)
    : (["catalog", "collections", "history", "recipients", "analytics", "waitlist"] as const);

  // Redirect viewer from restricted tabs
  useEffect(() => {
    if (isViewer && (tab === "catalog" || tab === "collections")) {
      setTab("history");
    }
  }, [isViewer, tab]);

  // ── Collections state ──
  const [collectionMode, setCollectionMode] = useState<"list" | "view" | "matrix">("list");
  const [selectedCollection, setSelectedCollection] = useState<string | null>(null);
  const [showCreateCollection, setShowCreateCollection] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState("");
  const [collectionItemSearch, setCollectionItemSearch] = useState("");
  const [collectionItemSearchOpen, setCollectionItemSearchOpen] = useState(false);
  const collectionItemSearchRef = useRef<HTMLInputElement>(null);
  const [collCatFilter, setCollCatFilter] = useState("");
  const [collRarityFilter, setCollRarityFilter] = useState("");
  const [matrixSort, setMatrixSort] = useState<"name" | "owned-desc" | "owned-asc" | "cp-desc" | "cp-asc">("name");
  const [matrixItemSort, setMatrixItemSort] = useState<string | null>(null); // item_id to sort by, null = default sort
  const [matrixItemSortDir, setMatrixItemSortDir] = useState<"has" | "missing">("has");
  const [matrixDistributePlayer, setMatrixDistributePlayer] = useState<{ name: string; memberId: string } | null>(null);
  const [matrixDistributeSearch, setMatrixDistributeSearch] = useState("");
  const [matrixGuildFilter, setMatrixGuildFilter] = useState<string>(() => {
    try { return localStorage.getItem("raidscout-matrix-guild") || ""; } catch { return ""; }
  });
  const [matrixPlayerSearch, setMatrixPlayerSearch] = useState("");
  const [matrixPlayerSearchOpen, setMatrixPlayerSearchOpen] = useState(true);
  const matrixPlayerSearchRef = useRef<HTMLInputElement>(null);
  const [deleteCollectionTarget, setDeleteCollectionTarget] = useState<{ id: string; name: string } | null>(null);

  const { data: collections = [], isLoading: collectionsLoading } = useQuery({
    queryKey: ["collections", serverId],
    queryFn: () => fetchCollections(serverId!),
    enabled: configured && !!serverId && tab === "collections",
  });

  // All collection items for card previews (lightweight)
  const { data: allCollItems = [] } = useQuery({
    queryKey: ["allCollectionItems", serverId],
    queryFn: () => fetchAllCollectionItemsForServer(serverId!),
    enabled: configured && !!serverId && tab === "collections" && collectionMode === "list",
  });

  const { data: collItems = [], isLoading: collItemsLoading } = useQuery({
    queryKey: ["collectionItems", selectedCollection],
    queryFn: () => fetchCollectionItems(selectedCollection!),
    enabled: !!selectedCollection,
  });

  // Both caches above are built from the same collection_items rows:
  // "collectionItems" backs the editor list, "allCollectionItems" backs the card
  // previews in list mode. Every mutation site only invalidated the first, so a
  // reorder or a remove left the previews showing the old set until the cache
  // aged out. Invalidate them together.
  const invalidateCollectionItems = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["collectionItems", selectedCollection] });
    queryClient.invalidateQueries({ queryKey: ["allCollectionItems", serverId] });
  }, [queryClient, selectedCollection, serverId]);

  // All distributions for ownership checking
  const { data: allDists = [] } = useQuery({
    queryKey: ["allDists", serverId],
    queryFn: () => fetchServerDistributions(serverId!),
    enabled: configured && !!serverId && tab === "collections" && collectionMode === "matrix",
  });

  // Manual ownership overrides
  const { data: manualOwned = [] } = useQuery({
    queryKey: ["manualOwnership", selectedCollection],
    queryFn: () => fetchManualOwnership(selectedCollection!),
    enabled: !!selectedCollection && collectionMode === "matrix",
  });

  // Track whether we need the full items list (history/analytics tabs or distribute modal)
  const [needFullItems, setNeedFullItems] = useState(false);
  const { data: items = [], isLoading: itemsLoading } = useQuery({
    queryKey: ["items", serverId],
    queryFn: () => fetchItems(serverId),
    enabled: configured && (tab !== "catalog" || needFullItems),
  });

  const { data: members = [], isLoading: membersLoading } = useQuery({
    queryKey: ["members", serverId, "all"],
    queryFn: () => fetchMembers(serverId, { includeInactive: true }),
    enabled: configured,
    staleTime: 0,
  });

  const { data: guilds = [], isLoading: guildsLoading } = useQuery({
    queryKey: ["guilds", serverId],
    queryFn: () => fetchGuilds(serverId),
    enabled: configured,
  });

  // Set default guild if none selected
  useEffect(() => {
    if (matrixGuildFilter) return;
    if (collectionMode !== "matrix" || !selectedCollection) return;
    const guildNames = [...new Set(members.map(m => {
      const g = m.guild_id ? guilds.find(g => g.id === m.guild_id) : null;
      return g?.name ?? "";
    }).filter(Boolean))].sort();
    if (guildNames.length > 0) {
      setMatrixGuildFilter(guildNames[0]);
      try { localStorage.setItem("raidscout-matrix-guild", guildNames[0]); } catch {}
    }
  }, [collectionMode, selectedCollection, members, guilds, matrixGuildFilter]);

  // ── Day-based distribution fetching ──
  const [distDays, setDistDays] = useState<Distribution[]>([]);
  const [distLoading, setDistLoading] = useState(true);
  const [distLoadingMore, setDistLoadingMore] = useState(false);
  const [distHasMore, setDistHasMore] = useState(true);
  // Bumped after a distribution is created so the day-walk re-runs. Without it the
  // history list is local state that nothing refreshes short of a page reload.
  const [distReloadKey, setDistReloadKey] = useState(0);
  const reloadDistHistory = useCallback(() => setDistReloadKey(k => k + 1), []);

  // Initial fetch: go back day by day until 10 items or 90 days exhausted
  useEffect(() => {
    if (!serverId) return;
    let cancelled = false;
    (async () => {
      setDistLoading(true);
      setDistDays([]);
      setDistHasMore(true);
      const all: Distribution[] = [];
      const cursor = new Date();
      for (let i = 0; i < 90; i++) {
        if (cancelled) return;
        const items = await fetchDistributionsByDay(serverId, localDateKey(cursor));
        all.push(...items);
        if (all.length >= 10) break;
        cursor.setDate(cursor.getDate() - 1);
      }
      if (!cancelled) {
        setDistDays(all);
        setDistLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [serverId, distReloadKey]);

  const handleLoadMoreDist = async () => {
    if (distLoadingMore || !distHasMore || distDays.length === 0) return;
    setDistLoadingMore(true);
    try {
      const earliest = distDays[distDays.length - 1].distributed_at;
      let cursor = new Date(earliest);
      let found = false;
      // Try up to 30 empty days before giving up
      for (let i = 0; i < 30; i++) {
        cursor.setDate(cursor.getDate() - 1);
        const more = await fetchDistributionsByDay(serverId!, localDateKey(cursor));
        if (more.length > 0) {
          setDistDays(prev => [...prev, ...more]);
          found = true;
          break;
        }
      }
      if (!found) setDistHasMore(false);
    } catch { /* ignore */ }
    finally { setDistLoadingMore(false); }
  };

  const { data: itemStats = [] } = useQuery({
    queryKey: ["itemDistributionStats", serverId],
    queryFn: () => fetchItemDistributionStats(serverId),
    enabled: configured && tab === "analytics",
  });

  const { data: topRecipients = [] } = useQuery({
    queryKey: ["topRecipients", serverId],
    queryFn: () => fetchTopRecipients(serverId),
    enabled: configured && tab === "analytics",
  });

  // Class icons & colors for history tab
  const [classIcons, setClassIcons] = useState<Record<string, string>>({});
  const [classColors, setClassColors] = useState<Record<string, string>>({});
  const [classesLoading, setClassesLoading] = useState(true);
  useEffect(() => {
    if (!serverId) { setClassesLoading(false); return; }
    setClassesLoading(true);
    supabaseClient.from("server_classes")
      .select("name, icon, color")
      .eq("server_id", serverId)
      .order("name")
      .then(({ data }) => {
        if (data) {
          const icons: Record<string, string> = {};
          const colors: Record<string, string> = {};
          data.forEach((r: any) => { icons[r.name.toLowerCase()] = r.icon; colors[r.name.toLowerCase()] = r.color; });
          setClassIcons(icons);
          setClassColors(colors);
        }
        setClassesLoading(false);
      }, () => setClassesLoading(false));
  }, [serverId]);

  // â”€â”€ Create Item Modal â”€â”€
  const [showCreateItem, setShowCreateItem] = useState(false);
  const [newItemName, setNewItemName] = useState("");
  const [newItemCatalogId, setNewItemCatalogId] = useState<string | null>(null);
  const [newItemGrade, setNewItemGrade] = useState<string | null>(null);
  const [newItemRare, setNewItemRare] = useState(false);
  const [newItemStackable, setNewItemStackable] = useState(true);
  const [newItemQty, setNewItemQty] = useState(1);
  const [newItemDesc, setNewItemDesc] = useState("");
  const [newItemRarity, setNewItemRarity] = useState<ItemRarity>("common");
  const [newItemImage, setNewItemImage] = useState<File | null>(null);
  const [newItemImagePreview, setNewItemImagePreview] = useState<string | null>(null);
  const [imageDragOver, setImageDragOver] = useState(false);
  const [newItemCategory, setNewItemCategory] = useState("");
  const [newItemParent, setNewItemParent] = useState("");
  useEscapeKey(() => { setShowCreateItem(false); resetCreateForm(); }, showCreateItem);

  // выставить со склада на аукцион: цена, срок и количество настраиваются, а не берутся из воздуха
  const [auctionItem, setAuctionItem] = useState<Item | null>(null);
  const [auctionCost, setAuctionCost] = useState(0);
  const [auctionQty, setAuctionQty] = useState(1);
  const [auctionMinutes, setAuctionMinutes] = useState(30);
  const [auctionError, setAuctionError] = useState<string | null>(null);
  const [auctionBusy, setAuctionBusy] = useState(false);
  useEscapeKey(() => setAuctionItem(null), !!auctionItem);
  const { data: dkpConfig } = useQuery({
    queryKey: ["dkp_config", serverId],
    queryFn: () => getDkpConfig(serverId!),
    enabled: !!serverId,
  });

  // у клана game может быть пустым — берём игру фактически загруженного каталога
  const { data: catalogGame = "" } = useQuery({
    queryKey: ["catalogGame", serverId],
    queryFn: () => resolveCatalogGame((currentServer as any)?.game || null),
    staleTime: 5 * 60_000,
  });

  // Fetch categories & rarities for the create modal
  const { data: gameCategories = [] } = useQuery({
    queryKey: ["itemCategories", serverId],
    queryFn: async () => {
      if (!serverId) return [];
      const { data: srv } = await supabaseClient.from("servers").select("game").eq("id", serverId).single();
      const game = await resolveCatalogGame(srv?.game || null);
      if (!game) return [];
      return fetchItemCategories(game).catch(() => []);
    },
    enabled: showCreateItem || tab === "analytics",
  });
  const { data: gameRarities = [] } = useQuery({
    queryKey: ["itemRarities", serverId],
    queryFn: async () => {
      if (!serverId) return [];
      const { data: srv } = await supabaseClient.from("servers").select("game").eq("id", serverId).single();
      if (!srv?.game) return [];
      return fetchItemRarities(srv.game).catch(() => []);
    },
    // Not just for the create modal: every tab colours items by rarity through
    // colorMap, and the catalog builds its filter chips from this list.
    enabled: configured && !!serverId,
  });
  const colorMap = useMemo(() => rarityColorMap(gameRarities as any[]), [gameRarities]);

  // â”€â”€ Edit Item Modal â”€â”€
  const [editingItem, setEditingItem] = useState<Item | null>(null);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editRarity, setEditRarity] = useState<ItemRarity>("common");
  const [editGrade, setEditGrade] = useState<string | null>(null);
  const [editRare, setEditRare] = useState(false);
  const [editImage, setEditImage] = useState<File | null>(null);
  const [editImagePreview, setEditImagePreview] = useState<string | null>(null);
  const [editDragOver, setEditDragOver] = useState(false);
  useEscapeKey(() => setEditingItem(null), !!editingItem);

  const startEdit = (item: Item) => {
    setEditingItem(item);
    setEditName(item.name);
    setEditDesc(item.description || "");
    setEditRarity(item.rarity);
    setEditGrade(item.grade ?? null);
    setEditRare(!!item.is_rare);
    setEditImage(null);
    setEditImagePreview(item.image_url || null);
  };

  const editMutation = useMutation({
    mutationFn: async () => {
      if (!editingItem) return;
      let imageUrl = editingItem.image_url;
      if (editImage && serverId) {
        const { uploadItemImage: uploadItemImg } = await import("@/entities");
        imageUrl = await uploadItemImg(serverId, editName || editingItem.name, editImage);
      }
      return updateItem(editingItem.id, {
        name: editName.trim(),
        description: editDesc.trim() || undefined,
        rarity: editRarity,
        grade: editGrade,
        is_rare: editRare,
        ...(imageUrl !== editingItem.image_url ? { image_url: imageUrl || undefined } : {}),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["items", serverId] });
      refreshCatalog();
      setEditingItem(null);
    },
  });

  const resetCreateForm = () => {
    setNewItemName("");
    setNewItemCatalogId(null);
    setNewItemGrade(null);
    setNewItemRare(false);
    setNewItemStackable(true);
    setNewItemQty(1);
    setNewItemDesc("");
    setNewItemRarity("common");
    setNewItemImage(null);
    setNewItemImagePreview(null);
    setNewItemCategory("");
    setNewItemParent("");
  };

  const handleImageFile = (file: File) => {
    if (!file.type.startsWith("image/")) return;
    setNewItemImage(file);
    const reader = new FileReader();
    reader.onload = () => setNewItemImagePreview(reader.result as string);
    reader.readAsDataURL(file);
  };

  const handleImageFileForEdit = (file: File) => {
    if (!file.type.startsWith("image/")) return;
    setEditImage(file);
    const reader = new FileReader();
    reader.onload = () => setEditImagePreview(reader.result as string);
    reader.readAsDataURL(file);
  };

  const createItemMutation = useMutation({
    mutationFn: async () => {
      // выбор из базы игры: копия строки каталога со своей ценой DKP, а не ручной ввод
      if (newItemCatalogId && serverId) {
        return addCatalogItemToServer(serverId, newItemCatalogId, {
          grade: newItemGrade,
          categoryId: newItemCategory || undefined,
          isRare: newItemRare,
          quantity: newItemStackable ? Math.max(1, newItemQty) : 1,
        });
      }
      let imageUrl: string | undefined;
      if (newItemImage && serverId) {
        const { uploadItemImage: uploadItemImg } = await import("@/entities");
        imageUrl = await uploadItemImg(serverId, newItemName || "item", newItemImage);
      }
      const catLabel = (() => {
        const cat = (gameCategories as any[]).find((c: any) => c.id === newItemCategory);
        if (!cat) return null;
        const parent = cat.parent_id ? (gameCategories as any[]).find((c: any) => c.id === cat.parent_id) : null;
        return parent ? `${parent.name} → ${cat.name}` : cat.name;
      })();
      return createItem({
        server_id: serverId!,
        name: newItemName,
        description: newItemDesc || undefined,
        rarity: newItemRarity,
        grade: newItemGrade,
        is_rare: newItemRare,
        image_url: imageUrl,
        category_id: newItemCategory || undefined,
        category_label: catLabel,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["items", serverId] });
      refreshCatalog();
      setShowCreateItem(false);
      resetCreateForm();
    },
    onError: (err: any) => {
      const msg = err?.message || "";
      if (msg.includes("duplicate") || msg.includes("idx_items_game_name")) {
        alert(tr("\"{newItemName}\" already exists in the game catalog. It may have been added by another server.", { newItemName }));
      } else {
        alert(tr("Failed to create item: {msg}", { msg }));
      }
    },
  });

  // â”€â”€ Distribute Modal â”€â”€
  const [showDistribute, setShowDistribute] = useState(false);
  const [distItemId, setDistItemId] = useState("");
  const [distMemberId, setDistMemberId] = useState("");
  const [distQuantity, setDistQuantity] = useState(1);
  const [distReason, setDistReason] = useState("");
  const [distMemberSearch, setDistMemberSearch] = useState("");
  useEscapeKey(() => setShowDistribute(false), showDistribute);

  // Trigger full items load when distribution modal opens
  useEffect(() => {
    if (showDistribute) setNeedFullItems(true);
  }, [showDistribute]);

  // ── Distribution counts (used by distribute modal) ──
  const { data: allDistributions = [] } = useQuery({
    queryKey: ["distributions", serverId, "all"],
    queryFn: () => fetchDistributions(serverId),
    enabled: configured && (tab === "recipients" || tab === "analytics"),
  });

  const memberDistCounts: Record<string, number> = {};
  const itemDistCounts: Record<string, number> = {};
  allDistributions.forEach(d => {
    memberDistCounts[d.member_id] = (memberDistCounts[d.member_id] || 0) + d.quantity;
    itemDistCounts[d.item_id] = (itemDistCounts[d.item_id] || 0) + d.quantity;
  });

  // O(1) item lookup map for recipients/analytics tabs
  const itemsById = useMemo(() => {
    const map = new Map<string, Item>();
    items.forEach(i => map.set(i.id, i));
    return map;
  }, [items]);

  const distItem = items.find(i => i.id === distItemId);
  const filteredDistMembers = members.filter(m =>
    !distMemberSearch || m.name.toLowerCase().includes(distMemberSearch.toLowerCase())
  );

  const distributeMutation = useMutation({
    mutationFn: () => distributeItem({
      itemId: distItemId,
      memberId: distMemberId,
      quantity: distQuantity,
      reason: distReason,
    }),
    onSuccess: () => {
      // выдача списывает остаток — список склада обязан перерисоваться
      queryClient.invalidateQueries({ queryKey: ["items", serverId] });
      loadCatalogPage(0);
      queryClient.invalidateQueries({ queryKey: ["distributions", serverId] });
      queryClient.invalidateQueries({ queryKey: ["itemDistributionStats", serverId] });
      queryClient.invalidateQueries({ queryKey: ["topRecipients", serverId] });
      queryClient.invalidateQueries({ queryKey: ["allDists", serverId] });
      queryClient.invalidateQueries({ queryKey: ["distSearch", serverId] });
      // History is local state, not a query — re-walk the days so the new record shows.
      reloadDistHistory();
      const member = members.find(m => m.id === distMemberId);
      toast("success", tr("{name} sent to {name2}!", { name: distItem?.name ?? tr("Item"), name2: member?.name ?? tr("member") }));
      setShowDistribute(false);
      setDistItemId("");
      setDistMemberId("");
      setDistQuantity(1);
      setDistReason("");
    },
  });

  const deleteItemMutation = useMutation({
    mutationFn: ({ itemId, itemName }: { itemId: string; itemName: string }) => deleteItem(itemId, serverId!, itemName),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["items", serverId] });
      // Reload with current filter state
      loadCatalogPage(0);
      toast("success", tr("\"{itemName}\" deleted", { itemName: variables.itemName }));
    },
    onError: (err: any) => toast("error", err?.message ?? tr("Failed to delete")),
  });

  const deleteDistMutation = useMutation({
    mutationFn: async ({ distId }: { distId: string; auctionId: string | null }) => {
      // откат выдачи делает RPC: он возвращает количество на склад, снимает отметку «выдано»
      // только у своего аукциона и пишет в журнал действий
      await undistributeItem(distId);
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["items", serverId] });
      loadCatalogPage(0);
      queryClient.invalidateQueries({ queryKey: ["distributions", serverId] });
      queryClient.invalidateQueries({ queryKey: ["itemDistributionStats", serverId] });
      queryClient.invalidateQueries({ queryKey: ["topRecipients", serverId] });
      queryClient.invalidateQueries({ queryKey: ["allDists", serverId] });
      queryClient.invalidateQueries({ queryKey: ["distSearch", serverId] });
      // Drop the row from the locally held history instead of re-walking the days,
      // so pages already scrolled into view stay loaded. If that emptied the list
      // there is nothing left to page back from, so re-walk after all.
      const remaining = distDays.filter(d => d.id !== variables.distId);
      setDistDays(remaining);
      if (remaining.length === 0) reloadDistHistory();
    },
  });

  const [itemSearch, setItemSearch] = useState("");
  const [itemSearchOpen, setItemSearchOpen] = useState(true);
  const itemSearchRef = useRef<HTMLInputElement>(null);
  const [pendingFilter, setPendingFilter] = useState(false);
  const [deleteItemTarget, setDeleteItemTarget] = useState<{ id: string; name: string } | null>(null);
  const [deleteItemConfirm, setDeleteItemConfirm] = useState("");
  const prevSearchRef = useRef(itemSearch);
  const [rarityFilter, setRarityFilter] = useState<string | null>(null);
  const [gradeFilter, setGradeFilter] = useState<string | null>(null);
  const [groupFilter, setGroupFilter] = useState<string | null>(null);

  const [histSearch, setHistSearch] = useState("");
  const [histSearchOpen, setHistSearchOpen] = useState(true);
  const histSearchRef = useRef<HTMLInputElement>(null);
  const [histRarityFilter, setHistRarityFilter] = useState<string | null>(null);

  // Analytics: selected recipient for detail modal
  const [selectedRecipient, setSelectedRecipient] = useState<{ member_id: string; player_name: string } | null>(null);

  // Analytics: selected item for recipients modal
  const [selectedDistItem, setSelectedDistItem] = useState<{ item_id: string; item_name: string } | null>(null);

  // Analytics: search filters
  const [analyticsItemSearch, setAnalyticsItemSearch] = useState("");
  const [analyticsItemSearchOpen, setAnalyticsItemSearchOpen] = useState(false);
  const analyticsItemSearchRef = useRef<HTMLInputElement>(null);
  const [analyticsRecipientSearch, setAnalyticsRecipientSearch] = useState("");
  const [analyticsRecipientSearchOpen, setAnalyticsRecipientSearchOpen] = useState(false);
  const analyticsRecipientSearchRef = useRef<HTMLInputElement>(null);

  // Recipients tab search & sort
  const [recipientSearch, setRecipientSearch] = useState("");
  const [recipientSearchOpen, setRecipientSearchOpen] = useState(false);
  const recipientSearchRef = useRef<HTMLInputElement>(null);
  const [recipientGuildFilter, setRecipientGuildFilter] = useState<string>(() => {
    try { return localStorage.getItem("raidscout-recipient-guild") || ""; } catch { return ""; }
  });
  const [recipientSort, setRecipientSort] = useState<string>("chrono");
  const [recipientPlayerSort, setRecipientPlayerSort] = useState<"most" | "name-asc">("most");
  const [recipientDateGroup, setRecipientDateGroup] = useState<"none" | "day" | "3days">("none");

  // Rarity sort order (highest first)
  const RARITY_SORT_ORDER: Record<string, number> = { mythic: 0, legendary: 1, epic: 2, rare: 3, uncommon: 4, common: 5 };

  // Delete confirmation
  const [deleteConfirm, setDeleteConfirm] = useState<{ distId: string; itemId: string; auctionId: string | null; itemName: string } | null>(null);
  const [deleteConfirmName, setDeleteConfirmName] = useState("");

  // Lazy-loading state for catalog
  const [catalogItems, setCatalogItems] = useState<Item[]>([]);
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const ITEMS_PER_PAGE = 50;
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Every catalog fetch reads its filters from here instead of taking them as
  // arguments — passing them per call site is how "Load More" and the debounced
  // search each ended up dropping the pending filter.
  const catalogFiltersRef = useRef({ search: "", pendingOnly: false, rarity: null as string | null, grade: null as string | null, categoryIds: null as string[] | null });

  // группы категорий → id подкатегорий, чтобы фильтровать на сервере, а не по загруженной странице
  const groupCategoryIds = useMemo(() => {
    const map: Record<string, string[]> = {};
    (gameCategories as any[]).forEach((c: any) => {
      if (!c.parent_id) return;
      const parent = (gameCategories as any[]).find((p: any) => p.id === c.parent_id);
      if (!parent) return;
      (map[parent.name] ||= []).push(c.id);
      (map[parent.name] ||= []).push(parent.id);
    });
    return map;
  }, [gameCategories]);

  const categoryNameById = useMemo(() => {
    const m: Record<string, string> = {};
    (gameCategories as any[]).forEach((c: any) => { if (c?.id && c?.name) m[c.id] = c.name; });
    return m;
  }, [gameCategories]);

  const availableGrades = ITEM_GRADES;

  catalogFiltersRef.current = {
    search: itemSearch.trim(),
    pendingOnly: pendingFilter,
    rarity: rarityFilter,
    grade: gradeFilter,
    categoryIds: groupFilter ? (groupCategoryIds[groupFilter] ?? null) : null,
  };

  // Toggling a chip is a round trip now, so tag each load and drop the response if a
  // newer one has already been issued — otherwise a slow first request can land after
  // a fast second one and repopulate the list with the filter the user just left.
  const catalogReqRef = useRef(0);

  const loadCatalogPage = async (offset: number) => {
    if (!serverId) return;
    const { search, pendingOnly, rarity, grade, categoryIds } = catalogFiltersRef.current;
    const req = ++catalogReqRef.current;
    setLoadingMore(true);
    try {
      const { items: newItems, total } = await fetchItemsPaginated(
        serverId, ITEMS_PER_PAGE, offset, search || undefined, pendingOnly || undefined, rarity, grade, categoryIds,
      );
      if (catalogReqRef.current !== req) return;
      setCatalogItems(prev => offset === 0 ? newItems : [...prev, ...newItems]);
      setCatalogTotal(total);
      setCatalogLoaded(true);
    } catch (err) {
      console.error("Failed to load catalog items:", err);
    } finally {
      if (catalogReqRef.current === req) setLoadingMore(false);
    }
  };

  // Reload page one on server change and whenever a non-text filter changes
  useEffect(() => {
    if (!configured || !serverId) return;
    setCatalogItems([]);
    setCatalogTotal(0);
    setCatalogLoaded(false);
    loadCatalogPage(0);
  }, [serverId, configured, pendingFilter, rarityFilter, gradeFilter, groupFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  // Debounced server-side search
  useEffect(() => {
    if (!catalogLoaded) return;
    if (itemSearch === prevSearchRef.current) return;
    prevSearchRef.current = itemSearch;
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => { loadCatalogPage(0); }, 300);
    return () => { if (searchTimerRef.current) clearTimeout(searchTimerRef.current); };
  }, [itemSearch]); // eslint-disable-line react-hooks/exhaustive-deps

  // Refresh catalog after mutations
  const refreshCatalog = () => {
    setCatalogItems([]);
    setCatalogTotal(0);
    setCatalogLoaded(false);
    loadCatalogPage(0);
  };

  // Search, pending and rarity are all applied server-side now, so the loaded page
  // is exactly what should be shown.
  const displayItems = catalogItems;

  // Filter chips: the game's configured rarities plus whatever the loaded items
  // actually use. Deriving these from `items` alone left the catalog tab with no
  // chips at all, because that query stays disabled while the catalog is showing.
  const availableRarities = useMemo(() => {
    const set = new Set<string>();
    (gameRarities as any[]).forEach((r: any) => { if (r?.name) set.add(String(r.name).toLowerCase()); });
    items.forEach(i => { if (i.rarity) set.add(i.rarity.toLowerCase()); });
    catalogItems.forEach(i => { if (i.rarity) set.add(i.rarity.toLowerCase()); });
    const known = RARITY_ORDER.filter(r => set.has(r)) as string[];
    const custom = [...set].filter(r => !RARITY_ORDER.includes(r as ItemRarity)).sort();
    return [...known, ...custom];
  }, [gameRarities, items, catalogItems]);

  const formatDate = (d: string) =>
    new Date(d).toLocaleDateString(LOCALE, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

  // ── History search ──
  // Debounced so typing doesn't fire a query per keystroke.
  const [histSearchDebounced, setHistSearchDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setHistSearchDebounced(histSearch.trim()), 300);
    return () => clearTimeout(t);
  }, [histSearch]);

  const isSearching = !!(histSearch.trim() || histRarityFilter);

  // Searching has to hit the server: `distDays` only holds the days the list has
  // scrolled through, so filtering it client-side reports "No matches" for anything
  // older than the last loaded page.
  const { data: searchResults = [], isFetching: searchFetching } = useQuery({
    queryKey: ["distSearch", serverId, histSearchDebounced, histRarityFilter, items.length],
    queryFn: () => {
      const q = histSearchDebounced.toLowerCase();
      // With a rarity filter on, pull every distribution of the matching items and
      // let the text match narrow them below, so the two filters combine.
      const matching = items.filter(i => {
        if (histRarityFilter) return i.rarity?.toLowerCase() === histRarityFilter;
        return !q || i.name.toLowerCase().includes(q);
      });
      return searchDistributions(serverId!, {
        itemIds: matching.map(i => i.id),
        playerQuery: histRarityFilter ? undefined : q || undefined,
      });
    },
    enabled: configured && !!serverId && tab === "history" && isSearching,
  });

  // True while the debounce or the query is still catching up with what was typed.
  const searchPending = isSearching && (histSearch.trim() !== histSearchDebounced || searchFetching);

  // Group distributions by date for history view
  const filteredDistributions = useMemo(() => {
    const source = isSearching ? searchResults : distDays;
    return source.filter(d => {
      if (histSearch || histRarityFilter) {
        const item = itemsById.get(d.item_id);
        if (histSearch) {
          const q = histSearch.toLowerCase();
          if (!item?.name.toLowerCase().includes(q) && !d.player_name.toLowerCase().includes(q)) return false;
        }
        if (histRarityFilter && item?.rarity?.toLowerCase() !== histRarityFilter) return false;
      }
      return true;
    });
  }, [distDays, searchResults, isSearching, histSearch, histRarityFilter, itemsById]);

  const groupedDistributions = useMemo(() => {
    return filteredDistributions.reduce<Record<string, Distribution[]>>((acc, d) => {
      const date = new Date(d.distributed_at).toLocaleDateString(LOCALE, { month: "short", day: "numeric", year: "numeric" });
      if (!acc[date]) acc[date] = [];
      acc[date].push(d);
      return acc;
    }, {});
  }, [filteredDistributions]);

  const groupEntries = Object.entries(groupedDistributions) as [string, Distribution[]][];
  const hasMore = !isSearching && distHasMore;

  const isDataReady = !membersLoading && !guildsLoading && !classesLoading;

  return (
    <div className="w-full max-w-[100%] 2xl:max-w-[1600px] mx-auto px-3 sm:px-4 py-4 sm:py-6 space-y-4">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="flex items-center justify-center w-10 h-10 rounded-xl bg-(--g-18181b) border border-(--g-27272a)">
          <Package className="w-5 h-5 text-(--g-fafafa)" />
        </div>
        <div>
          <h2 className="text-xl font-bold text-(--g-fafafa)">{tr("Inventory")}</h2>
          <p className="text-sm text-(--g-a1a1aa)">{tr("Item catalog & distribution tracking")}</p>
        </div>
      </div>

      {!isDataReady ? (
        <div className="flex flex-col items-center justify-center py-20 space-y-4">
          <div className="relative w-10 h-10">
            <div className="absolute inset-0 rounded-full border-2 border-(--g-27272a)" />
            <div className="absolute inset-0 rounded-full border-2 border-t-(--g-a1a1aa) border-r-transparent border-b-transparent border-l-transparent animate-spin" />
          </div>
          <div className="text-center space-y-1">
            <p className="text-sm text-(--g-a1a1aa) font-medium">{tr("Loading inventory data...")}</p>
            <p className="text-[11px] text-(--g-52525b)">{tr("Fetching members, classes & guild badges")}</p>
          </div>
        </div>
      ) : (
        <>
      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-(--g-27272a) pb-2">
        {visibleTabs.map(t => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-3 py-1.5 rounded-t-md text-xs font-medium transition whitespace-nowrap shrink-0 ${
              tab === t ? "bg-(--g-18181b) text-(--g-fafafa) border border-(--g-27272a) border-b-transparent" : "text-(--g-71717a) hover:text-(--g-d4d4d8)"
            }`}
          >
            {t === "catalog" && <Package className="w-3.5 h-3.5 inline mr-1" />}
            {t === "collections" && <Star className="w-3.5 h-3.5 inline mr-1" />}
            {t === "history" && <History className="w-3.5 h-3.5 inline mr-1" />}
            {t === "analytics" && <BarChart3 className="w-3.5 h-3.5 inline mr-1" />}
            {t === "recipients" && <Users className="w-3.5 h-3.5 inline mr-1" />}
            <span className="capitalize">{tr(t)}</span>
          </button>
        ))}
      </div>

      {/* â”€â”€ Catalog Tab â”€â”€ */}
      {tab === "waitlist" && (
        <WaitlistSection serverId={serverId!} game={catalogGame} isStaff={canManageItems} />
      )}

      {tab === "catalog" && (
        <div className="space-y-4">
          {/* Search + Rarity Filters */}
          <div className="space-y-3">
            <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0">
              {itemSearchOpen ? (
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-(--g-52525b)" />
                  <input
                    ref={itemSearchRef}
                    value={itemSearch}
                    onChange={(e) => setItemSearch(e.target.value)}
                    placeholder={tr("Search items...")}
                    className="w-full pl-9 pr-9 py-2.5 bg-(--g-18181b) border border-(--g-27272a) rounded-xl text-sm text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-52525b) animate-slide-up"
                    autoFocus
                  />
                  {itemSearch && (
                    <button onClick={() => { setItemSearch(""); itemSearchRef.current?.focus(); }} className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-(--g-52525b) hover:text-(--g-a1a1aa)">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ) : (
                <button onClick={() => setItemSearchOpen(true)} className="p-1 rounded text-(--g-71717a) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition" title={tr("Search")}>
                  <Search className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
              {canManageItems && (
                <button
                  onClick={() => {
                    const next = !pendingFilter;
                    // Clearing the search in step with prevSearchRef keeps the debounced
                    // search effect from firing a second, redundant reload.
                    if (next) { setItemSearch(""); prevSearchRef.current = ""; }
                    setPendingFilter(next);
                  }}
                  className={`flex items-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-medium transition border shrink-0 ${pendingFilter ? "bg-amber-500/15 text-amber-400 border-amber-500/30" : "bg-(--g-18181b) border-(--g-27272a) text-(--g-71717a) hover:text-(--g-d4d4d8)"}`}
                >
                  <Clock className="w-3 h-3" />{tr("Pending")}</button>
              )}
              {canManageItems && (
              <button
                onClick={() => setShowCreateItem(true)}
                className="flex items-center gap-2 px-3 py-2.5 bg-(--g-fafafa) hover:bg-(--g-e4e4e7) text-(--g-09090b) rounded-xl text-xs font-medium transition shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{tr("Add Item")}</span>
              </button>
              )}
            </div>
            {(availableGrades.length > 0 || Object.keys(groupCategoryIds).length > 0) && (
              <div className="space-y-1.5">
                {availableGrades.length > 0 && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[10px] text-(--g-52525b) uppercase tracking-wider shrink-0">{tr("Grade")}</span>
                    <button
                      onClick={() => { setGradeFilter(null); setRarityFilter(null); setGroupFilter(null); }}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
                        !gradeFilter && !groupFilter ? "bg-(--g-fafafa) text-(--g-09090b)" : "bg-(--g-27272a) text-(--g-a1a1aa) hover:text-(--g-e4e4e7)"
                      }`}
                    >{tr("All")}</button>
                    {availableGrades.map(g => (
                      <button
                        key={g}
                        onClick={() => setGradeFilter(gradeFilter === g ? null : g)}
                        className="px-2.5 py-1 rounded-md text-[11px] font-medium transition"
                        style={{
                          backgroundColor: gradeFilter === g ? "#3f3f46" : "#27272a",
                          color: gradeFilter === g ? "#fafafa" : "#a1a1aa",
                        }}
                      >
                        {g}
                      </button>
                    ))}
                  </div>
                )}
                {Object.keys(groupCategoryIds).length > 0 && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[10px] text-(--g-52525b) uppercase tracking-wider shrink-0">{tr("Category")}</span>
                    {Object.keys(groupCategoryIds).sort().map(name => (
                      <button
                        key={name}
                        onClick={() => setGroupFilter(groupFilter === name ? null : name)}
                        className="px-2.5 py-1 rounded-md text-[11px] font-medium transition"
                        style={{
                          backgroundColor: groupFilter === name ? "#3f3f46" : "#27272a",
                          color: groupFilter === name ? "#fafafa" : "#a1a1aa",
                        }}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {!catalogLoaded ? (
            <div className="flex justify-center py-12"><Loader2 className="w-6 h-6 text-(--g-71717a) animate-spin" /></div>
          ) : displayItems.length === 0 ? (
            <div className="text-center py-16">
              <Package className="w-10 h-10 text-(--g-27272a) mx-auto mb-3" />
              <p className="text-sm text-(--g-52525b)">
                {itemSearch || rarityFilter ? tr("No items match your filters.") : tr("No items in catalog yet.")}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {displayItems.map(item => {
                const rarityColor = colorMap[item.rarity?.toLowerCase() as ItemRarity] || "#71717a";
                const isCatalog = !item.server_id;
                return (
                <div
                  key={item.id}
                  className="flex items-center gap-3 bg-(--g-18181b) border border-(--g-27272a) rounded-xl px-3 py-2.5 hover:border-(--g-3f3f46) transition-all duration-200 group"
                >
                  {/* Image opens the item properties */}
                  <ItemStatsPopup itemId={item.id} className="shrink-0">
                    <span
                      className="relative w-9 h-9 rounded-lg flex items-center justify-center"
                      style={{ backgroundColor: item.is_rare ? "#d9770615" : "#27272a66" }}
                    >
                      {item.image_url ? (
                        <img src={item.image_url} alt="" className="w-7 h-7 rounded object-cover" />
                      ) : (
                        <Star className="w-4 h-4" style={{ color: item.is_rare ? "#d97706" : "#71717a" }} />
                      )}
                      {(item.dkp_quantity ?? 1) > 1 && (
                        <span
                          className="absolute bottom-0 left-0.5 text-[9px] leading-none font-semibold text-(--g-fafafa) px-0.5 rounded bg-black/75"
                          title={tr("{count} pcs", { count: item.dkp_quantity ?? 1 })}
                        >
                          {item.dkp_quantity}
                        </span>
                      )}
                    </span>
                  </ItemStatsPopup>

                  {/* Name + Rarity */}
                  <div className="min-w-0 flex-1">
                    <p
                      className="text-[13px] font-medium truncate leading-tight"
                      style={{ color: item.is_rare ? "#d97706" : "#d4d4d8" }}
                    >
                      {item.grade && <GradeBadge grade={item.grade} size={14} />}
                      {item.is_rare && <span className="mr-1 text-[11px] tracking-wide">[RARE]</span>}
                      {item.name}
                    </p>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className="text-[11px] font-semibold uppercase tracking-wider"
                        style={{ color: item.grade ? "#a1a1aa" : rarityColor }}
                      >
                        {item.grade || item.rarity}
                      </span>
                      {categoryNameById[item.category_id ?? ""] && (
                        <span className="text-[11px] text-(--g-71717a) truncate">{categoryNameById[item.category_id ?? ""]}</span>
                      )}
                      {!isCatalog && item.created_by_username && (
                        <span className="text-[11px] text-(--g-52525b) truncate">{trj("by {created_by_username}", { created_by_username: item.created_by_username })}</span>
                      )}
                      {item.status?.toLowerCase() === "pending" && (
                        <span className="text-[11px] px-1.5 py-0.5 rounded font-medium bg-amber-500/15 text-amber-400 border border-amber-500/30">{tr("Pending")}</span>
                      )}
                    </div>
                  </div>

                  {/* Put on auction straight from the warehouse; already-listed items show the state */}
                  {canManageItems && item.server_id && (item.is_up_for_bid ? (
                    <span
                      className="p-2 shrink-0 inline-flex items-center gap-1 text-[11px] text-amber-400/90"
                      title={tr("Already on auction")}
                    >
                      <Gavel className="w-4 h-4" />
                      {tr("On auction")}
                    </span>
                  ) : (
                    <button
                      onClick={() => {
                        setAuctionItem(item);
                        setAuctionCost(item.dkp_cost ?? 0);
                        setAuctionQty(1);
                        setAuctionMinutes(dkpConfig?.bid_duration_minutes ?? 30);
                        setAuctionError(null);
                      }}
                      className="p-2 rounded-lg hover:bg-(--g-27272a) text-(--g-a1a1aa) hover:text-amber-400 transition shrink-0"
                      title={tr("Put on auction")}
                    >
                      <Gavel className="w-4 h-4" />
                    </button>
                  ))}
                  {/* Gift button */}
                  {canManageItems && (
                  <button
                    onClick={() => { setDistItemId(item.id); setShowDistribute(true); }}
                    className="p-2 rounded-lg hover:bg-(--g-27272a) text-(--g-a1a1aa) hover:text-(--g-fafafa) transition shrink-0"
                    title={tr("Distribute")}
                  >
                    <Gift className="w-4 h-4" />
                  </button>
                  )}
                  {/* удаление со склада: на самохосте предметы создаются сразу принятыми */}
                  {canManageItems && item.server_id && (
                    <button
                      onClick={() => { setDeleteItemTarget({ id: item.id, name: item.name }); setDeleteItemConfirm(""); }}
                      disabled={deleteItemMutation.isPending}
                      className="p-2 rounded-lg hover:bg-red-900/20 text-(--g-71717a) hover:text-[#f87171] transition shrink-0"
                      title={tr("Delete Item")}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              );})}
              </div>
              {catalogLoaded && displayItems.length > 0 && displayItems.length < catalogTotal && (
                <button onClick={() => loadCatalogPage(catalogItems.length)} disabled={loadingMore} className="w-full py-2.5 text-xs text-(--g-71717a) hover:text-(--g-d4d4d8) bg-(--g-18181b) hover:bg-[#222] border border-(--g-27272a) rounded-xl transition disabled:opacity-50">
                  {loadingMore ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : tr("Load More ({length} of {catalogTotal})", { length: catalogItems.length, catalogTotal })}
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {/* ── Collections Tab ── */}
      {tab === "collections" && (() => {
        const currentCollection = collections.find(c => c.id === selectedCollection);
        const collItemIds = new Set(collItems.map(ci => ci.item_id));

        // Ownership is keyed by member, not by name. Both distributions and manual
        // overrides store the display name as it stood when they were written, so
        // keying on the name splits a renamed player into a ghost row holding all
        // their items and a live row holding none of them.
        const memberById = new Map(members.map(m => [m.id, m]));
        const memberByName = new Map(members.map(m => [m.name.toLowerCase().trim(), m]));
        // Names a player used to go by, recovered from distributions — those rows
        // carry both the name used at the time and the member id it belonged to.
        const memberIdByFormerName = new Map<string, string>();
        allDists.forEach(d => {
          if (d.member_id) memberIdByFormerName.set(d.player_name.toLowerCase().trim(), d.member_id);
        });
        const resolveMember = (name: string, memberId?: string | null) => {
          const key = name.toLowerCase().trim();
          return (memberId ? memberById.get(memberId) : undefined)
            ?? memberByName.get(key)
            ?? memberById.get(memberIdByFormerName.get(key) ?? "");
        };

        type OwnerRow = { key: string; name: string; memberId: string | null; distributed: Set<string>; manual: Set<string> };
        const ownedMap = new Map<string, OwnerRow>();
        const ownershipFor = (name: string, memberId?: string | null) => {
          const member = resolveMember(name, memberId);
          // Players with no member row keep a name key — that is how they display.
          const key = member ? member.id : `name:${name.toLowerCase().trim()}`;
          let row = ownedMap.get(key);
          if (!row) {
            row = { key, name: member?.name ?? name, memberId: member?.id ?? null, distributed: new Set(), manual: new Set() };
            ownedMap.set(key, row);
          }
          return row;
        };
        allDists.forEach(d => { ownershipFor(d.player_name, d.member_id).distributed.add(d.item_id); });
        manualOwned.forEach(m => {
          const row = ownershipFor(m.player_name, m.member_id);
          if (m.owned) row.manual.add(m.item_id);
          else row.distributed.delete(m.item_id);
        });

        const collItemsWithData = collItems.map(ci => {
          const item = itemsById.get(ci.item_id);
          return { ...ci, item };
        });

        const playersWithOwnership = (() => {
          const list = Array.from(ownedMap.values());
          // Include all members even if they have no distributions yet (so they appear for manual assignment).
          // Keying on the member id makes this exact — matching on name let two rows
          // whose names differed only in case both through.
          for (const m of members) {
            if (!ownedMap.has(m.id)) {
              list.push({ key: m.id, name: m.name, memberId: m.id, distributed: new Set<string>(), manual: new Set<string>() });
            }
          }
          return list.sort((a, b) => {
            if (matrixSort === "cp-desc" || matrixSort === "cp-asc") {
              const getCp = (p: OwnerRow) => (p.memberId ? memberById.get(p.memberId)?.combat_power ?? 0 : 0);
              const aCp = getCp(a);
              const bCp = getCp(b);
              if (aCp !== bCp) return matrixSort === "cp-desc" ? bCp - aCp : aCp - bCp;
              return a.name.localeCompare(b.name);
            }
            if (matrixSort === "owned-desc") return (b.distributed.size + b.manual.size) - (a.distributed.size + a.manual.size);
            if (matrixSort === "owned-asc") return (a.distributed.size + a.manual.size) - (b.distributed.size + b.manual.size);
            return a.name.localeCompare(b.name);
          });
        })();

        // Collection LIST mode
        if (collectionMode === "list") return (
          <div className="space-y-6">
            {showCreateCollection && (
              <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-4 space-y-3">
                <h4 className="text-xs font-semibold text-(--g-fafafa)">{tr("New Collection")}</h4>
                <div className="flex items-center gap-2">
                  <input
                    value={newCollectionName}
                    onChange={e => setNewCollectionName(e.target.value)}
                    placeholder={tr("Collection name (e.g., Mounts)")}
                    className="flex-1 px-3 py-2 bg-(--g-09090b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-3f3f46)"
                    autoFocus
                    onKeyDown={e => {
                      if (e.key === "Enter" && newCollectionName.trim()) {
                        createCollection(serverId!, newCollectionName.trim(), currentServer?.owner_id)
                          .then(() => { queryClient.invalidateQueries({ queryKey: ["collections", serverId] }); setShowCreateCollection(false); setNewCollectionName(""); toast("success", tr("Collection created!")); })
                          .catch(() => toast("error", tr("Failed to create collection")));
                      }
                    }}
                  />
                  <button
                    onClick={() => {
                      if (!newCollectionName.trim()) return;
                      createCollection(serverId!, newCollectionName.trim(), currentServer?.owner_id)
                        .then(() => { queryClient.invalidateQueries({ queryKey: ["collections", serverId] }); setShowCreateCollection(false); setNewCollectionName(""); toast("success", tr("Collection created!")); })
                        .catch(() => toast("error", tr("Failed to create collection")));
                    }}
                    className="px-3 py-2 rounded-lg text-xs font-medium bg-(--g-fafafa) text-(--g-09090b) hover:bg-(--g-e4e4e7) transition"
                  >{tr("Create")}</button>
                  <button onClick={() => { setShowCreateCollection(false); setNewCollectionName(""); }} className="px-3 py-2 rounded-lg text-xs font-medium bg-(--g-27272a) text-(--g-d4d4d8) hover:bg-(--g-3f3f46) transition">{tr("Cancel")}</button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-(--g-fafafa) flex items-center gap-2">
                <Star className="w-4 h-4 text-[#f59e0b]" />{tr("Item Collections")}</h3>
              {canManageItems && (
              <button
                onClick={() => setShowCreateCollection(true)}
                className="flex items-center gap-2 px-3 py-2.5 bg-(--g-fafafa) hover:bg-(--g-e4e4e7) text-(--g-09090b) rounded-xl text-xs font-medium transition"
              >
                <Plus className="w-3.5 h-3.5" />{tr("New Collection")}</button>
              )}
            </div>

            {collectionsLoading ? (
              <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 text-(--g-71717a) animate-spin" /></div>
            ) : collections.length === 0 ? (
              <p className="text-sm text-(--g-71717a) text-center py-8">{tr("No collections yet. Create one to get started.")}</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {collections.map(c => {
                  // Compute summary from all collection items
                  const collectionItemIds = new Set<string>();
                  allCollItems.forEach(ci => { if (ci.collection_id === c.id) collectionItemIds.add(ci.item_id); });
                  const previewItems = items.filter(i => collectionItemIds.has(i.id)).slice(0, 4);
                  const totalItems = collectionItemIds.size;

                  // Count owned players (if distribution data is available)
                  const ownedPlayers = new Set<string>();
                  allDists.forEach(d => { if (collectionItemIds.has(d.item_id)) ownedPlayers.add(d.player_name); });
                  manualOwned.forEach(m => { if (m.owned && collectionItemIds.has(m.item_id)) ownedPlayers.add(m.player_name); });
                  const playerCount = allDists.length > 0 || manualOwned.length > 0 ? ownedPlayers.size : null;

                  return (
                  <div key={c.id} className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl overflow-hidden hover:border-(--g-3f3f46) hover:bg-(--g-1c1c20) transition-all duration-200 group">
                    {/* Header */}
                    <button onClick={() => { setSelectedCollection(c.id); setCollectionMode(canManageItems ? "view" : "matrix"); }} className="w-full text-left p-5 pb-3">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center shrink-0 group-hover:bg-amber-500/15 transition-colors">
                          <Star className="w-5 h-5 text-amber-400" />
                        </div>
                        <div>
                          <h4 className="text-sm font-semibold text-(--g-fafafa) leading-tight">{c.name}</h4>
                          <p className="text-[11px] text-(--g-52525b) mt-0.5">{trj("{totalItems} item{v1}{v2}", { totalItems, v1: totalItems !== 1 ? "s" : "", v2: playerCount != null ? tr(" · {playerCount} player{v1}", { playerCount, v1: playerCount !== 1 ? "s" : "" }) : "" })}</p>
                        </div>
                      </div>
                      {/* Item previews */}
                      {previewItems.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mt-3">
                          {previewItems.map(item => {
                            const rc = item.rarity ? colorMap[item.rarity.toLowerCase() as ItemRarity] : "#a1a1aa";
                            return (
                              <span key={item.id} className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-lg border bg-(--g-09090b)" style={{ color: rc, borderColor: rc + "20" }}>
                                {item.image_url && <img src={item.image_url} alt="" className="w-3.5 h-3.5 rounded object-cover" />}
                                <span className="truncate max-w-[100px]">{item.name}</span>
                              </span>
                            );
                          })}
                          {totalItems > 4 && (
                            <span className="inline-flex items-center text-[11px] font-medium px-2 py-1 rounded-lg border border-(--g-27272a) bg-(--g-09090b) text-(--g-52525b)">{trj("+{v1} more", { v1: totalItems - 4 })}</span>
                          )}
                        </div>
                      )}
                    </button>
                    {/* Action bar */}
                    <div className="flex items-center border-t border-(--g-27272a) divide-x divide-(--g-27272a)">
                      {canManageItems && (
                      <button
                        onClick={(e) => { e.stopPropagation(); setSelectedCollection(c.id); setCollectionMode("view"); }}
                        className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 text-[11px] font-medium text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:bg-(--g-27272a)/50 transition-colors"
                      >
                        <Eye className="w-3.5 h-3.5" />{tr("Items")}</button>
                      )}
                      <button
                        onClick={(e) => { e.stopPropagation(); setSelectedCollection(c.id); setCollectionMode("matrix"); }}
                        className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 text-[11px] font-medium text-(--g-a1a1aa) hover:text-(--g-fafafa) hover:bg-(--g-27272a)/50 transition-colors"
                      >
                        <BarChart3 className="w-3.5 h-3.5" />{tr("Matrix")}</button>
                      {canManageItems && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteCollectionTarget({ id: c.id, name: c.name });
                        }}
                        className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 text-[11px] font-medium text-(--g-52525b) hover:text-[#f87171] hover:bg-[#f87171]/5 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />{tr("Delete")}</button>
                      )}
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        );

        // Collection VIEW mode (manage items)
        if (collectionMode === "view" && selectedCollection) {
          // Show all items, mark already-added ones
          const allItems = items;

          // Build category tree from gameCategories
          const topCategories = (gameCategories as any[]).filter((c: any) => !c.parent_id);
          const subCategories = (gameCategories as any[]).filter((c: any) => c.parent_id);

          // Collect available rarities from unfiltered items
          const collRarities = [...new Set(allItems.map(i => i.rarity?.toLowerCase()).filter(Boolean))] as string[];

          // Apply filters
          let filtered = allItems;
          if (collectionItemSearch)
            filtered = filtered.filter(i => i.name.toLowerCase().includes(collectionItemSearch.toLowerCase()));
          if (collCatFilter) {
            filtered = filtered.filter(i => {
              const catId = (i as any).category_id;
              if (!catId) return false;
              const cat = (gameCategories as any[]).find((c: any) => c.id === catId);
              return cat?.parent_id === collCatFilter || cat?.id === collCatFilter;
            });
          }
          if (collRarityFilter)
            filtered = filtered.filter(i => i.rarity?.toLowerCase() === collRarityFilter);
          const filteredAvailable = filtered;

          return (
            <div className="space-y-6">
              <div className="flex items-center gap-3">
                <button onClick={() => { setCollectionMode("list"); setSelectedCollection(null); setCollectionItemSearch(""); setCollCatFilter(""); setCollRarityFilter(""); }} className="p-1 text-(--g-a1a1aa) hover:text-(--g-fafafa) transition"><ArrowLeft className="w-4 h-4" /></button>
                <div>
                  <h3 className="text-sm font-semibold text-(--g-fafafa)">{currentCollection?.name}</h3>
                  <p className="text-[11px] text-(--g-52525b)">{trj("{length} item{v1} in collection", { length: collItems.length, v1: collItems.length !== 1 ? "s" : "" })}</p>
                </div>
                <div className="flex-1" />
                <button
                  onClick={() => setCollectionMode("matrix")}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-(--g-27272a) text-(--g-d4d4d8) hover:bg-(--g-3f3f46) transition"
                ><BarChart3 className="w-3 h-3" />{tr("View Matrix")}</button>
              </div>

              {/* Items already in collection */}
              <div>
                <h4 className="text-xs font-semibold text-(--g-d4d4d8) mb-2">{trj("Collection Items ({length})", { length: collItemsWithData.length })}</h4>
                {collItemsWithData.length === 0 ? (
                  <p className="text-xs text-(--g-52525b) py-4">{tr("No items in this collection yet.")}</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {collItemsWithData
                      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
                      .map((ci, idx, arr) => {
                      const rc = ci.item?.rarity ? colorMap[ci.item.rarity.toLowerCase() as ItemRarity] : "#a1a1aa";
                      const isFirst = idx === 0;
                      const isLast = idx === arr.length - 1;
                      return (
                        <span key={ci.id} className="inline-flex items-center gap-1 text-[11px] font-medium rounded-lg border border-(--g-27272a) bg-(--g-18181b) overflow-hidden" style={{ color: rc, borderColor: rc + "30" }}>
                          {/* Reorder buttons */}
                          <span className="flex flex-col border-r border-(--g-27272a)">
                            <button
                              onClick={async () => {
                                const prev = arr[idx - 1];
                                if (!prev) return;
                                const ciOrder = ci.sort_order ?? idx;
                                const prevOrder = prev.sort_order ?? idx - 1;
                                // Use a temp high value to avoid unique constraint issues
                                const TEMP = 999999;
                                await reorderCollectionItem(selectedCollection!, ci.item_id, TEMP);
                                await reorderCollectionItem(selectedCollection!, prev.item_id, ciOrder);
                                await reorderCollectionItem(selectedCollection!, ci.item_id, prevOrder);
                                invalidateCollectionItems();
                              }}
                              disabled={isFirst}
                              className="px-1 py-1 text-(--g-52525b) hover:text-(--g-d4d4d8) disabled:opacity-30 disabled:cursor-default transition"
                              title={tr("Move up")}
                            ><ChevronUp className="w-3 h-3" /></button>
                            <button
                              onClick={async () => {
                                const next = arr[idx + 1];
                                if (!next) return;
                                const ciOrder = ci.sort_order ?? idx;
                                const nextOrder = next.sort_order ?? idx + 1;
                                const TEMP = 999999;
                                await reorderCollectionItem(selectedCollection!, ci.item_id, TEMP);
                                await reorderCollectionItem(selectedCollection!, next.item_id, ciOrder);
                                await reorderCollectionItem(selectedCollection!, ci.item_id, nextOrder);
                                invalidateCollectionItems();
                              }}
                              disabled={isLast}
                              className="px-1 py-1 text-(--g-52525b) hover:text-(--g-d4d4d8) disabled:opacity-30 disabled:cursor-default transition border-t border-(--g-27272a)"
                              title={tr("Move down")}
                            ><ChevronDown className="w-3 h-3" /></button>
                          </span>
                          <span className="flex items-center gap-2 px-2.5 py-1.5">
                            {ci.item?.image_url && <img src={ci.item.image_url} alt="" className="w-5 h-5 rounded object-cover" />}
                            {ci.item?.name ?? tr("Unknown")}
                          </span>
                          <button
                            onClick={() => {
                              const collName = collections.find(c => c.id === selectedCollection)?.name;
                              removeItemFromCollection(selectedCollection!, ci.item_id, serverId!, ci.item?.name, collName)
                                .then(() => invalidateCollectionItems());
                            }}
                            className="pr-2 text-(--g-71717a) hover:text-[#f87171]"
                          ><X className="w-3 h-3" /></button>
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Available items to add */}
              <div>
                <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
                  <h4 className="text-xs font-semibold text-(--g-d4d4d8)">{tr("Catalog Items")}</h4>
                  <div className="flex items-center gap-2 flex-wrap">
                    {/* Category filter */}
                    <select
                      value={collCatFilter}
                      onChange={e => setCollCatFilter(e.target.value)}
                      className="text-[11px] bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-(--g-fafafa) px-2.5 py-1.5 focus:outline-none focus:border-(--g-3f3f46)"
                    >
                      <option value="">{tr("All Categories")}</option>
                      {topCategories.map((tc: any) => (
                        <optgroup key={tc.id} label={tc.name}>
                          <option value={tc.id}>{trj("{name} (all)", { name: tc.name })}</option>
                          {subCategories.filter((sc: any) => sc.parent_id === tc.id).map((sc: any) => (
                            <option key={sc.id} value={sc.id}>  {sc.name}</option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    {/* Rarity filter */}
                    <select
                      value={collRarityFilter}
                      onChange={e => setCollRarityFilter(e.target.value)}
                      className="text-[11px] bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-(--g-fafafa) px-2.5 py-1.5 focus:outline-none focus:border-(--g-3f3f46)"
                    >
                      <option value="">{tr("All Rarities")}</option>
                      {RARITY_ORDER.filter(r => collRarities.includes(r)).map(r => (
                        <option key={r} value={r} className="capitalize">{r}</option>
                      ))}
                    </select>
                    {collectionItemSearchOpen ? (
                      <div className="relative">
                        <Search className="w-3 h-3 text-(--g-52525b) absolute left-2 top-1/2 -translate-y-1/2" />
                        <input
                          ref={collectionItemSearchRef}
                          value={collectionItemSearch}
                          onChange={e => setCollectionItemSearch(e.target.value)}
                          placeholder={tr("Search name...")}
                          className="w-36 pl-6 pr-6 py-1 text-[11px] bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-3f3f46) animate-slide-up"
                          autoFocus
                        />
                        {collectionItemSearch && (
                          <button onClick={() => { setCollectionItemSearch(""); collectionItemSearchRef.current?.focus(); }} className="absolute right-1 top-1/2 -translate-y-1/2 text-(--g-52525b) hover:text-(--g-a1a1aa)">
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    ) : (
                      <button onClick={() => setCollectionItemSearchOpen(true)} className="p-1 rounded text-(--g-71717a) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition shrink-0" title={tr("Search")}>
                        <Search className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {filteredAvailable.slice(0, 50).map(item => {
                    const rc = item.rarity ? colorMap[item.rarity.toLowerCase() as ItemRarity] : "#a1a1aa";
                    const isAlreadyAdded = collItemIds.has(item.id);
                    return (
                      <button
                        key={item.id}
                        onClick={() => {
                          if (isAlreadyAdded) return;
                          const collName = collections.find(c => c.id === selectedCollection)?.name;
                          addItemToCollection(selectedCollection!, item.id, serverId!, item.name, collName)
                            .then(() => { invalidateCollectionItems(); toast("success", tr("Added {name}", { name: item.name })); })
                            .catch(() => toast("error", tr("Failed to add item")));
                        }}
                        disabled={isAlreadyAdded}
                        className={`inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1.5 rounded-lg border transition text-left ${isAlreadyAdded ? "border-emerald-500/20 bg-emerald-500/5 text-emerald-400/50 cursor-default" : "border-(--g-27272a) bg-(--g-18181b) hover:border-(--g-3f3f46) cursor-pointer"}`}
                        style={{ color: isAlreadyAdded ? undefined : rc }}
                        title={isAlreadyAdded ? tr("{name} — already in collection", { name: item.name }) : item.name}
                      >
                        {isAlreadyAdded ? <Check className="w-3 h-3 shrink-0" /> : <Plus className="w-3 h-3 shrink-0" />}
                        <span className="truncate max-w-[150px]">{item.name}</span>
                      </button>
                    );
                  })}
                  {filteredAvailable.length === 0 && <p className="text-xs text-(--g-52525b) py-2 w-full">{tr("No matching items.")}</p>}
                </div>
              </div>
            </div>
          );
        }

        // Collection MATRIX mode
        if (collectionMode === "matrix" && selectedCollection) {
          const matrixItems = collItemsWithData.filter(ci => ci.item);

          // Filter players by guild + search
          const filteredPlayers = (() => {
            let list = playersWithOwnership;
            if (matrixGuildFilter) {
              list = list.filter(p => {
                const m = p.memberId ? memberById.get(p.memberId) : undefined;
                if (!m?.guild_id) return false;
                const g = guilds.find(g => g.id === m.guild_id);
                return g?.name === matrixGuildFilter;
              });
            }
            if (matrixPlayerSearch.trim()) {
              const q = matrixPlayerSearch.toLowerCase();
              list = list.filter(p => p.name.toLowerCase().includes(q));
            }
            return list;
          })();

          // Apply item sort (click item header to sort owners first)
          const sortedPlayers = matrixItemSort
            ? [...filteredPlayers].sort((a, b) => {
                const aHas = a.distributed.has(matrixItemSort) || a.manual.has(matrixItemSort);
                const bHas = b.distributed.has(matrixItemSort) || b.manual.has(matrixItemSort);
                if (aHas === bHas) return 0;
                return matrixItemSortDir === "has" ? (aHas ? -1 : 1) : (aHas ? 1 : -1);
              })
            : filteredPlayers;

          // Build guild list
          const guildNames = [...new Set(members.map(m => {
            const g = m.guild_id ? guilds.find(g => g.id === m.guild_id) : null;
            return g?.name ?? "";
          }).filter(Boolean))].sort();

          return (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                <button onClick={() => { setCollectionMode(canManageItems ? "view" : "list"); if (!canManageItems) setSelectedCollection(null); }} className="p-1 text-(--g-a1a1aa) hover:text-(--g-fafafa) transition"><ArrowLeft className="w-4 h-4" /></button>
                <div>
                  <h3 className="text-sm font-semibold text-(--g-fafafa)">{trj("{name} — Ownership", { name: currentCollection?.name })}</h3>
                  <p className="text-[11px] text-(--g-52525b)">{trj("{length} / {length2} players · {length3} items", { length: sortedPlayers.length, length2: playersWithOwnership.length, length3: matrixItems.length })}</p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <select
                    value={matrixGuildFilter}
                    onChange={e => {
                      const val = e.target.value;
                      setMatrixGuildFilter(val);
                      try { localStorage.setItem("raidscout-matrix-guild", val); } catch {}
                    }}
                    className="text-[11px] bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-(--g-fafafa) px-2.5 py-1.5 focus:outline-none focus:border-(--g-3f3f46)"
                  >
                    <option value="">{tr("All Guilds")}</option>
                    {guildNames.map(g => (
                      <option key={g} value={g}>{g}</option>
                    ))}
                  </select>
                  <div className="flex items-center gap-2 text-[11px] flex-wrap">
                    <span className="flex items-center gap-1"><span className="w-3 h-3 rounded border border-emerald-500/20 bg-emerald-500/10 shrink-0" />{" "}{tr("Distributed")}</span>
                    <span className="flex items-center gap-1"><span className="w-3 h-3 rounded border border-amber-500/20 bg-amber-500/10 shrink-0" />{" "}{tr("Manual")}</span>
                    <span className="text-(--g-52525b) hidden sm:inline">{tr("Click cells to toggle")}</span>
                  </div>
                </div>
                {matrixPlayerSearchOpen ? (
                  <div className="relative sm:ml-auto">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-(--g-52525b)" />
                    <input
                      ref={matrixPlayerSearchRef}
                      type="text"
                      value={matrixPlayerSearch}
                      onChange={(e) => setMatrixPlayerSearch(e.target.value)}
                      placeholder={tr("Search player…")}
                      className="w-36 sm:w-48 pl-9 pr-9 py-1.5 sm:py-2 text-xs sm:text-sm bg-(--g-18181b) border border-(--g-27272a) rounded-xl text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-52525b) animate-slide-up"
                      autoFocus
                    />
                    {matrixPlayerSearch && (
                      <button onClick={() => { setMatrixPlayerSearch(""); matrixPlayerSearchRef.current?.focus(); }} className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-(--g-52525b) hover:text-(--g-a1a1aa)">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ) : (
                  <button onClick={() => setMatrixPlayerSearchOpen(true)} className="sm:ml-auto p-1 rounded text-(--g-71717a) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition shrink-0" title={tr("Search")}>
                    <Search className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {matrixItems.length === 0 ? (
                <p className="text-sm text-(--g-52525b) text-center py-8">{tr("Add items to this collection first.")}</p>
              ) : (
                <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl overflow-auto max-h-[calc(100vh-220px)]">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-(--g-27272a) bg-(--g-18181b)">
                          <th className="sticky left-0 top-0 z-20 bg-(--g-18181b) text-left px-4 py-2.5 text-[11px] text-(--g-71717a) uppercase tracking-wider font-medium min-w-[160px]">
                            <div className="flex items-center gap-3">
                              <button
                                onClick={() => setMatrixSort(ms => ms === "name" ? "owned-desc" : ms === "owned-desc" ? "owned-asc" : ms === "owned-asc" ? "cp-desc" : ms === "cp-desc" ? "cp-asc" : "name")}
                                className="flex items-center gap-1 hover:text-(--g-d4d4d8) transition"
                              >{tr("Player")}{matrixSort === "name" ? <ChevronUp className="w-3 h-3 opacity-30" /> : matrixSort === "owned-desc" ? <ChevronDown className="w-3 h-3" /> : matrixSort === "owned-asc" ? <ChevronUp className="w-3 h-3" /> : matrixSort === "cp-desc" ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
                              </button>
                              {!SELF_HOSTED && (<>
                              <span className="w-px h-3 bg-(--g-27272a)" />
                              <button
                                onClick={() => setMatrixSort(ms => ms === "cp-desc" ? "cp-asc" : ms === "cp-asc" ? "name" : "cp-desc")}
                                className="flex items-center gap-1 hover:text-(--g-d4d4d8) transition"
                              >{tr("CP")}{matrixSort === "cp-desc" ? <ChevronDown className="w-3 h-3" /> : matrixSort === "cp-asc" ? <ChevronUp className="w-3 h-3" /> : <ChevronUp className="w-3 h-3 opacity-30" />}
                              </button>
                              </>)}
                            </div>
                          </th>
                          {matrixItems.map(ci => (
                            <th key={ci.item_id} className="sticky top-0 bg-(--g-18181b) px-3 py-2.5 text-center text-[11px] text-(--g-71717a) uppercase tracking-wider font-medium min-w-[80px]">
                              <button
                                onClick={() => {
                                  if (matrixItemSort === ci.item_id) {
                                    if (matrixItemSortDir === "has") setMatrixItemSortDir("missing");
                                    else setMatrixItemSort(null);
                                  } else {
                                    setMatrixItemSort(ci.item_id);
                                    setMatrixItemSortDir("has");
                                  }
                                }}
                                className={`flex flex-col items-center gap-1 hover:text-(--g-d4d4d8) transition ${matrixItemSort === ci.item_id ? "text-(--g-fafafa)" : ""}`}
                              >
                                {ci.item?.image_url && <img src={ci.item.image_url} alt="" className="w-5 h-5 rounded object-cover" />}
                                <span className="truncate max-w-[70px] flex items-center gap-0.5" style={{ color: ci.item?.rarity ? colorMap[ci.item.rarity.toLowerCase() as ItemRarity] : undefined }}>
                                  {ci.item?.name ?? "?"}
                                  {matrixItemSort === ci.item_id && (
                                    matrixItemSortDir === "has" ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />
                                  )}
                                </span>
                              </button>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {sortedPlayers.length === 0 ? (
                          <tr><td colSpan={matrixItems.length + 1} className="text-center py-8 text-(--g-52525b)">{tr("No players in this guild.")}</td></tr>
                        ) : (
                          sortedPlayers.map((p, i) => {
                            return (
                            <tr key={p.key} className="border-b border-(--g-27272a)/50 hover:bg-(--g-09090b)/30 transition group">
                              <td className="sticky left-0 z-10 bg-(--g-18181b) group-hover:bg-(--g-09090b)/30 px-4 py-2.5 font-medium text-xs transition-colors">
                                <span className="flex items-center gap-2">
                                  <span className="text-[11px] text-(--g-52525b) tabular-nums w-5 text-right shrink-0">{i + 1}</span>
                                  <span className="text-(--g-fafafa)">{p.name}</span>
                                  {(() => {
                                    const m = p.memberId ? memberById.get(p.memberId) : undefined;
                                    const g = m?.guild_id ? guilds.find(g => g.id === m.guild_id) : null;
                                    const hasCp = !SELF_HOSTED && (m?.combat_power ?? null) != null; // no combat power on a self-hosted site
                                    if (!g && !hasCp) return null;
                                    return (
                                      <>
                                        {g && (() => { const c = guildColor(g.name); return (
                                          <span className={`flex items-center gap-0.5 text-[11px] font-medium px-1 py-0.5 rounded border shrink-0 ${c.bg} ${c.text} ${c.border}`}>
                                            <Shield className="w-2 h-2" />
                                            {g.name}
                                          </span>
                                        ); })()}
                                        {hasCp && (
                                          <span className="text-[11px] text-(--g-71717a) tabular-nums shrink-0 font-mono">{m!.combat_power!.toLocaleString()}</span>
                                        )}
                                      </>
                                    );
                                  })()}
                                  {/* Only for rows that are still members — a distribution
                                      needs a real member id to attach to. */}
                                  {canManageItems && p.memberId && (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setMatrixDistributePlayer({ name: p.name, memberId: p.memberId! });
                                      setMatrixDistributeSearch("");
                                    }}
                                    className="ml-auto p-0.5 rounded text-(--g-52525b) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition opacity-0 group-hover:opacity-100"
                                    title={tr("Distribute item")}
                                  >
                                    <Plus className="w-3 h-3" />
                                  </button>
                                  )}
                                </span>
                              </td>
                              {matrixItems.map(ci => {
                                const isDistributed = p.distributed.has(ci.item_id);
                                const isManual = p.manual.has(ci.item_id);
                                const isOwned = isDistributed || isManual;
                                return (
                                <td key={ci.item_id} className="px-3 py-2.5 text-center">
                                  <button
                                    onClick={canManageItems ? async () => {
                                      const collName = collections.find(c => c.id === selectedCollection)?.name;
                                      const target = { memberId: p.memberId, playerName: p.name };
                                      const audit = { serverId: serverId!, itemName: ci.item?.name, collectionName: collName };
                                      if (isManual) {
                                        await removeManualOwnership(selectedCollection!, ci.item_id, target, audit);
                                      } else if (isDistributed) {
                                        await setManualOwnership(selectedCollection!, ci.item_id, target, false, audit);
                                      } else {
                                        await setManualOwnership(selectedCollection!, ci.item_id, target, true, audit);
                                      }
                                      queryClient.invalidateQueries({ queryKey: ["manualOwnership", selectedCollection] });
                                    } : undefined}
                                    className={`text-[11px] font-medium px-1.5 py-0.5 rounded border transition ${canManageItems ? "cursor-pointer" : "cursor-default"} ${isManual ? "text-amber-400 bg-amber-500/10 border-amber-500/20 hover:bg-amber-500/20" : isDistributed ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/20 hover:bg-emerald-500/20" : "text-(--g-3f3f46) hover:text-(--g-a1a1aa) border-transparent hover:border-(--g-3f3f46)"}`}
                                    title={isManual ? tr("Manual ✓ — click to remove") : isDistributed ? tr("Distributed ✓ — click to mark not owned") : tr("Not owned — click to mark owned")}
                                  >
                                    {isManual ? tr("✎ Owned") : isDistributed ? tr("✓ Owned") : "—"}
                                  </button>
                                </td>
                                );
                              })}
                            </tr>
                          )})
                        )}
                      </tbody>
                    </table>
                </div>
              )}
            </div>
          );
        }

        return null;
      })()}

      {/* ── History Tab ── */}
      {tab === "history" && (
        <div className="space-y-6">
          {/* Search + Rarity Filters */}
          <div className="space-y-3">
            {histSearchOpen ? (
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-(--g-52525b)" />
                <input
                  ref={histSearchRef}
                  value={histSearch}
                  onChange={(e) => setHistSearch(e.target.value)}
                  placeholder={tr("Search by item or player name...")}
                  className="w-full pl-9 pr-9 py-2 sm:py-2.5 bg-(--g-18181b) border border-(--g-27272a) rounded-xl text-xs sm:text-sm text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-52525b) animate-slide-up"
                  autoFocus
                />
                {histSearch && (
                  <button onClick={() => { setHistSearch(""); histSearchRef.current?.focus(); }} className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-(--g-52525b) hover:text-(--g-a1a1aa)">
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ) : (
              <button onClick={() => setHistSearchOpen(true)} className="p-1 rounded text-(--g-71717a) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition shrink-0" title={tr("Search")}>
                <Search className="w-3.5 h-3.5" />
              </button>
            )}
            {availableRarities.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => setHistRarityFilter(null)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
                    !histRarityFilter ? "bg-(--g-fafafa) text-(--g-09090b)" : "bg-(--g-27272a) text-(--g-a1a1aa) hover:text-(--g-e4e4e7)"
                  }`}
                >{tr("All")}</button>
                {availableRarities.map(r => {
                  const color = colorMap[r as ItemRarity] || "#71717a";
                  return (
                    <button
                      key={r}
                      onClick={() => setHistRarityFilter(histRarityFilter === r ? null : r)}
                      className="px-2.5 py-1 rounded-md text-[11px] font-medium capitalize transition"
                      style={{
                        backgroundColor: histRarityFilter === r ? `${color}20` : "#27272a",
                        color: histRarityFilter === r ? color : "#a1a1aa",
                        border: `1px solid ${histRarityFilter === r ? `${color}40` : "transparent"}`,
                      }}
                    >
                      {r}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="space-y-4">
          {distLoading || searchPending ? (
            <div className="flex justify-center py-12"><Loader2 className="w-6 h-6 text-(--g-71717a) animate-spin" /></div>
          ) : groupEntries.length === 0 ? (
            <div className="text-center py-16">
              <History className="w-12 h-12 text-(--g-27272a) mx-auto mb-3" />
              <p className="text-sm text-(--g-52525b)">{histSearch || histRarityFilter ? tr("No matches.") : tr("No distributions yet.")}</p>
              <p className="text-xs text-(--g-3f3f46) mt-1">{tr("Items given to players will appear here.")}</p>
            </div>
          ) : (
            <>
            {groupEntries.map(([date, dists]) => (
              <div key={date}>
                <div className="flex items-center gap-3 mb-3">
                  <div className="h-px flex-1 bg-(--g-27272a)" />
                  <span className="text-[11px] text-(--g-52525b) font-medium uppercase tracking-wider shrink-0">{date}</span>
                  <span className="text-[11px] text-(--g-3f3f46)">{trj("{length} distribution{v1}", { length: dists.length, v1: dists.length !== 1 ? "s" : "" })}</span>
                  <div className="h-px flex-1 bg-(--g-27272a)" />
                </div>
                <div className="space-y-1.5">
                  {dists.map(d => {
                    const item = itemsById.get(d.item_id);
                    const rc = item ? colorMap[item.rarity?.toLowerCase() as ItemRarity] || "#a1a1aa" : "#71717a";
                    return (
                      <div key={d.id} className="bg-(--g-18181b) border border-(--g-27272a) rounded-lg px-3 py-2.5 flex items-center gap-3 group hover:border-(--g-3f3f46) transition-all">
                        {/* Item thumbnail */}
                        <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0" style={{ backgroundColor: `${rc}18` }}>
                          {item?.image_url ? (
                            <img src={item.image_url} alt="" className="w-7 h-7 rounded object-cover" />
                          ) : (
                            <Gift className="w-4 h-4" style={{ color: rc }} />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-medium truncate" style={{ color: rc }}>{item?.name ?? tr("Unknown Item")}</p>
                            <span className="text-[11px] text-(--g-52525b) font-mono shrink-0">{trj("x{quantity}", { quantity: d.quantity })}</span>
                          </div>
                          <div className="flex items-center gap-2 mt-0.5">
                            <span className="text-[11px] text-(--g-71717a)">→</span>
                            {(() => {
                              const m = members.find(m => m.id === d.member_id || m.name.toLowerCase().trim() === d.player_name.toLowerCase().trim());
                              const cc = (m?.class && classColors[m.class?.toLowerCase().trim() ?? ""]) || "#a1a1aa";
                              const ci = m?.class && classIcons[m.class?.toLowerCase().trim() ?? ""];
                              return (
                                <span className="text-[11px] font-medium flex items-center gap-1 text-(--g-fafafa)">
                                  {ci && getClassIcon(ci) && (() => { const CIcon = getClassIcon(ci)!; return <CIcon className="w-3 h-3" style={{ color: cc }} />; })()}
                                  {d.player_name}
                                </span>
                              );
                            })()}
                            {d.reason && (
                              <span className="text-[11px] text-(--g-52525b) truncate">{"\u00B7"} {d.reason}</span>
                            )}
                          </div>
                        </div>
                        {!isViewer && canManageItems && (
                        <button
                          onClick={() => { setDeleteConfirm({ distId: d.id, itemId: d.item_id, auctionId: d.auction_id ?? null, itemName: item?.name ?? "Unknown" }); setDeleteConfirmName(""); }}
                          className="opacity-0 group-hover:opacity-100 p-1.5 rounded-lg text-(--g-52525b) hover:text-red-400 hover:bg-red-400/10 transition-all shrink-0"
                          title={tr("Delete distribution")}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          {hasMore && !histSearch && (
            <Sentinel onVisible={handleLoadMoreDist} loading={distLoadingMore} />
          )}
          </>
        )}
        </div>
        </div>
      )}

      {/* ── Recipients Tab ── */}
      {tab === "recipients" && (() => {
        if (distLoading || itemsLoading || membersLoading) {
          return <div className="flex justify-center py-16"><Loader2 className="w-6 h-6 text-(--g-a1a1aa) animate-spin" /><span className="ml-3 text-sm text-(--g-71717a)">{tr("Loading recipients...")}</span></div>;
        }
        // Group distributions by player, keyed on member id wherever there is one:
        // rows carry the name as it stood at distribution time, so keying on the name
        // splits a renamed player into two half-populated rows.
        const memberById = new Map(members.map(m => [m.id, m]));
        const playerMap = new Map<string, { player_name: string; member_id: string; dists: Distribution[] }>();
        allDistributions.forEach(d => {
          const key = d.member_id || `name:${d.player_name.toLowerCase().trim()}`;
          let entry = playerMap.get(key);
          if (!entry) {
            entry = { player_name: memberById.get(d.member_id)?.name ?? d.player_name, member_id: d.member_id, dists: [] };
            playerMap.set(key, entry);
          }
          entry.dists.push(d);
        });
        // Include all members who haven't received anything
        const seenKeys = new Set<string>();
        playerMap.forEach((p, key) => { seenKeys.add(key); seenKeys.add(`name:${p.player_name.toLowerCase().trim()}`); });
        for (const m of members) {
          if (seenKeys.has(m.id) || seenKeys.has(`name:${m.name.toLowerCase().trim()}`)) continue;
          playerMap.set(m.id, { player_name: m.name, member_id: m.id, dists: [] });
        }
        // Sorted after that merge, not before: appending afterwards pinned every
        // member with no items to the bottom in arbitrary order, whatever the sort.
        const players = Array.from(playerMap.values()).sort((a, b) => {
          if (recipientPlayerSort === "name-asc") {
            return a.player_name.localeCompare(b.player_name);
          }
          return b.dists.length - a.dists.length;
        });
        // Sort each player's items based on selected sort
        const sortDists = (dists: Distribution[], sort: string) => {
          const sorted = [...dists];
          if (sort === "chrono") {
            sorted.sort((a, b) => new Date(a.distributed_at).getTime() - new Date(b.distributed_at).getTime());
          } else if (sort === "name-asc") {
            sorted.sort((a, b) => {
              const ia = itemsById.get(a.item_id)?.name ?? "";
              const ib = itemsById.get(b.item_id)?.name ?? "";
              return ia.localeCompare(ib);
            });
          } else if (sort === "name-desc") {
            sorted.sort((a, b) => {
              const ia = itemsById.get(a.item_id)?.name ?? "";
              const ib = itemsById.get(b.item_id)?.name ?? "";
              return ib.localeCompare(ia);
            });
          } else if (sort === "rarity") {
            sorted.sort((a, b) => {
              const ra = itemsById.get(a.item_id)?.rarity?.toLowerCase() ?? "";
              const rb = itemsById.get(b.item_id)?.rarity?.toLowerCase() ?? "";
              return (RARITY_SORT_ORDER[ra] ?? 99) - (RARITY_SORT_ORDER[rb] ?? 99);
            });
          } else if (sort === "rarity-desc") {
            sorted.sort((a, b) => {
              const ra = itemsById.get(a.item_id)?.rarity?.toLowerCase() ?? "";
              const rb = itemsById.get(b.item_id)?.rarity?.toLowerCase() ?? "";
              return (RARITY_SORT_ORDER[rb] ?? 99) - (RARITY_SORT_ORDER[ra] ?? 99);
            });
          }
          return sorted;
        };
        players.forEach(p => { p.dists = sortDists(p.dists, recipientSort); });
        const filteredPlayers = (() => {
          let list = players;
          if (recipientSearch) list = list.filter(p => p.player_name.toLowerCase().includes(recipientSearch.toLowerCase()));
          if (recipientGuildFilter) {
            list = list.filter(p => {
              const m = members.find(m => m.id === p.member_id || m.name.toLowerCase().trim() === p.player_name.toLowerCase().trim());
              const g = m?.guild_id ? guilds.find(g => g.id === m.guild_id) : null;
              return g?.name === recipientGuildFilter;
            });
          }
          return list;
        })();
        // Build unique guild list for filter dropdown
        const guildNames = [...new Set(players.map(p => {
          const m = members.find(m => m.id === p.member_id || m.name.toLowerCase().trim() === p.player_name.toLowerCase().trim());
          const g = m?.guild_id ? guilds.find(g => g.id === m.guild_id) : null;
          return g?.name ?? "";
        }).filter(Boolean))].sort();
        return (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <h3 className="text-sm font-semibold text-(--g-fafafa) flex items-center gap-2 shrink-0">
                <Users className="w-4 h-4 text-(--g-a1a1aa)" />{tr("All Recipients")}</h3>
              <span className="text-xs text-(--g-52525b) font-mono shrink-0">{trj("{length} / {length2} players", { length: filteredPlayers.length, length2: players.length })}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={recipientGuildFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setRecipientGuildFilter(val);
                  try { localStorage.setItem("raidscout-recipient-guild", val); } catch {}
                }}
                className="text-xs sm:text-sm bg-(--g-18181b) border border-(--g-27272a) rounded-xl text-(--g-fafafa) px-2.5 sm:px-3 py-1.5 sm:py-2.5 focus:outline-none focus:border-(--g-52525b)"
              >
                <option value="">{tr("All Guilds")}</option>
                {guildNames.map(g => (
                  <option key={g} value={g}>{g}</option>
                ))}
              </select>
              <select
                value={recipientSort}
                onChange={(e) => setRecipientSort(e.target.value)}
                className="text-xs sm:text-sm bg-(--g-18181b) border border-(--g-27272a) rounded-xl text-(--g-fafafa) px-2.5 sm:px-3 py-1.5 sm:py-2.5 focus:outline-none focus:border-(--g-52525b)"
              >
                <option value="chrono">{tr("Chronological")}</option>
                <option value="name-asc">{tr("Name A→Z")}</option>
                <option value="name-desc">{tr("Name Z→A")}</option>
                <option value="rarity">{tr("Rarity ↑")}</option>
                <option value="rarity-desc">{tr("Rarity ↓")}</option>
              </select>
              <select
                value={recipientDateGroup}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === "none" || v === "day" || v === "3days") setRecipientDateGroup(v);
                }}
                className="text-xs sm:text-sm bg-(--g-18181b) border border-(--g-27272a) rounded-xl text-(--g-fafafa) px-2.5 sm:px-3 py-1.5 sm:py-2.5 focus:outline-none focus:border-(--g-52525b)"
              >
                <option value="none">{tr("No Grouping")}</option>
                <option value="day">{tr("Group by Day")}</option>
                <option value="3days">{tr("Group by 3 Days")}</option>
              </select>
              {recipientSearchOpen ? (
                <div className="relative sm:ml-auto">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-(--g-52525b)" />
                  <input
                    ref={recipientSearchRef}
                    value={recipientSearch}
                    onChange={(e) => setRecipientSearch(e.target.value)}
                    placeholder={tr("Search player...")}
                    className="w-36 sm:w-48 pl-9 pr-9 py-1.5 sm:py-2.5 text-xs sm:text-sm bg-(--g-18181b) border border-(--g-27272a) rounded-xl text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-52525b) animate-slide-up"
                    autoFocus
                  />
                  {recipientSearch && (
                    <button onClick={() => { setRecipientSearch(""); recipientSearchRef.current?.focus(); }} className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-(--g-52525b) hover:text-(--g-a1a1aa)">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ) : (
                <button onClick={() => setRecipientSearchOpen(true)} className="sm:ml-auto p-1 rounded text-(--g-71717a) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition shrink-0" title={tr("Search")}>
                  <Search className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
          {filteredPlayers.length === 0 ? (
            <p className="text-sm text-(--g-52525b) text-center py-12">{recipientSearch || recipientGuildFilter ? tr("No players match.") : tr("No distribution data yet.")}</p>
          ) : (
            <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-(--g-27272a)">
                      <th className="text-left px-4 py-2.5 text-[11px] text-(--g-71717a) uppercase tracking-wider font-medium w-36 cursor-pointer select-none hover:text-(--g-fafafa) transition" onClick={() => setRecipientPlayerSort(s => s === "most" ? "name-asc" : "most")}>
                        <span className="flex items-center gap-1">{tr("Name")}{recipientPlayerSort === "name-asc" ? <ChevronUp className="w-3 h-3" /> : <ArrowUpDown className="w-3 h-3 opacity-40" />}
                        </span>
                      </th>
                      <th className="text-left px-4 py-2.5 text-[11px] text-(--g-71717a) uppercase tracking-wider font-medium">{tr("Items Received")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPlayers.map(p => {
                      const m = members.find(m => m.id === p.member_id || m.name.toLowerCase().trim() === p.player_name.toLowerCase().trim());
                      const cc = (m?.class && classColors[m.class?.toLowerCase().trim() ?? ""]) || "#a1a1aa";
                      const ci = m?.class && classIcons[m.class?.toLowerCase().trim() ?? ""];
                      const CIcon = ci ? getClassIcon(ci) : null;
                      const g = m?.guild_id ? guilds.find(g => g.id === m.guild_id) : null;
                      const gc = g ? guildColor(g.name) : null;
                      return (
                        <tr key={p.member_id || p.player_name} className="border-b border-(--g-27272a) last:border-b-0 hover:bg-(--g-09090b)/50 transition">
                          <td className="px-4 py-2.5 align-top">
                            <div className="flex items-center gap-2">
                              <div className="w-6 h-6 rounded-full flex items-center justify-center shrink-0 text-[11px] font-bold" style={{ backgroundColor: cc + "20", color: cc }}>
                                {CIcon ? <CIcon className="w-3 h-3" /> : p.player_name[0]}
                              </div>
                              <div className="min-w-0">
                                <p className="text-xs font-medium truncate text-(--g-fafafa)">{p.player_name}</p>
                                <div className="flex items-center gap-1 mt-0.5 flex-wrap">
                                  {gc && g && (
                                    <span className={`flex items-center gap-0.5 text-[11px] font-medium px-1 py-0.5 rounded border ${gc.bg} ${gc.text} ${gc.border}`}>
                                      <Shield className="w-2 h-2" />
                                      {g.name}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="max-h-[300px] overflow-y-auto flex flex-col gap-1.5" style={{ scrollbarWidth: "thin", scrollbarColor: "#27272a transparent" }}>
                              {recipientDateGroup === "none" ? (
                                <div className="flex flex-wrap gap-1">
                                  {p.dists.map(d => {
                                    const item = itemsById.get(d.item_id);
                                    const rc = item?.rarity ? colorMap[item.rarity.toLowerCase() as ItemRarity] : "#a1a1aa";
                                    return (
                                      <span key={d.id} className="inline-flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded border border-(--g-27272a)" style={{ color: rc }}>
                                        {item?.image_url && <img src={item.image_url} alt={item.name} className="w-3.5 h-3.5 rounded object-cover" style={{ backgroundColor: rc + "20" }} />}
                                        <span className="capitalize truncate max-w-[120px]">{item?.name ?? tr("Unknown")}</span>
                                        {d.quantity > 1 && <span className="font-mono opacity-70">{trj("x{quantity}", { quantity: d.quantity })}</span>}
                                      </span>
                                    );
                                  })}
                                </div>
                              ) : (
                                (() => {
                                  // Group distributions by date
                                  const isValidDate = (dateStr: string) => {
                                  const d = new Date(dateStr);
                                  return !isNaN(d.getTime());
                                };
                                const getDateKey = (dateStr: string) => {
                                    if (!isValidDate(dateStr)) return "Unknown";
                                    const d = new Date(dateStr);
                                    if (recipientDateGroup === "3days") {
                                      const dayOfPeriod = Math.floor(d.getDate() / 3) * 3 + 1;
                                      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(dayOfPeriod).padStart(2, "0")}`;
                                    }
                                    return dateStr.slice(0, 10); // YYYY-MM-DD
                                  };

                                  const formatDateLabel = (dateKey: string) => {
                                    if (dateKey === "Unknown") return tr("Unknown Date");
                                    const [y, m, d] = dateKey.split("-").map(Number);
                                    const date = new Date(y, m - 1, d);
                                    if (recipientDateGroup === "3days") {
                                      const end = new Date(y, m - 1, Math.min(d + 2, new Date(y, m, 0).getDate()));
                                      const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
                                      return `${date.toLocaleDateString(LOCALE, opts)} — ${end.toLocaleDateString(LOCALE, opts)}`;
                                    }
                                    const today = new Date();
                                    const yesterday = new Date(today);
                                    yesterday.setDate(yesterday.getDate() - 1);
                                    if (dateKey === today.toISOString().slice(0, 10)) return "Today";
                                    if (dateKey === yesterday.toISOString().slice(0, 10)) return "Yesterday";
                                    return date.toLocaleDateString(LOCALE, { weekday: "short", month: "short", day: "numeric" });
                                  };

                                  const groups = new Map<string, Distribution[]>();
                                  p.dists.forEach(d => {
                                    const key = getDateKey(d.distributed_at);
                                    if (!groups.has(key)) groups.set(key, []);
                                    groups.get(key)!.push(d);
                                  });

                                  return [...groups.entries()].map(([dateKey, dists]) => (
                                    <div key={dateKey}>
                                      <div className="text-[10px] font-semibold text-(--g-52525b) uppercase tracking-wider mb-1 pl-0.5">
                                        {formatDateLabel(dateKey)}
                                        <span className="ml-1 font-normal normal-case">({dists.length})</span>
                                      </div>
                                      <div className="flex flex-wrap gap-1">
                                        {dists.map(d => {
                                          const item = itemsById.get(d.item_id);
                                          const rc = item?.rarity ? colorMap[item.rarity.toLowerCase() as ItemRarity] : "#a1a1aa";
                                          return (
                                            <span key={d.id} className="inline-flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded border border-(--g-27272a)" style={{ color: rc }}>
                                              {item?.image_url && <img src={item.image_url} alt={item.name} className="w-3.5 h-3.5 rounded object-cover" style={{ backgroundColor: rc + "20" }} />}
                                              <span className="capitalize truncate max-w-[120px]">{item?.name ?? tr("Unknown")}</span>
                                              {d.quantity > 1 && <span className="font-mono opacity-70">{trj("x{quantity}", { quantity: d.quantity })}</span>}
                                            </span>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  ));
                                })()
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
        );
      })()}

      {/* â”€â”€ Analytics Tab â”€â”€ */}
      {tab === "analytics" && (() => {
        if (distLoading || itemsLoading) {
          return <div className="flex justify-center py-16"><Loader2 className="w-6 h-6 text-(--g-a1a1aa) animate-spin" /><span className="ml-3 text-sm text-(--g-71717a)">{tr("Loading analytics...")}</span></div>;
        }
        return (
        <div className="space-y-4">
          {/* Category Distribution Chart */}
          <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-4">
            <h3 className="text-sm font-semibold text-(--g-fafafa) mb-4 flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-(--g-a1a1aa)" />{tr("Items Distributed per Day")}</h3>
            {(() => {
              // Compute daily distribution counts per category
              const dateMap = new Map<string, Map<string, number>>(); // date -> category -> count
              allDistributions.forEach(d => {
                // distributed_at, not created_at: a backfilled row's insert time has
                // nothing to do with the day the loot was actually handed out.
                const when = d.distributed_at ?? d.created_at;
                if (!when) return;
                const date = localDateKey(new Date(when));
                const item = itemsById.get(d.item_id);
                const catId = item?.category_id;
                let catName: string;
                if (catId) {
                  const cat = (gameCategories as any[]).find((c: any) => c.id === catId);
                  catName = cat?.name ?? "Uncategorized";
                } else {
                  catName = "Uncategorized";
                }
                if (!dateMap.has(date)) dateMap.set(date, new Map());
                const cm = dateMap.get(date)!;
                cm.set(catName, (cm.get(catName) || 0) + d.quantity);
              });

              // Build sorted dates and categories
              const dates = [...dateMap.keys()].sort();
              const allCategories = [...new Set([...dateMap.values()].flatMap(m => [...m.keys()]))].sort();

              if (dates.length === 0) return <p className="text-sm text-(--g-52525b) text-center py-8">{tr("No data yet.")}</p>;

              // Build series data per category
              const CAT_COLORS = ["#a78bfa", "#fbbf24", "#34d399", "#60a5fa", "#f87171", "#fb923c", "#e879f9", "#2dd4bf"];
              const series = allCategories.map((cat, ci) => ({
                label: cat,
                color: CAT_COLORS[ci % CAT_COLORS.length],
                data: dates.map(date => ({ date, count: dateMap.get(date)?.get(cat) || 0 })),
              }));

              return (
                <ItemTrendChart dates={dates} series={series} />
              );
            })()}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Top Items */}
            <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold text-(--g-fafafa) flex items-center gap-2">
                  <Package className="w-4 h-4 text-(--g-a1a1aa)" />{tr("Most Distributed Items")}</h3>
                {analyticsItemSearchOpen ? (
                  <div className="relative">
                    <Search className="w-3 h-3 text-(--g-52525b) absolute left-2 top-1/2 -translate-y-1/2" />
                    <input
                      ref={analyticsItemSearchRef}
                      value={analyticsItemSearch}
                      onChange={(e) => setAnalyticsItemSearch(e.target.value)}
                      placeholder={tr("Search...")}
                      className="w-28 pl-6 pr-6 py-1 text-[11px] bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-3f3f46) animate-slide-up"
                      autoFocus
                    />
                    {analyticsItemSearch && (
                      <button onClick={() => { setAnalyticsItemSearch(""); analyticsItemSearchRef.current?.focus(); }} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-(--g-52525b) hover:text-(--g-a1a1aa)">
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                ) : (
                  <button onClick={() => setAnalyticsItemSearchOpen(true)} className="p-1 rounded text-(--g-71717a) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition shrink-0" title={tr("Search")}>
                    <Search className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              {(() => {
                const list = analyticsItemSearch
                  ? itemStats.filter(s => s.item_name.toLowerCase().includes(analyticsItemSearch.toLowerCase()))
                  : itemStats;
                if (list.length === 0) {
                  return <p className="text-sm text-(--g-52525b) text-center py-8">{analyticsItemSearch ? tr("No items match.") : tr("No data yet.")}</p>;
                }
                const maxQty = list[0]?.total_quantity || 1;
                return (
                <div className="space-y-1">
                  {list.map((stat, i) => {
                    const item = itemsById.get(stat.item_id);
                    const rc = item ? colorMap[item.rarity?.toLowerCase() as ItemRarity] || "#a1a1aa" : "#71717a";
                    const pct = Math.max(4, (stat.total_quantity / maxQty) * 100);
                    return (
                      <button key={stat.item_id} onClick={() => setSelectedDistItem({ item_id: stat.item_id, item_name: stat.item_name })} className="w-full flex items-center gap-3 py-1.5 group hover:bg-(--g-27272a)/30 rounded px-1 -mx-1 transition text-left">
                        <span className="text-[11px] font-mono text-(--g-3f3f46) w-4 shrink-0 text-right">{i + 1}</span>
                        <div className="w-7 h-7 rounded flex items-center justify-center shrink-0" style={{ backgroundColor: `${rc}18` }}>
                          {item?.image_url ? (
                            <img src={item.image_url} alt="" className="w-5 h-5 rounded object-cover" />
                          ) : (
                            <Package className="w-3.5 h-3.5" style={{ color: rc }} />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between mb-0.5">
                            <p className="text-xs truncate" style={{ color: rc }}>{stat.item_name}</p>
                            <span className="text-xs font-mono font-semibold text-(--g-a1a1aa) shrink-0 ml-2">{trj("x{total_quantity}", { total_quantity: stat.total_quantity })}</span>
                          </div>
                          <div className="h-1 bg-(--g-27272a) rounded-full overflow-hidden">
                            <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, backgroundColor: rc, opacity: 0.65 }} />
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
                );
              })()}
            </div>

            {/* Top Recipients */}
            <div className="bg-(--g-18181b) border border-(--g-27272a) rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold text-(--g-fafafa) flex items-center gap-2">
                  <Gift className="w-4 h-4 text-(--g-a1a1aa)" />{tr("Top Recipients")}</h3>
                {analyticsRecipientSearchOpen ? (
                  <div className="relative">
                    <Search className="w-3 h-3 text-(--g-52525b) absolute left-2 top-1/2 -translate-y-1/2" />
                    <input
                      ref={analyticsRecipientSearchRef}
                      value={analyticsRecipientSearch}
                      onChange={(e) => setAnalyticsRecipientSearch(e.target.value)}
                      placeholder={tr("Search...")}
                      className="w-28 pl-6 pr-6 py-1 text-[11px] bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-3f3f46) animate-slide-up"
                      autoFocus
                    />
                    {analyticsRecipientSearch && (
                      <button onClick={() => { setAnalyticsRecipientSearch(""); analyticsRecipientSearchRef.current?.focus(); }} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-(--g-52525b) hover:text-(--g-a1a1aa)">
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                ) : (
                  <button onClick={() => setAnalyticsRecipientSearchOpen(true)} className="p-1 rounded text-(--g-71717a) hover:text-(--g-fafafa) hover:bg-(--g-27272a) transition shrink-0" title={tr("Search")}>
                    <Search className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              {(() => {
                const list = analyticsRecipientSearch
                  ? topRecipients.filter(r => r.player_name.toLowerCase().includes(analyticsRecipientSearch.toLowerCase()))
                  : topRecipients;
                if (list.length === 0) {
                  return <p className="text-sm text-(--g-52525b) text-center py-8">{analyticsRecipientSearch ? tr("No matches.") : tr("No data yet.")}</p>;
                }
                const maxItems = list[0]?.total_items || 1;
                return (
                <div className="space-y-1">
                  {list.map((r, i) => {
                    const pct = Math.max(4, (r.total_items / maxItems) * 100);
                    const m = members.find(m => m.id === r.member_id || m.name.toLowerCase().trim() === r.player_name.toLowerCase().trim());
                    const cc = (m?.class && classColors[m.class?.toLowerCase().trim() ?? ""]) || "#a1a1aa";
                    const ci = m?.class && classIcons[m.class?.toLowerCase().trim() ?? ""];
                    const g = m?.guild_id ? guilds.find(g => g.id === m.guild_id) : null;
                    const gc = g ? guildColor(g.name) : null;
                    return (
                      <button key={r.member_id} onClick={() => setSelectedRecipient(r)} className="w-full flex items-center gap-3 py-1.5 group hover:bg-(--g-27272a)/30 rounded px-1 -mx-1 transition">
                        <span className="text-[11px] font-mono text-(--g-3f3f46) w-4 shrink-0 text-right">{i + 1}</span>
                        <div className="w-7 h-7 rounded-full flex items-center justify-center shrink-0" style={{ backgroundColor: cc + "20" }}>
                          {ci && getClassIcon(ci) ? (() => { const CIcon = getClassIcon(ci)!; return <CIcon className="w-3.5 h-3.5" style={{ color: cc }} />; })() : (
                            <span className="text-[11px] font-bold text-(--g-71717a)">{i + 1}</span>
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between mb-0.5">
                            <div className="flex items-center gap-2 min-w-0">
                              <p className="text-xs truncate flex items-center gap-1 text-(--g-fafafa)">
                                {r.player_name}
                              </p>
                              {gc && g && (
                                <span className={`flex items-center gap-0.5 text-[11px] font-medium px-1 py-0.5 rounded border shrink-0 ${gc.bg} ${gc.text} ${gc.border}`}>
                                  <Shield className="w-2 h-2" />
                                  {g.name}
                                </span>
                              )}
                            </div>
                            <span className="text-xs font-mono font-semibold text-(--g-a1a1aa) shrink-0 ml-2">{r.total_items}</span>
                          </div>
                          <div className="h-1 bg-(--g-27272a) rounded-full overflow-hidden">
                            <div className={`h-full rounded-full transition-all ${
                              i === 0 ? 'bg-amber-500' : i === 1 ? 'bg-slate-400' : i === 2 ? 'bg-orange-600' : 'bg-(--g-52525b)'
                            }`} style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
                );
              })()}
            </div>
          </div>
        </div>
      );
      })()}

      {/* Выставить предмет со склада на аукцион: цена, срок и количество спрашиваются у человека */}
      {auctionItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => setAuctionItem(null)}>
          <div className="bg-(--g-09090b) border border-(--g-27272a) rounded-xl p-5 w-full max-w-md mx-4 max-h-[90dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-semibold text-(--g-fafafa)">{tr("Put on auction")}</h3>
              <button onClick={() => setAuctionItem(null)} aria-label={tr("Close")} className="text-(--g-52525b) hover:text-(--g-fafafa)"><X className="w-4 h-4" /></button>
            </div>
            <div className="flex items-center gap-3 mb-4">
              <span className="w-10 h-10 shrink-0 rounded-lg border border-(--g-1e1e2a) bg-(--g-0d0d11) flex items-center justify-center overflow-hidden">
                {auctionItem.image_url
                  ? <img src={auctionItem.image_url} alt="" className="w-full h-full object-contain" />
                  : <Package className="w-4 h-4 text-(--g-3f3f46)" />}
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-(--g-fafafa) truncate">{auctionItem.name}</p>
                <p className="text-[11px] text-(--g-52525b)">
                  {trj("{count} in stock", { count: auctionItem.dkp_quantity ?? 1 })}
                  {!auctionItem.stackable && ` · ${tr("does not stack")}`}
                </p>
              </div>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("DKP Cost")}</label>
                <input type="number" min={1} max={100000} value={auctionCost}
                  onChange={e => setAuctionCost(Math.max(0, Math.min(100000, Number(e.target.value) || 0)))}
                  className="w-full mt-1 px-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) focus:outline-none focus:border-(--g-52525b)" />
              </div>
              <div className="flex gap-3">
                <div className="flex-1">
                  <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Quantity")}</label>
                  <input type="number" min={1} max={auctionItem.dkp_quantity ?? 1} disabled={!auctionItem.stackable} value={auctionQty}
                    onChange={e => setAuctionQty(Math.max(1, Math.min(auctionItem.dkp_quantity ?? 1, Number(e.target.value) || 1)))}
                    className="w-full mt-1 px-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) focus:outline-none focus:border-(--g-52525b) disabled:opacity-50" />
                </div>
                <div className="flex-1">
                  <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Duration, min")}</label>
                  <input type="number" min={1} max={10080} value={auctionMinutes}
                    onChange={e => setAuctionMinutes(Math.max(1, Math.min(10080, Number(e.target.value) || 1)))}
                    className="w-full mt-1 px-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) focus:outline-none focus:border-(--g-52525b)" />
                </div>
              </div>
              {auctionError && <p className="text-[11px] text-red-400">{auctionError}</p>}
              <button
                disabled={auctionBusy || auctionCost < 1}
                onClick={async () => {
                  setAuctionBusy(true); setAuctionError(null);
                  try {
                    await markItemForBid(auctionItem.id, auctionCost, serverId!, auctionItem.name, undefined, auctionMinutes, null, auctionQty);
                    queryClient.invalidateQueries({ queryKey: ["items", serverId] });
                    queryClient.invalidateQueries({ queryKey: ["dkp_active_auctions", serverId] });
                    toast("success", tr("{name} is on auction", { name: auctionItem.name }));
                    setAuctionItem(null);
                  } catch (e: any) {
                    setAuctionError(e?.message || tr("Failed to put the item on auction"));
                  } finally { setAuctionBusy(false); }
                }}
                className="w-full py-2 bg-(--g-fafafa) text-(--g-09090b) rounded-lg text-sm font-medium hover:bg-(--g-e4e4e7) transition disabled:opacity-50"
              >
                {auctionBusy ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : tr("Put on auction")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* â”€â”€ Create Item Modal â”€â”€ */}
      {showCreateItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => { setShowCreateItem(false); resetCreateForm(); }}>
          <div className="bg-(--g-09090b) border border-(--g-27272a) rounded-xl p-5 w-full max-w-2xl mx-4 max-h-[90dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}
            onPaste={async () => {
              try {
                const items = await navigator.clipboard.read();
                for (const item of items) {
                  const imageType = item.types.find(t => t.startsWith("image/"));
                  if (imageType) {
                    const blob = await item.getType(imageType);
                    const file = new File([blob], "pasted-image.png", { type: blob.type });
                    handleImageFile(file);
                    break;
                  }
                }
              } catch {}
            }}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-semibold text-(--g-fafafa)">{tr("Add Item")}</h3>
              <button onClick={() => { setShowCreateItem(false); resetCreateForm(); }} className="text-(--g-52525b) hover:text-(--g-fafafa)"><X className="w-4 h-4" /></button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("From the game database")}</label>
                <div className="mt-1">
                  <CatalogPicker
                    game={catalogGame}
                    onPick={(it) => {
                      setNewItemName(it.name);
                      setNewItemCatalogId(it.id);
                      setNewItemGrade(it.grade ?? null);
                      // в базе игры всё обычное: «рарный» клан ставит руками сам
                      setNewItemRare(false);
                      // броня и оружие не стакаются — количество тогда недоступно
                      setNewItemStackable(isStackable({ gear_type: it.gear_type }));
                      setNewItemQty(1);
                      // без родителя селект категории остаётся пустым: он каскадный
                      setNewItemParent(it.group_id ?? "");
                      setNewItemCategory(it.category_id ?? "");
                    }}
                  />
                </div>
              </div>
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Name")}</label>
                <input value={newItemName} onChange={e => { setNewItemName(e.target.value); setNewItemCatalogId(null); }} placeholder={tr("e.g. Dragon Heart")} className="w-full mt-1 px-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-52525b)" autoFocus />
              </div>
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Description (optional)")}</label>
                <input value={newItemDesc} onChange={e => setNewItemDesc(e.target.value)} placeholder={tr("Brief description")} className="w-full mt-1 px-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-52525b)" />
              </div>

              {/* Category */}
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Category")}</label>
                <select
                  value={newItemParent}
                  onChange={e => {
                    const pid = e.target.value;
                    setNewItemParent(pid);
                    const hasSubs = (gameCategories as any[]).some((c: any) => c.parent_id === pid);
                    setNewItemCategory(pid && !hasSubs ? pid : "");
                  }}
                  className="w-full mt-1 px-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) focus:outline-none focus:border-(--g-52525b)"
                >
                  <option value="">{tr("None")}</option>
                  {(gameCategories as any[]).filter((c: any) => !c.parent_id).map((cat: any) => (
                    <option key={cat.id} value={cat.id}>{cat.name}</option>
                  ))}
                </select>
              </div>
              {/* строка подкатегории на месте всегда: иначе модалка растёт и поле поиска подпрыгивает */}
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Subcategory")}</label>
                <select
                  value={newItemCategory}
                  disabled={!newItemParent || !(gameCategories as any[]).some((c: any) => c.parent_id === newItemParent)}
                  onChange={e => setNewItemCategory(e.target.value || "")}
                  className="w-full mt-1 px-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) focus:outline-none focus:border-(--g-52525b) disabled:opacity-50"
                >
                  <option value="">{tr("-- Select --")}</option>
                  {(gameCategories as any[]).filter((c: any) => c.parent_id === newItemParent).map((sub: any) => (
                    <option key={sub.id} value={sub.id}>{sub.name}</option>
                  ))}
                </select>
              </div>

              {/* Image Upload */}
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Image (optional)")}</label>
                {newItemImagePreview ? (
                  <div className="mt-1 relative rounded-lg overflow-hidden bg-(--g-18181b) border border-(--g-27272a)">
                    <img src={newItemImagePreview} alt={tr("Preview")} className="w-full h-32 object-contain" />
                    <button onClick={() => { setNewItemImage(null); setNewItemImagePreview(null); }} className="absolute top-1 right-1 p-1 rounded-full bg-black/60 text-(--g-fafafa) hover:bg-black/80 transition">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div
                    className={`mt-1 border-2 border-dashed rounded-lg p-4 text-center transition cursor-pointer ${imageDragOver ? "border-(--g-52525b) bg-(--g-27272a)/50" : "border-(--g-27272a) hover:border-(--g-3f3f46)"}`}
                    onDragOver={e => { e.preventDefault(); setImageDragOver(true); }}
                    onDragLeave={() => setImageDragOver(false)}
                    onDrop={e => {
                      e.preventDefault();
                      setImageDragOver(false);
                      const f = e.dataTransfer.files[0];
                      if (f) handleImageFile(f);
                    }}
                    onClick={() => document.getElementById("item-image-upload")?.click()}
                  >
                    <Upload className="w-5 h-5 text-(--g-52525b) mx-auto mb-1" />
                    <p className="text-[11px] text-(--g-52525b)"><span className="text-(--g-71717a) font-medium">{tr("Click to upload")}</span>{" "}{tr("or drag & drop")}</p>
                    <p className="text-[11px] text-(--g-52525b)/50 mt-0.5">{tr("or")}{" "}<kbd className="px-1 py-0.5 rounded bg-(--g-27272a) text-(--g-71717a) text-[11px]">Ctrl+V</kbd>{" "}{tr("paste from clipboard")}</p>
                  </div>
                )}
                <input id="item-image-upload" type="file" accept="image/*" className="hidden" onChange={e => {
                  const f = e.target.files?.[0];
                  if (f) handleImageFile(f);
                  e.target.value = "";
                }} />
              </div>

              {/* Грейд и редкость: цвет названия и [RARE] зависят именно от is_rare */}
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Grade")}</label>
                <div className="flex gap-2 mt-1">
                  {((gameRarities as any[])?.length ? (gameRarities as any[]).sort((a: any, b: any) => a.sort_order - b.sort_order).map((r: any) => ({ key: r.id as string, grade: String(r.name).toUpperCase(), color: r.color as string })) : ITEM_GRADES.map(g => ({ key: g, grade: g, color: GRADE_COLOR[g] ?? "#71717a" }))).map(({ key, grade, color }) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setNewItemGrade(newItemGrade === grade ? null : grade)}
                      className="flex-1 py-1.5 rounded-md text-[11px] font-medium transition border"
                      style={{
                        borderColor: newItemGrade === grade ? color : "#27272a",
                        color: newItemGrade === grade ? color : "#52525b",
                        backgroundColor: newItemGrade === grade ? `${color}15` : "transparent",
                      }}
                    >
                      {grade}
                    </button>
                  ))}
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm text-(--g-a1a1aa) cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={newItemRare}
                  onChange={e => setNewItemRare(e.target.checked)}
                  className="w-4 h-4 accent-amber-500"
                />
                <span>{tr("Rare item")}</span>
                {newItemRare && <span className="text-[11px]" style={{ color: "#d97706" }}>[RARE]</span>}
              </label>
              {/* броня и оружие на склад ложатся по одному — поле тогда недоступно */}
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Quantity")}</label>
                <input
                  type="number"
                  min={1}
                  max={9999}
                  value={newItemStackable ? newItemQty : 1}
                  disabled={!newItemStackable}
                  onChange={e => setNewItemQty(Math.max(1, Math.min(9999, Number(e.target.value) || 1)))}
                  className="w-full mt-1 px-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) focus:outline-none focus:border-(--g-52525b) disabled:opacity-50"
                />
                {!newItemStackable && <p className="text-[11px] text-(--g-52525b) mt-1">{tr("Armor and weapons do not stack")}</p>}
              </div>
              <button
                onClick={() => createItemMutation.mutate()}
                // The category is optional ("None"); only a category with subcategories needs one picked
                disabled={!newItemName.trim() || (!!newItemParent && !newItemCategory) || createItemMutation.isPending}
                className="w-full py-2 bg-(--g-fafafa) text-(--g-09090b) rounded-lg text-sm font-medium hover:bg-(--g-e4e4e7) transition disabled:opacity-50"
              >
                {createItemMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : tr("Add Item")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* â”€â”€ Edit Item Modal â”€â”€ */}
      {editingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => setEditingItem(null)}>
          <div className="bg-(--g-09090b) border border-(--g-27272a) rounded-xl p-5 w-full max-w-2xl mx-4 max-h-[90dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-semibold text-(--g-fafafa)">{tr("Edit Item")}</h3>
              <button onClick={() => setEditingItem(null)} className="text-(--g-52525b) hover:text-(--g-fafafa)"><X className="w-4 h-4" /></button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Name")}</label>
                <input value={editName} onChange={(e) => setEditName(e.target.value)}
                  className="w-full mt-1 px-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) focus:outline-none focus:border-(--g-52525b)" autoFocus />
              </div>
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Description")}</label>
                <input value={editDesc} onChange={(e) => setEditDesc(e.target.value)}
                  className="w-full mt-1 px-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) focus:outline-none focus:border-(--g-52525b)" />
              </div>
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Rarity")}</label>
                <div className="flex gap-2 mt-1">
                  {RARITY_ORDER.map(r => (
                    <button key={r} onClick={() => setEditRarity(r)}
                      className="flex-1 py-1.5 rounded-md text-[11px] font-medium capitalize transition border"
                      style={{
                        borderColor: editRarity === r ? colorMap[r] : "#27272a",
                        color: editRarity === r ? colorMap[r] : "#52525b",
                        backgroundColor: editRarity === r ? `${colorMap[r]}15` : "transparent",
                      }}>{r}</button>
                  ))}
                </div>
              </div>
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Grade")}</label>
                <div className="flex gap-2 mt-1">
                  {ITEM_GRADES.map(g => {
                    const c = GRADE_COLOR[g] ?? "#71717a";
                    return (
                      <button key={g} type="button" onClick={() => setEditGrade(editGrade === g ? null : g)}
                        className="flex-1 py-1.5 rounded-md text-[11px] font-medium transition border"
                        style={{
                          borderColor: editGrade === g ? c : "#27272a",
                          color: editGrade === g ? c : "#52525b",
                          backgroundColor: editGrade === g ? `${c}15` : "transparent",
                        }}>{g}</button>
                    );
                  })}
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm text-(--g-a1a1aa) cursor-pointer select-none">
                <input type="checkbox" checked={editRare} onChange={e => setEditRare(e.target.checked)} className="w-4 h-4 accent-amber-500" />
                <span>{tr("Rare item")}</span>
                {editRare && <span className="text-[11px]" style={{ color: "#d97706" }}>[RARE]</span>}
              </label>
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Image")}</label>
                {editImagePreview ? (
                  <div className="mt-1 relative rounded-lg overflow-hidden bg-(--g-18181b) border border-(--g-27272a)">
                    <img src={editImagePreview} alt={tr("Preview")} className="w-full h-32 object-contain" />
                    <button onClick={() => { setEditImage(null); setEditImagePreview(null); }}
                      className="absolute top-1 right-1 p-1 rounded-full bg-black/60 text-(--g-fafafa) hover:bg-black/80 transition"><X className="w-3.5 h-3.5" /></button>
                  </div>
                ) : (
                  <div className={`mt-1 border-2 border-dashed rounded-lg p-4 text-center transition cursor-pointer ${editDragOver ? "border-(--g-52525b) bg-(--g-27272a)/50" : "border-(--g-27272a) hover:border-(--g-3f3f46)"}`}
                    onDragOver={(e) => { e.preventDefault(); setEditDragOver(true); }}
                    onDragLeave={() => setEditDragOver(false)}
                    onDrop={(e) => { e.preventDefault(); setEditDragOver(false); const f = e.dataTransfer.files[0]; if (f) handleImageFileForEdit(f); }}
                    onClick={() => document.getElementById("edit-image-upload")?.click()}>
                    <Upload className="w-5 h-5 text-(--g-52525b) mx-auto mb-1" />
                    <p className="text-[11px] text-(--g-52525b)"><span className="text-(--g-71717a) font-medium">{tr("Click to upload")}</span>{" "}{tr("or drag & drop")}</p>
                  </div>
                )}
                <input id="edit-image-upload" type="file" accept="image/*" className="hidden"
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) handleImageFileForEdit(f); e.target.value = ""; }} />
              </div>
              <button onClick={() => editMutation.mutate()} disabled={!editName.trim() || editMutation.isPending}
                className="w-full py-2 bg-(--g-fafafa) text-(--g-09090b) rounded-lg text-sm font-medium hover:bg-(--g-e4e4e7) transition disabled:opacity-50">
                {editMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : tr("Save Changes")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* â”€â”€ Distribute Modal â”€â”€ */}
      {showDistribute && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => setShowDistribute(false)}>
          <div className="bg-(--g-09090b) border border-(--g-27272a) rounded-t-xl sm:rounded-xl p-5 w-full max-w-md mx-0 sm:mx-4 animate-slide-up" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-sm font-semibold text-(--g-fafafa)">{tr("Distribute Item")}</h3>
                {distItem && (
                  <p className="text-[11px] text-(--g-a1a1aa) mt-0.5 flex items-center gap-2">
                    <span className="capitalize font-medium" style={{ color: colorMap[distItem.rarity?.toLowerCase() as ItemRarity] }}>{distItem.rarity}</span>
                    <span>{"\u00B7"}</span>
                    <span>{distItem.name}</span>
                  </p>
                )}
              </div>
              <button onClick={() => setShowDistribute(false)} className="text-(--g-52525b) hover:text-(--g-fafafa)"><X className="w-4 h-4" /></button>
            </div>

            <div className="space-y-3">
              {/* Member search + select */}
              <div>
                <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Recipient")}</label>
                <div className="relative mt-1">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-(--g-52525b)" />
                  <input
                    value={distMemberSearch}
                    onChange={(e) => setDistMemberSearch(e.target.value)}
                    placeholder={tr("Search member...")}
                    className="w-full pl-8 pr-8 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-52525b)"
                  />
                  {distMemberSearch && (
                    <button onClick={() => setDistMemberSearch("")} className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-(--g-52525b) hover:text-(--g-a1a1aa)">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <div className="mt-1.5 max-h-32 overflow-y-auto space-y-0.5">
                  {filteredDistMembers.slice(0, 20).map(m => {
                    const distCount = memberDistCounts[m.id] || 0;
                    return (
                      <button key={m.id}
                        onClick={() => { setDistMemberId(m.id); setDistMemberSearch(m.name); }}
                        className={`w-full flex items-center gap-2 px-3 py-2 rounded-md text-sm transition text-left ${distMemberId === m.id ? "bg-(--g-fafafa)/10 text-(--g-fafafa) border border-(--g-fafafa)/20" : "text-(--g-d4d4d8) hover:bg-(--g-18181b) hover:text-(--g-fafafa)"}`}>
                        <span className="flex-1 truncate">{m.name}</span>
                        <span className="text-[11px] text-(--g-52525b) font-mono">{trj("{distCount} items", { distCount })}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Quantity")}</label>
                  <div className="flex items-center gap-1 mt-1">
                    <button onClick={() => setDistQuantity(q => Math.max(1, q - 1))}
                      className="p-2 rounded-lg bg-(--g-18181b) border border-(--g-27272a) text-(--g-a1a1aa) hover:text-(--g-fafafa) transition">
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <input type="number" min={1} value={distQuantity}
                      onChange={(e) => setDistQuantity(Math.max(1, parseInt(e.target.value) || 1))}
                      className="flex-1 px-2 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) text-center focus:outline-none focus:border-(--g-52525b)" />
                    <button onClick={() => setDistQuantity(q => q + 1)}
                      className="p-2 rounded-lg bg-(--g-18181b) border border-(--g-27272a) text-(--g-a1a1aa) hover:text-(--g-fafafa) transition">
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div>
                  <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Reason")}</label>
                  <input value={distReason} onChange={(e) => setDistReason(e.target.value)}
                    placeholder={tr("e.g. Guild Boss")}
                    className="w-full mt-1 px-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-52525b)" />
                </div>
              </div>

              <button onClick={() => distributeMutation.mutate()}
                disabled={!distItemId || !distMemberId || distributeMutation.isPending}
                className="w-full py-2.5 bg-(--g-fafafa) text-(--g-09090b) rounded-lg text-sm font-semibold hover:bg-(--g-e4e4e7) transition disabled:opacity-40 flex items-center justify-center gap-2">
                {distributeMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Gift className="w-4 h-4" />}
                {distributeMutation.isPending ? tr("Distributing...") : tr("Distribute")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Recipient Detail Modal (Analytics) ── */}
      {selectedRecipient && (() => {
        const memberItems = allDistributions.filter(d => d.member_id === selectedRecipient.member_id || d.player_name === selectedRecipient.player_name);
        const m = members.find(m => m.id === selectedRecipient.member_id || m.name.toLowerCase().trim() === selectedRecipient.player_name.toLowerCase().trim());
        const cc = (m?.class && classColors[m.class?.toLowerCase().trim() ?? ""]) || "#a1a1aa";
        const ci = m?.class && classIcons[m.class?.toLowerCase().trim() ?? ""];
        const CIcon = ci ? getClassIcon(ci) : null;
        return (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => setSelectedRecipient(null)}>
            <div className="bg-(--g-09090b) border border-(--g-27272a) rounded-t-xl sm:rounded-xl p-5 w-full max-w-sm mx-0 sm:mx-4 max-h-[70vh] overflow-y-auto animate-slide-up" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  {CIcon && <CIcon className="w-5 h-5" style={{ color: cc }} />}
                  <h3 className="text-sm font-semibold" style={{ color: cc }}>{selectedRecipient.player_name}</h3>
                  {m?.class && <span className="text-[11px] px-1.5 py-0.5 rounded font-medium capitalize" style={{ backgroundColor: cc + "20", color: cc }}>{m.class}</span>}
                </div>
                <button onClick={() => setSelectedRecipient(null)} className="text-(--g-52525b) hover:text-(--g-fafafa)"><X className="w-4 h-4" /></button>
              </div>
              {memberItems.length === 0 ? (
                <p className="text-xs text-(--g-71717a) text-center py-6">{tr("No items found for this member.")}</p>
              ) : (
                <div className="space-y-2">
                  {memberItems.map(d => {
                    const item = itemsById.get(d.item_id);
                    const rc = item?.rarity ? colorMap[item.rarity.toLowerCase() as ItemRarity] : "#a1a1aa";
                    return (
                      <div key={d.id} className="flex items-center gap-3 p-2 rounded-lg bg-(--g-18181b) border border-(--g-27272a)">
                        <div className="w-8 h-8 rounded flex items-center justify-center shrink-0 overflow-hidden" style={{ backgroundColor: rc + "25" }}>
                          {item?.image_url ? (
                            <img src={item.image_url} alt="" className="w-8 h-8 object-contain" />
                          ) : (
                            <Box className="w-4 h-4 text-(--g-3f3f46)" />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs truncate capitalize font-medium" style={{ color: rc }}>{item?.name ?? tr("Unknown")}</p>
                          <p className="text-[11px]">
                            {item?.rarity && <span className="capitalize" style={{ color: rc }}>{item.rarity}</span>}
                            {item?.rarity && d.reason ? " · " : ""}
                            <span className="text-(--g-71717a)">{d.reason || ""}</span>
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-xs font-mono font-semibold text-(--g-fafafa)">{trj("x{quantity}", { quantity: d.quantity })}</p>
                          <p className="text-[11px] text-(--g-52525b)">{new Date(d.distributed_at).toLocaleDateString()}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* ── Item Recipients Modal (Analytics) ── */}
      {selectedDistItem && (() => {
        const itemDists = allDistributions.filter(d => d.item_id === selectedDistItem.item_id);
        // Aggregate by member
        const byMember = new Map<string, { player_name: string; quantity: number }>();
        itemDists.forEach(d => {
          const existing = byMember.get(d.member_id);
          if (existing) existing.quantity += d.quantity;
          else byMember.set(d.member_id, { player_name: d.player_name, quantity: d.quantity });
        });
        const recipients = Array.from(byMember.entries()).map(([member_id, v]) => ({ member_id, ...v }));
        const item = items.find(i => i.id === selectedDistItem.item_id);
        const rc = item?.rarity ? colorMap[item.rarity.toLowerCase() as ItemRarity] : "#a1a1aa";
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={() => setSelectedDistItem(null)}>
            <div className="bg-(--g-09090b) border border-(--g-27272a) rounded-xl p-4 sm:p-5 w-full max-w-sm max-h-[80vh] overflow-y-auto animate-slide-up" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-3 sticky top-0 bg-(--g-09090b) pb-2 -mx-1 px-1 z-10">
                <h3 className="text-sm font-semibold truncate mr-2" style={{ color: rc }}>{selectedDistItem.item_name}</h3>
                <button onClick={() => setSelectedDistItem(null)} className="text-(--g-52525b) hover:text-(--g-fafafa) shrink-0"><X className="w-4 h-4" /></button>
              </div>
              {recipients.length === 0 ? (
                <p className="text-xs text-(--g-71717a) text-center py-6">{tr("No recipients found.")}</p>
              ) : (
                <div className="space-y-1.5">
                  {recipients.map(r => {
                    const m = members.find(m => m.id === r.member_id || m.name.toLowerCase().trim() === r.player_name.toLowerCase().trim());
                    const cc = (m?.class && classColors[m.class?.toLowerCase().trim() ?? ""]) || "#a1a1aa";
                    const ci = m?.class && classIcons[m.class?.toLowerCase().trim() ?? ""];
                    const CIcon = ci ? getClassIcon(ci) : null;
                    const g = m?.guild_id ? guilds.find(g => g.id === m.guild_id) : null;
                    const gc = g ? guildColor(g.name) : null;
                    return (
                      <div key={r.member_id} className="flex items-center gap-2 p-2 rounded-lg bg-(--g-18181b) border border-(--g-27272a)">
                        <div className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-[11px] font-bold" style={{ backgroundColor: cc + "20" }}>
                          {CIcon ? <CIcon className="w-3.5 h-3.5" style={{ color: cc }} /> : <span style={{ color: cc }}>{r.player_name[0]}</span>}
                        </div>
                        <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <p className="text-xs truncate" style={{ color: cc }}>{r.player_name}</p>
                          {gc && g && (
                            <span className={`flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded border shrink-0 ${gc.bg} ${gc.text} ${gc.border}`}>
                              <Shield className="w-2.5 h-2.5" />
                              {g.name}
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-mono font-semibold text-(--g-fafafa) shrink-0">{trj("x{quantity}", { quantity: r.quantity })}</p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* ── Delete Confirmation Modal ── */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => setDeleteConfirm(null)}>
          <div className="bg-(--g-09090b) border border-(--g-27272a) rounded-xl p-5 w-full max-w-2xl mx-4 max-h-[90dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-semibold text-red-400 flex items-center gap-2">
                <Trash2 className="w-4 h-4" />{tr("Delete Distribution")}</h3>
              <button onClick={() => setDeleteConfirm(null)} className="text-(--g-52525b) hover:text-(--g-fafafa)"><X className="w-4 h-4" /></button>
            </div>
            <p className="text-xs text-(--g-a1a1aa) mb-3">{tr("This will permanently remove the distribution record for")}{" "}<span className="text-(--g-fafafa) font-medium">{deleteConfirm.itemName}</span>.
            </p>
            <div className="bg-red-400/10 border border-red-400/20 rounded-lg p-3 mb-4">
              <p className="text-[11px] text-red-300/80 leading-relaxed">{tr("Make sure this item has been properly distributed to the recipient before deleting. This action cannot be undone.")}</p>
            </div>
            <div className="mb-4">
              <label className="text-[11px] text-(--g-71717a) uppercase tracking-wider">{tr("Type the item name to confirm")}</label>
              <input
                value={deleteConfirmName}
                onChange={(e) => setDeleteConfirmName(e.target.value)}
                placeholder={deleteConfirm.itemName}
                className="w-full mt-1 px-3 py-2 bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-sm text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-red-400/50"
                autoFocus
              />
            </div>
            <button
              onClick={() => {
                if (deleteConfirmName.toLowerCase().trim() === deleteConfirm.itemName.toLowerCase().trim()) {
                  deleteDistMutation.mutate({ distId: deleteConfirm.distId, auctionId: deleteConfirm.auctionId });
                  setDeleteConfirm(null);
                }
              }}
              disabled={deleteConfirmName.toLowerCase() !== deleteConfirm.itemName.toLowerCase() || deleteDistMutation.isPending}
              className="w-full py-2 bg-red-500 text-white rounded-lg text-sm font-semibold hover:bg-red-600 transition disabled:opacity-30 flex items-center justify-center gap-2"
            >
              {deleteDistMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              {deleteDistMutation.isPending ? tr("Deleting...") : tr("Delete Distribution")}
            </button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={deleteCollectionTarget !== null}
        title={tr("Delete Collection")}
        message={tr("This will permanently delete the collection and all its item assignments. Ownership data will be lost.")}
        confirmLabel={tr("Delete Collection")}
        confirmText={deleteCollectionTarget?.name ?? ""}
        variant="danger"
        onConfirm={() => {
          if (deleteCollectionTarget) {
            deleteCollection(deleteCollectionTarget.id, serverId!, deleteCollectionTarget.name).then(() => {
              queryClient.invalidateQueries({ queryKey: ["collections", serverId] });
            });
            setDeleteCollectionTarget(null);
          }
        }}
        onCancel={() => setDeleteCollectionTarget(null)}
      />

      {/* Delete Pending Item Confirm */}
      <ConfirmDialog
        open={deleteItemTarget !== null}
        title={tr("Delete Pending Item")}
        message={tr("This will permanently delete \"{name}\". This action cannot be undone.", { name: deleteItemTarget?.name })}
        confirmLabel={tr("Delete Item")}
        confirmText={deleteItemTarget?.name ?? ""}
        variant="danger"
        onConfirm={() => {
          if (deleteItemTarget) {
            deleteItemMutation.mutate({ itemId: deleteItemTarget.id, itemName: deleteItemTarget.name });
            setDeleteItemTarget(null);
          }
        }}
        onCancel={() => setDeleteItemTarget(null)}
      />

      {/* ── Matrix Distribute Modal ── */}
      {matrixDistributePlayer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => setMatrixDistributePlayer(null)}>
          <div className="bg-(--g-09090b) border border-(--g-27272a) rounded-xl p-5 w-full max-w-xs mx-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-(--g-fafafa)">{trj("Distribute to {name}", { name: matrixDistributePlayer.name })}</h3>
              <button onClick={() => setMatrixDistributePlayer(null)} className="text-(--g-52525b) hover:text-(--g-fafafa)"><X className="w-4 h-4" /></button>
            </div>
            <div className="relative">
              <Search className="w-3 h-3 text-(--g-52525b) absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={matrixDistributeSearch}
                onChange={(e) => setMatrixDistributeSearch(e.target.value)}
                placeholder={tr("Search item to distribute...")}
                autoFocus
                className="w-full pl-8 pr-3 py-2 text-xs bg-(--g-18181b) border border-(--g-27272a) rounded-lg text-(--g-fafafa) placeholder:text-(--g-52525b) focus:outline-none focus:border-(--g-3f3f46)"
              />
            </div>
            <div className="max-h-48 overflow-y-auto space-y-0.5">
              {(() => {
                const q = matrixDistributeSearch.toLowerCase();
                const filtered = items.filter(i => i.name.toLowerCase().includes(q)).slice(0, 15);
                return filtered.length === 0 ? (
                  <p className="text-xs text-(--g-52525b) text-center py-4">{tr("No items found.")}</p>
                ) : filtered.map(item => {
                  const rc = item.rarity ? colorMap[item.rarity.toLowerCase() as ItemRarity] : "#a1a1aa";
                  return (
                    <button
                      key={item.id}
                      onClick={async () => {
                        try {
                          await createDistribution({
                            server_id: serverId!,
                            item_id: item.id,
                            member_id: matrixDistributePlayer.memberId,
                            player_name: matrixDistributePlayer.name,
                            quantity: 1,
                            reason: "",
                            distributed_by: user?.id,
                          }, item.name);
                          queryClient.invalidateQueries({ queryKey: ["distributions", serverId] });
                          queryClient.invalidateQueries({ queryKey: ["allDists", serverId] });
                          queryClient.invalidateQueries({ queryKey: ["manualOwnership", selectedCollection] });
                          queryClient.invalidateQueries({ queryKey: ["itemDistributionStats", serverId] });
                          queryClient.invalidateQueries({ queryKey: ["topRecipients", serverId] });
                          queryClient.invalidateQueries({ queryKey: ["distSearch", serverId] });
                          reloadDistHistory();
                          toast("success", `${item.name} → ${matrixDistributePlayer.name}`);
                          setMatrixDistributePlayer(null);
                        } catch (err: any) {
                          toast("error", err?.message ?? tr("Failed to distribute"));
                        }
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-(--g-18181b) transition text-left"
                    >
                      {item.image_url && <img src={item.image_url} alt="" className="w-6 h-6 rounded object-cover shrink-0" />}
                      <span className="text-xs font-medium truncate" style={{ color: rc }}>{item.name}</span>
                    </button>
                  );
                });
              })()}
            </div>
          </div>
        </div>
      )}
        </>
      )}

    </div>
  );
}

// ── Item Trend Chart (Inventory Analytics) ──────────────────

function ItemTrendChart({ dates, series }: {
  dates: string[];
  series: { label: string; color: string; data: { date: string; count: number }[] }[];
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerW, setContainerW] = useState(800);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setContainerW(entry.contentRect.width);
    });
    ro.observe(el);
    setContainerW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const W = Math.max(containerW || 800, 400);
  const isNarrow = W < 600;
  const H = isNarrow ? 270 : 210;
  const fontSize = isNarrow ? 12 : 10;
  const fontSizeSm = isNarrow ? 11 : 9;
  const fontSizeXs = isNarrow ? 9 : 7;
  const dotR = isNarrow ? 5 : 3.5;
  const strokeW = isNarrow ? 2.5 : 2;
  const hitR = isNarrow ? 28 : 20;
  const padL = 50, padR = isNarrow ? 10 : 20, padT = 22, padB = isNarrow ? 40 : 32;
  const chartW = W - padL - padR, chartH = H - padT - padB;
  const n = dates.length;
  const maxCount = Math.max(1, ...series.flatMap(s => s.data.map(d => d.count)));
  const xFor = (i: number) => padL + (n > 1 ? (i / (n - 1)) * chartW : chartW / 2);
  const yFor = (c: number) => padT + chartH - (c / maxCount) * chartH;
  const xLabelInterval = Math.max(1, Math.ceil(n / 7));

  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showTip = useCallback((i: number) => {
    if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null; }
    setHoverIdx(i);
  }, []);
  const hideTip = useCallback(() => {
    hideTimer.current = setTimeout(() => setHoverIdx(null), 150);
  }, []);
  const cancelHide = useCallback(() => {
    if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null; }
  }, []);

  const maxAtIdx = hoverIdx != null ? Math.max(...series.map(s => s.data[hoverIdx]?.count ?? 0), 1) : 0;
  const tooltipPct = hoverIdx != null
    ? { left: `${(xFor(hoverIdx) / W) * 100}%`, top: `${(yFor(maxAtIdx) / H) * 100}%` }
    : null;

  return (
    <div ref={containerRef} className="relative">
      {/* Legend */}
      <div className="flex flex-wrap gap-x-4 gap-y-1 mb-2">
        {series.map((s, si) => (
          <div key={si} className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
            <span className="text-[11px] text-(--g-a1a1aa)">{s.label}</span>
          </div>
        ))}
      </div>

      {/* Tooltip */}
      {hoverIdx != null && tooltipPct && (
        <div className={`absolute z-20 pointer-events-auto ${hoverIdx > n * 0.7 ? "right-0" : hoverIdx < n * 0.15 ? "left-0" : "-translate-x-1/2"}`}
          style={hoverIdx > n * 0.7
            ? { right: `${100 - parseFloat(tooltipPct.left)}%`, bottom: `${100 - parseFloat(tooltipPct.top)}%` }
            : hoverIdx < n * 0.15
            ? { left: `${Math.max(0, parseFloat(tooltipPct.left) - 2)}%`, bottom: `${100 - parseFloat(tooltipPct.top)}%` }
            : { left: tooltipPct.left, bottom: `${100 - parseFloat(tooltipPct.top)}%` }
          }
          onMouseEnter={cancelHide} onMouseLeave={hideTip}>
          <div className="bg-(--g-18181b) border border-(--g-3f3f46) rounded-lg px-3 py-2 text-[11px] shadow-xl max-w-[200px]" style={{ transform: "translateY(-12px)" }}>
            <div className="text-(--g-a1a1aa) text-[11px] mb-1.5 pb-1 border-b border-(--g-27272a)">{dates[hoverIdx]}</div>
            <div className="space-y-0.5">
              {series.map((s, si) => {
                const cnt = s.data[hoverIdx]?.count ?? 0;
                if (cnt === 0) return null;
                return (
                  <div key={si} className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
                    <span className="text-(--g-e4e4e7) text-[11px]">{s.label}</span>
                    <span className="text-(--g-a1a1aa) font-mono text-[11px] ml-auto">{cnt}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" preserveAspectRatio="xMidYMid meet">
        {/* Grid */}
        {[0, Math.round(maxCount / 2), maxCount].map((v, i) => {
          const y = yFor(v);
          return (
            <g key={`gy-${i}`}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#27272a" strokeWidth="1" />
              <text x={padL - 8} y={y + 4} textAnchor="end" fontSize={fontSize} fill="#52525b" fontFamily="monospace">{v}</text>
            </g>
          );
        })}
        {dates.map((d, i) => {
          if (i % xLabelInterval !== 0 && i !== n - 1) return null;
          return <text key={`gx-${i}`} x={xFor(i)} y={H - 4} textAnchor="middle" fontSize={fontSizeSm} fill="#52525b" fontFamily="monospace">{d.slice(5)}</text>;
        })}
        {/* Hover line */}
        {hoverIdx != null && (
          <line x1={xFor(hoverIdx)} y1={padT} x2={xFor(hoverIdx)} y2={padT + chartH} stroke="#3f3f46" strokeWidth="1" strokeDasharray="4 3" />
        )}
        {/* Area fills */}
        {series.map((s, si) => {
          const linePts = s.data.map((d, i) => `${xFor(i)},${yFor(d.count)}`).join(" ");
          const areaPts = n > 1 ? `${xFor(0)},${padT + chartH} ${linePts} ${xFor(n - 1)},${padT + chartH}` : "";
          return <polygon key={`area-${si}`} points={areaPts} fill={s.color} fillOpacity="0.12" className="trend-area" />;
        })}
        {/* Lines */}
        {n > 1 && series.map((s, si) => (
          <polyline key={`line-${si}`} points={s.data.map((d, i) => `${xFor(i)},${yFor(d.count)}`).join(" ")} fill="none" stroke={s.color} strokeWidth={strokeW} strokeLinejoin="round" className="trend-line" style={{ animationDelay: `${si * 0.2}s` }} />
        ))}
        {/* Dots */}
        {series.map((s, si) =>
          dates.map((_, i) => {
            const cnt = s.data[i]?.count ?? 0;
            if (cnt === 0) return null;
            return (
              <g key={`dp-${si}-${i}`}>
                <circle cx={xFor(i)} cy={yFor(cnt)} r={hitR} fill="transparent" onMouseEnter={() => showTip(i)} onMouseLeave={hideTip} onClick={() => hoverIdx === i ? setHoverIdx(null) : showTip(i)} style={{ cursor: "pointer" }} />
                <circle cx={xFor(i)} cy={yFor(cnt)} r={dotR} fill="#18181b" stroke={s.color} strokeWidth="1.5" className="trend-dot" style={{ animationDelay: `${0.8 + i * 0.03}s` }} />
              </g>
            );
          })
        )}
        <defs>
          <style>{`
            @keyframes dashDraw { to { stroke-dashoffset: 0; } }
            @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
            .trend-line { stroke-dasharray: 5000; stroke-dashoffset: 5000; animation: dashDraw 1.2s ease-out forwards; }
            .trend-area { opacity: 0; animation: fadeIn 0.6s ease-out 0.4s forwards; }
            .trend-dot { opacity: 0; animation: fadeIn 0.3s ease-out forwards; }
          `}</style>
        </defs>
      </svg>
    </div>
  );
}


