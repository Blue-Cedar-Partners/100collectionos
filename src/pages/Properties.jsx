import React, { useEffect, useRef, useState } from "react";
import { base44 } from "@/api/base44Client";
import { fetchAllProperties } from "@/lib/fetchAllProperties";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { createPageUrl } from "@/utils";
import { Plus, Building2, MapPin, Bed, Bath, Users as UsersIcon, Archive, RotateCcw, Sparkles, Link2, ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import StatusBadge from "../components/shared/StatusBadge";
import EmptyState from "../components/shared/EmptyState";
import PropertyFormModal from "../components/properties/PropertyFormModal";
import AddPropertyWithAiModal from "../components/properties/AddPropertyWithAiModal";
import SyncButton from "../components/shared/SyncButton";
import SyncToSupabaseButton from "../components/shared/SyncToSupabaseButton";
import PropertyFilters from "../components/shared/PropertyFilters";
import ArchiveConfirmModal from "../components/properties/ArchiveConfirmModal";
import { useToast } from "@/components/ui/use-toast";

const linkScansStarted = new Set();

export default function Properties() {
  const [filters, setFilters] = useState({ search: "", status: "all", partnerId: "all", partnerName: "all", propertyType: "all", onboardingStatus: "all", photoStatus: "all", minBedrooms: "all" });
  const [tab, setTab] = useState("active"); // "active" | "draft" | "archived" | "check-link"
  const [linkScan, setLinkScan] = useState({ running: false, checked: 0, total: null, error: null });
  const [linkScanKey, setLinkScanKey] = useState(0);
  const propertiesRef = useRef([]);
  const linkScanMounted = useRef(true);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [modalOpen, setModalOpen] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [editingProperty, setEditingProperty] = useState(null);
  const [archiveModal, setArchiveModal] = useState(null);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useToast();

  // Neon cms.properties is the source of truth for property info (portal + public site).
  const { data: cmsProperties = [], isLoading } = useQuery({
    queryKey: ["cms-properties"],
    queryFn: async () => {
      const { listCmsProperties } = await import("@/lib/cmsProperty");
      return listCmsProperties(null, null, 5000, { lite: true });
    },
  });
  // Base44 Property entities — fetched only for the entity ID (navigation to
  // PropertyDetail) and archive metadata (archived_at, archived_by_user_id).
  const { data: baseProperties = [], isFetched: basePropertiesFetched } = useQuery({
    queryKey: ["properties-b44"],
    queryFn: () => fetchAllProperties(),
  });
  const b44ByMatchKey = React.useMemo(() => {
    const m = new Map();
    for (const p of baseProperties) {
      const sbId = p.supabase_property_id;
      if (sbId && sbId !== "null" && sbId !== "undefined") m.set(`id:${sbId}`, p);
      m.set(`b44:${p.id}`, p);
      const url = p.vrm_url || p.listing_url;
      if (url) m.set(`url:${url}`, p);
    }
    return m;
  }, [baseProperties]);
  const properties = React.useMemo(() => cmsProperties.map((cms) => {
    const b44Id = cms.base44_property_id;
    const sbId = cms.supabase_property_id;
    const match =
      (b44Id && b44ByMatchKey.get(`b44:${b44Id}`)) ||
      (String(cms.id || "").startsWith("base44:") &&
        b44ByMatchKey.get(`b44:${String(cms.id).replace(/^base44:/, "")}`)) ||
      (sbId && b44ByMatchKey.get(`id:${sbId}`)) ||
      (cms.vrm_url && b44ByMatchKey.get(`url:${cms.vrm_url}`)) ||
      (cms.listing_url && b44ByMatchKey.get(`url:${cms.listing_url}`)) ||
      null;
    const displayName =
      match?.property_name ||
      cms.property_name ||
      cms.name ||
      match?.name ||
      "";
    return {
      ...cms,
      list_key: String(cms.id ?? cms.row_id ?? displayName),
      id: match?.id || cms.base44_property_id || cms.id,
      cms_id: cms.id,
      b44_id: match?.id || cms.base44_property_id || null,
      b44_created_date: match?.created_date || null,
      created_date: cms.created_at || cms.created_date || null,
      name: displayName,
      property_name: displayName,
      market: cms.market || cms.destination || match?.market || match?.destination || null,
      destination: cms.destination || cms.market || match?.destination || match?.market || null,
      sleeps: cms.sleeps || cms.occupancy || match?.sleeps || null,
      property_type: cms.property_type || cms.house_type || match?.property_type || null,
      // Prefer CMS status; fall back to Base44 archive/lifecycle when linked.
      status: cms.status || match?.status,
      archived_at:
        cms.archived_at ||
        match?.archived_at ||
        (match?.status === "inactive" ? "inactive" : null) ||
        (cms.status === "inactive" ? "inactive" : null),
      archived_by_user_id: cms.archived_by_user_id || match?.archived_by_user_id || null,
      supabase_property_id: sbId || null,
    };
  }), [cmsProperties, b44ByMatchKey]);
  propertiesRef.current = properties;

  const { data: partners = [] } = useQuery({
    queryKey: ["base44-partners"],
    queryFn: () => base44.entities.Partner.list('-created_date', 500),
    staleTime: 5 * 60 * 1000,
  });

  const normalizePartnerKey = React.useCallback((value) => (
    String(value || "")
      .toLowerCase()
      .replace(/[\u00a0]/g, " ")
      .replace(/[\u2018\u2019']/g, "")
      .replace(/[^a-z0-9]+/g, "")
      .trim()
  ), []);

  const inactivePartnerIds = React.useMemo(() => {
    const ids = new Set();
    for (const partner of partners) {
      if (String(partner.status || "").toLowerCase() !== "inactive") continue;
      if (partner.id) ids.add(String(partner.id));
      if (partner.portal_user_id) ids.add(String(partner.portal_user_id));
    }
    return ids;
  }, [partners]);

  const inactivePartnerKeys = React.useMemo(() => {
    const keys = new Set();
    for (const partner of partners) {
      if (String(partner.status || "").toLowerCase() !== "inactive") continue;
      for (const raw of [partner.partner_name, partner.company_name, partner.name]) {
        const key = normalizePartnerKey(raw);
        if (key) keys.add(key);
      }
    }
    return keys;
  }, [partners, normalizePartnerKey]);

  const isInactivePartnerProperty = React.useCallback((property) => {
    if (property?.partner_id && inactivePartnerIds.has(String(property.partner_id))) return true;
    const key = normalizePartnerKey(property?.partner_name);
    if (!key || inactivePartnerKeys.size === 0) return false;
    if (inactivePartnerKeys.has(key)) return true;
    for (const inactiveKey of inactivePartnerKeys) {
      if (key === inactiveKey) return true;
      if (key.startsWith(inactiveKey) || inactiveKey.startsWith(key)) return true;
    }
    return false;
  }, [inactivePartnerIds, inactivePartnerKeys, normalizePartnerKey]);

  // Archived tab includes true archives plus listings from inactive partners.
  const isEffectivelyArchived = React.useCallback(
    (property) => !!property?.archived_at || isInactivePartnerProperty(property),
    [isInactivePartnerProperty]
  );

  const isActiveProperty = React.useCallback(
    (property) =>
      !isEffectivelyArchived(property) &&
      String(property.status || "").toLowerCase() === "active",
    [isEffectivelyArchived]
  );

  const createMutation = useMutation({
    mutationFn: async (data) => {
      const { cms } = await import("@/lib/cms");
      return cms.create("properties", {
        ...data,
        name: data.property_name || data.name,
        property_name: data.property_name || data.name,
        destination: data.market || data.destination,
        market: data.market || data.destination,
        status: data.status || "draft",
        active: data.status === "active",
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["properties"] });
      queryClient.invalidateQueries({ queryKey: ["cms-properties"] });
    },
  });
  const updateMutation = useMutation({
    mutationFn: async ({ id, data }) => {
      const { cms } = await import("@/lib/cms");
      return cms.update("properties", id, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["properties"] });
      queryClient.invalidateQueries({ queryKey: ["cms-properties"] });
    },
  });

  const handleSave = async (formData) => {
    if (editingProperty) {
      await updateMutation.mutateAsync({
        id: editingProperty.cms_id || editingProperty.id,
        data: formData,
      });
    } else {
      await createMutation.mutateAsync(formData);
    }
    setEditingProperty(null);
  };

  useEffect(() => {
    linkScanMounted.current = true;
    return () => {
      linkScanMounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (tab !== "check-link" || isLoading || !basePropertiesFetched) return;
    if (linkScansStarted.has(linkScanKey)) return;
    linkScansStarted.add(linkScanKey);
    const ids = propertiesRef.current
      .filter((property) => isActiveProperty(property) && /^https?:\/\//i.test(property.vrm_url || ""))
      .map((property) => String(property.supabase_property_id || property.id));
    setLinkScan({ running: ids.length > 0, checked: 0, total: ids.length, error: null });

    (async () => {
      let checked = 0;
      for (let offset = 0; offset < ids.length; offset += 12) {
        const res = await base44.functions.invoke("checkPropertyLinks", { ids: ids.slice(offset, offset + 12) });
        const body = res?.data?.ok != null ? res.data : res?.ok != null ? res : res?.data;
        if (body?.error) throw new Error(typeof body.error === "string" ? body.error : "Link check failed");
        const results = Array.isArray(body?.results) ? body.results : [];
        checked = Math.min(offset + 12, ids.length);
        if (linkScanMounted.current) {
          setLinkScan({
            running: checked < ids.length,
            checked,
            total: ids.length,
            error: null,
          });
        }
        if (results.length) {
          queryClient.setQueryData(["cms-properties"], (prev) => {
            if (!Array.isArray(prev)) return prev;
            const byId = new Map(results.map((row) => [String(row.id), row]));
            return prev.map((property) => {
              const hit =
                byId.get(String(property.supabase_property_id)) ||
                byId.get(String(property.id)) ||
                byId.get(String(property.cms_id));
              if (!hit) return property;
              return {
                ...property,
                last_page_check_status: String(hit.status ?? ""),
                last_page_check_ok: hit.ok ? "true" : "false",
                last_page_check_at: hit.checked_at,
                last_page_check_final_url: hit.final_url,
              };
            });
          });
        }
      }
    })().catch((error) => {
      linkScansStarted.delete(linkScanKey);
      if (!linkScanMounted.current) return;
      setLinkScan((current) => ({
        ...current,
        running: false,
        error: error?.message || "Link check failed",
      }));
    });
  }, [tab, linkScanKey, isLoading, basePropertiesFetched, queryClient]);

  // Tab-based grouping: Active (default) / Draft (most recent) / Archived / Check Link
  const isBrokenLink = (property) => isActiveProperty(property) && String(property.last_page_check_status) === "404";
  const searchQuery = String(filters.search || "").trim().toLowerCase();
  // While searching, look across Active + Draft so status mismatches (e.g. Base44
  // active / propertiesbase44 draft) don't hide an exact name match.
  const searching = searchQuery.length > 0;

  const filtered = React.useMemo(() => {
    const searchTokens = searchQuery.split(/\s+/).filter(Boolean);
    const isSearching = searchTokens.length > 0;
    // Active/Draft exclude inactive-partner listings; those live under Archived.
    const tabBase = tab === "archived"
      ? properties.filter((p) => isEffectivelyArchived(p))
      : tab === "check-link"
        ? properties.filter((p) => isActiveProperty(p) && String(p.last_page_check_status) === "404")
        : properties.filter((p) => !isEffectivelyArchived(p));

    return tabBase
      .filter((p) => {
        const haystack = [
          p.property_name,
          p.name,
          p.market,
          p.destination,
          p.address,
          p.location_full,
          p.partner_name,
        ]
          .map((v) => String(v || "").toLowerCase())
          .join(" ");
        const matchesSearch =
          !isSearching || searchTokens.every((token) => haystack.includes(token));
        const matchesTab =
          tab === "archived" || tab === "check-link"
            ? true
            : isSearching
              // Search Active/Draft across both live statuses, still only active partners.
              ? ["active", "draft"].includes(String(p.status || "").toLowerCase())
              : String(p.status || "").toLowerCase() === tab;
        const matchesPartner =
          filters.partnerId === "all" ||
          String(p.partner_id || "") === String(filters.partnerId) ||
          (filters.partnerName !== "all" && p.partner_name === filters.partnerName);
        const matchesType =
          filters.propertyType === "all" ||
          p.property_type === filters.propertyType ||
          p.house_type === filters.propertyType;
        const matchesOnboarding =
          filters.onboardingStatus === "all" ||
          p.onboarding_status === filters.onboardingStatus;
        const matchesPhoto =
          filters.photoStatus === "all" || p.photography_status === filters.photoStatus;
        const matchesBeds =
          filters.minBedrooms === "all" ||
          (filters.minBedrooms === "6+"
            ? Number(p.bedrooms || 0) >= 6
            : Number(p.bedrooms || 0) >= parseInt(filters.minBedrooms, 10));
        return (
          matchesSearch &&
          matchesTab &&
          matchesPartner &&
          matchesType &&
          matchesOnboarding &&
          matchesPhoto &&
          matchesBeds
        );
      })
      .sort((a, b) => {
        const sortDate = (p) =>
          Math.max(
            new Date(p.created_date || 0).getTime(),
            new Date(p.b44_created_date || 0).getTime()
          );
        return sortDate(b) - sortDate(a);
      });
  }, [
    properties,
    tab,
    searchQuery,
    filters.partnerId,
    filters.partnerName,
    filters.propertyType,
    filters.onboardingStatus,
    filters.photoStatus,
    filters.minBedrooms,
    isEffectivelyArchived,
    isActiveProperty,
  ]);

  // Selection helpers
  const toggleSelect = (id) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };
  const clearSelection = () => setSelectedIds(new Set());
  const selectedProperties = filtered.filter(p => selectedIds.has(p.id));
  const allSelected = filtered.length > 0 && filtered.every(p => selectedIds.has(p.id));
  const selectAll = () => {
    if (allSelected) clearSelection();
    else setSelectedIds(new Set(filtered.map(p => p.id)));
  };

  // Archive / Restore
  const handleArchiveRestore = async (props, isRestore) => {
    const now = new Date().toISOString();
    const user = await base44.auth.me();
    const { cms } = await import("@/lib/cms");
    await Promise.all(props.map(async (p) => {
      const cmsTarget = p.cms_id || (p.b44_id ? `base44:${p.b44_id}` : null) || p.id;
      if (cmsTarget) {
        await cms.update("properties", cmsTarget, isRestore
          ? { status: "active", active: true, portal_visible: true, archived_at: null, archived_by_user_id: null }
          : { status: "inactive", active: false, archived_at: now, archived_by_user_id: user.id }
        ).catch(() => {});
      }
      if (p.b44_id) {
        await base44.entities.Property.update(p.b44_id, isRestore
          ? { status: "active", archived_at: null, archived_by_user_id: null }
          : { status: "inactive", archived_at: now, archived_by_user_id: user.id }
        );
      }
    }));
    queryClient.invalidateQueries({ queryKey: ["properties"] });
    queryClient.invalidateQueries({ queryKey: ["cms-properties"] });
    queryClient.invalidateQueries({ queryKey: ["property"] });
    queryClient.invalidateQueries({ queryKey: ["my-linked-properties-cms"] });
    const label = props.length === 1 ? `"${props[0].property_name}"` : `${props.length} properties`;
    toast({ title: `${isRestore ? "Restored" : "Archived"} ${label}` });
    clearSelection();
    setArchiveModal(null);
  };

  const selectedAllArchived = selectedProperties.length > 0 && selectedProperties.every(p => p.archived_at);
  const activeCount = properties.filter((p) => isActiveProperty(p)).length;
  const draftCount = properties.filter(
    (p) => !isEffectivelyArchived(p) && String(p.status || "").toLowerCase() === "draft"
  ).length;
  const archivedCount = properties.filter((p) => isEffectivelyArchived(p)).length;
  const brokenLinkCount = properties.filter(isBrokenLink).length;
  const tabLabel = tab === "check-link" ? "Check Link" : tab.charAt(0).toUpperCase() + tab.slice(1);

  return (
    <div className="space-y-5 animate-fade-up">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-gray-900">All Properties</h2>
          <p className="text-sm text-gray-500">
            {tab === "check-link"
              ? `${brokenLinkCount} ${brokenLinkCount === 1 ? "property has" : "properties have"} a 404 on the VRM link`
              : searching
                ? `Showing ${filtered.length} match${filtered.length === 1 ? "" : "es"} for “${filters.search.trim()}”`
                : `Showing ${filtered.length} ${tabLabel} ${filtered.length === 1 ? "property" : "properties"}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <SyncButton onSyncComplete={() => queryClient.invalidateQueries({ queryKey: ["properties"] })} />
          <SyncToSupabaseButton onSyncComplete={() => queryClient.invalidateQueries({ queryKey: ["properties"] })} />
          <Button onClick={() => setAiModalOpen(true)} variant="outline" className="border-[#C9A96E] text-[#A68B4B] hover:bg-[#FAF6EE]">
            <Sparkles className="w-4 h-4 mr-1.5" /> Add with AI
          </Button>
          <Button onClick={() => { setEditingProperty(null); setModalOpen(true); }} className="bg-[#0F172A] hover:bg-[#1E293B] text-white">
            <Plus className="w-4 h-4 mr-1.5" /> Add Property
          </Button>
        </div>
      </div>

      {/* Status tabs: Active (default) / Draft (most recent) / Archived */}
      <div className="flex items-center gap-1 border-b border-gray-200">
        {[{ id: "active", label: "Active", count: activeCount }, { id: "draft", label: "Draft", count: draftCount }, { id: "archived", label: "Archived", count: archivedCount }, { id: "check-link", label: "Check Link", count: brokenLinkCount }].map(t => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`relative px-4 py-2.5 text-sm font-medium transition-colors ${tab === t.id ? "text-[#0F172A]" : "text-gray-400 hover:text-gray-600"}`}
          >
            {t.label}
            <span className={`ml-1.5 text-xs ${tab === t.id ? "text-[#C9A96E]" : "text-gray-400"}`}>({t.count})</span>
            {tab === t.id && <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#C9A96E]" />}
          </button>
        ))}
      </div>

      <PropertyFilters
        partners={partners}
        value={filters}
        onChange={setFilters}
        hideStatusAndArchived
      />

      {tab === "check-link" && (
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 rounded-xl border border-gray-200 bg-white px-4 py-3">
          <div className="flex items-center gap-2 text-sm text-gray-600">
            {linkScan.running ? <Loader2 className="w-4 h-4 animate-spin text-[#C9A96E]" /> : <Link2 className="w-4 h-4 text-[#C9A96E]" />}
            <span>
              {linkScan.running
                ? `Checking VRM links${linkScan.total ? ` · ${linkScan.checked} of ${linkScan.total}` : "…"}`
                : linkScan.error
                  ? linkScan.error
                  : "VRM links checked. Properties below return a 404."}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setLinkScanKey((key) => key + 1)}
            disabled={linkScan.running}
            className="sm:ml-auto text-sm font-medium text-[#0F172A] border border-gray-200 rounded-lg px-3 py-1.5 hover:bg-gray-50 disabled:opacity-50"
          >
            Recheck
          </button>
        </div>
      )}

      {/* Bulk action bar */}
      {selectedIds.size > 0 && (
        <div className="flex items-center gap-3 bg-slate-800 text-white rounded-xl px-4 py-2.5 animate-fade-up">
          <span className="text-sm font-medium">{selectedIds.size} selected</span>
          <div className="flex-1" />
          <button
            onClick={() => setArchiveModal({ properties: selectedProperties, isRestore: selectedAllArchived })}
            className={`flex items-center gap-1.5 text-sm font-medium px-3 py-1.5 rounded-lg transition-colors ${selectedAllArchived ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-600 hover:bg-red-700"}`}
          >
            {selectedAllArchived ? <><RotateCcw className="w-4 h-4" /> Restore selected</> : <><Archive className="w-4 h-4" /> Archive selected</>}
          </button>
          <button onClick={clearSelection} className="text-sm text-slate-300 hover:text-white px-2 py-1.5">Cancel</button>
        </div>
      )}

      {/* Select all bar */}
      {filtered.length > 0 && (
        <div className="flex items-center gap-2 text-xs text-gray-500">
          <input type="checkbox" checked={allSelected} onChange={selectAll} className="w-4 h-4 rounded border-gray-300 cursor-pointer" />
          <button onClick={selectAll} className="hover:text-gray-700">
            {allSelected ? `All ${filtered.length} selected` : `Select all (${filtered.length})`}
          </button>
          {selectedIds.size > 0 && (
            <button onClick={clearSelection} className="ml-2 text-gray-400 hover:text-gray-600">Clear selection</button>
          )}
        </div>
      )}

      {filtered.length === 0 && !isLoading ? (
        tab === "check-link" ? (
          <EmptyState
            icon={Link2}
            title={linkScan.running ? "Checking VRM links" : "No broken VRM links"}
            description={linkScan.running ? "Properties that return a 404 will show up here as the check finishes." : "Every checked VRM URL is responding."}
          />
        ) : (
          <EmptyState icon={Building2} title="No properties found" description="Add your first property" actionLabel="Add Property" onAction={() => setModalOpen(true)} />
        )
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map(p => (
            <div
              key={p.list_key || p.supabase_property_id || p.id}
              onClick={() => navigate(createPageUrl("PropertyDetail") + `?id=${p.id}`)}
              className={`bg-white rounded-xl border border-gray-100 p-5 hover:shadow-md transition-all duration-300 cursor-pointer group relative ${isEffectivelyArchived(p) ? "opacity-60" : ""}`}
            >
              <input
                type="checkbox"
                checked={selectedIds.has(p.id)}
                onClick={e => e.stopPropagation()}
                onChange={() => toggleSelect(p.id)}
                className="absolute top-3 left-3 w-4 h-4 rounded border-gray-300 cursor-pointer z-10"
              />
              <div className="flex items-start justify-between mb-3 pl-6">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-sm font-semibold text-gray-900 group-hover:text-[#C9A96E] transition-colors">{p.property_name}</h3>
                    {p.archived_at && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded-full">
                        <Archive className="w-2.5 h-2.5" /> Archived
                      </span>
                    )}
                    {!p.archived_at && isInactivePartnerProperty(p) && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded-full">
                        Inactive partner
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-400 mt-0.5">{p.partner_name || "No partner"}</p>
                </div>
                <StatusBadge status={p.status} />
              </div>
              {tab === "check-link" && p.vrm_url && (
                <a
                  href={p.vrm_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="flex items-start gap-1.5 text-xs text-red-600 hover:underline mb-3 break-all"
                >
                  <ExternalLink className="w-3 h-3 mt-0.5 shrink-0" /> {p.vrm_url}
                </a>
              )}
              {p.address && (
                <div className="flex items-center gap-1.5 text-xs text-gray-500 mb-3">
                  <MapPin className="w-3 h-3" /> {p.address}
                </div>
              )}
              <div className="flex items-center gap-4 text-xs text-gray-500">
                {p.bedrooms && <span className="flex items-center gap-1"><Bed className="w-3 h-3" /> {p.bedrooms} BD</span>}
                {p.bathrooms && <span className="flex items-center gap-1"><Bath className="w-3 h-3" /> {p.bathrooms} BA</span>}
                {p.sleeps && <span className="flex items-center gap-1"><UsersIcon className="w-3 h-3" /> Sleeps {p.sleeps}</span>}
                {p.market && <span className="ml-auto text-[#C9A96E]">{p.market}</span>}
              </div>
              {/* Archive / Restore action */}
              <button
                onClick={e => { e.stopPropagation(); setArchiveModal({ properties: [p], isRestore: !!p.archived_at }); }}
                className={`absolute bottom-3 right-3 p-1.5 rounded-lg transition-colors ${p.archived_at ? "text-emerald-500 hover:bg-emerald-50" : "text-gray-300 hover:text-red-500 hover:bg-red-50"}`}
                title={p.archived_at ? "Restore" : "Archive"}
              >
                {p.archived_at ? <RotateCcw className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
              </button>
            </div>
          ))}
        </div>
      )}

      <PropertyFormModal open={modalOpen} onOpenChange={setModalOpen} property={editingProperty} partners={partners} onSave={handleSave} />
      <AddPropertyWithAiModal
        open={aiModalOpen}
        onOpenChange={setAiModalOpen}
        partners={partners}
        onCreated={() => {
          queryClient.invalidateQueries({ queryKey: ["properties"] });
          queryClient.invalidateQueries({ queryKey: ["propertiesbase44"] });
        }}
      />

      {archiveModal && (
        <ArchiveConfirmModal
          properties={archiveModal.properties}
          isRestore={archiveModal.isRestore}
          onClose={() => setArchiveModal(null)}
          onConfirm={() => handleArchiveRestore(archiveModal.properties, archiveModal.isRestore)}
        />
      )}
    </div>
  );
}