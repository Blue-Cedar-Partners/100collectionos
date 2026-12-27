import React, { useState, useCallback, useEffect, useRef } from "react";
import { sb, imageUrlFromMetadata, normalizeStorageUrl } from "@/lib/supabase";
import { getImageUrl } from "@/lib/imageUrl";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { createPageUrl } from "@/utils";
import {
  ArrowLeft, MapPin, ExternalLink, Link as LinkIcon, Check, X, Archive, RotateCcw, Sparkles
} from "lucide-react";
import { usePropertyAltTexts, buildAltTextMap, getGalleryAlt, resolveSavedAlt } from "@/hooks/usePropertyAltTexts";
import { useToast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useExistingMarkets } from "../components/shared/MarketSelect";
import RelatedEntitiesTab from "../components/partners/RelatedEntitiesTab";
import PropertyImagesTab from "../components/properties/PropertyImagesTab";
import { usePropertyImages } from "@/hooks/usePropertyImages";
import ArchiveConfirmModal from "../components/properties/ArchiveConfirmModal";
import RewritePropertyTextDialog from "../components/properties/RewritePropertyTextDialog";
import PropertyListingDetailsEditor from "../components/portal/PropertyListingDetailsEditor";
import PetFriendlyToggle from "../components/properties/PetFriendlyToggle";
import { asPlainObject, reviewsForSync } from "@/lib/enrichedPropertyContent";
import {
  CMS_CLEARABLE_TEXT_FIELDS,
  expandCmsPropertyTextAliases,
} from "@/lib/cmsPropertyText";
import { normalizeCmsProperty } from "@/lib/cmsProperty";
import {
  cmsStoredCount,
  parseCountFieldSave,
  scrapedCountHint,
  scrapedCountsFromNotes,
  storedCountDisplay,
} from "@/lib/propertyCountFields";
import { format } from "date-fns";
import { useMemo } from "react";
import SeoCharCount, { SEO_DESCRIPTION_LIMIT, SEO_TITLE_LIMIT } from "@/components/admin/SeoCharCount";

/** Street address editor with geocode status — used on admin Property Detail. */
function AddressGeocodeField({ value, latitude, longitude, saving, onSave }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");

  const start = () => {
    setDraft(value ?? "");
    setEditing(true);
  };

  const cancel = () => setEditing(false);

  const commit = async () => {
    try {
      await onSave(draft === "" ? null : draft.trim());
      setEditing(false);
    } catch {
      /* toast handled by caller; keep editing open */
    }
  };

  const hasCoords = latitude != null && longitude != null && latitude !== "" && longitude !== "";

  if (editing) {
    return (
      <div className="rounded-lg border border-[#C9A96E]/40 bg-[#C9A96E]/5 p-3">
        <p className="text-xs font-medium text-gray-600 mb-1.5 flex items-center gap-1.5">
          <MapPin className="w-3.5 h-3.5 text-[#C9A96E]" />
          Street address
        </p>
        <Input
          autoFocus
          value={draft}
          disabled={saving}
          placeholder="e.g. 144 Anderson Way, Mineral, VA 23117"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") cancel();
          }}
          className="text-sm"
        />
        <div className="flex items-center gap-2 mt-2">
          <button
            type="button"
            disabled={saving}
            onClick={commit}
            className="flex items-center gap-1 text-xs font-medium text-white bg-[#0D1B2A] hover:bg-[#1a2d42] disabled:opacity-60 px-3 py-1.5 rounded-md"
          >
            {saving ? "Geocoding…" : "Save & geocode"}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={cancel}
            className="text-xs text-gray-500 hover:text-gray-700 px-2 py-1.5"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="group cursor-pointer rounded-lg border border-transparent hover:border-dashed hover:border-gray-300 p-2 -m-2 transition-all"
      onClick={start}
    >
      <p className="text-xs text-gray-500 mb-0.5 flex items-center gap-1.5">
        <MapPin className="w-3.5 h-3.5" />
        Street address
      </p>
      <p className={`text-sm font-medium ${value ? "text-gray-900" : "text-[#C9A96E] italic"}`}>
        {value || "Click to add street address…"}
      </p>
      <p className="text-[11px] text-gray-400 mt-0.5">
        {saving
          ? "Geocoding…"
          : hasCoords
            ? `Map · ${Number(latitude).toFixed(5)}, ${Number(longitude).toFixed(5)}`
            : value
              ? "Saved — no map match yet (will retry Mapbox on next save)"
              : "Address is geocoded on save for maps"}
      </p>
    </div>
  );
}

// Inline editable field component
function EditableField({ label, value, onSave, type = "text", options = null, multiline = false, rows = 6, className = "", placeholder = "", charLimit = null }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");

  const start = () => { setDraft(value ?? ""); setEditing(true); };
  const cancel = () => setEditing(false);
  const save = () => { onSave(draft === "" ? null : draft); setEditing(false); };
  const emptyDisplay = placeholder || "—";
  const counted = editing ? draft : value;
  const hasValue = value != null && value !== "";

  const labelRow = (marginClass) => {
    if (charLimit == null) {
      return label ? <p className={`text-xs text-gray-500 ${marginClass}`}>{label}</p> : null;
    }
    return (
      <div className={`flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 ${marginClass}`}>
        {label ? <p className="text-xs text-gray-500">{label}</p> : <span />}
        <SeoCharCount value={counted} limit={charLimit} />
      </div>
    );
  };

  if (editing) {
    return (
      <div className={className}>
        {labelRow("mb-1")}
        {multiline ? (
          <div className="space-y-1">
            <Textarea
              autoFocus
              value={draft}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => { if (e.key === "Escape") cancel(); }}
              rows={rows}
              placeholder={placeholder || undefined}
              className="text-sm py-1.5 px-2 resize-y"
            />
            <div className="flex items-center gap-1">
              <button onClick={save} className="flex items-center gap-1 text-xs text-green-600 hover:text-green-700 px-2 py-0.5"><Check className="w-3.5 h-3.5" /> Save</button>
              <button onClick={cancel} className="flex items-center gap-1 text-xs text-gray-400 hover:text-gray-600 px-2 py-0.5"><X className="w-3.5 h-3.5" /> Cancel</button>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            {options ? (
              <Select value={draft} onValueChange={(v) => { onSave(v); setEditing(false); }}>
                <SelectTrigger className="h-7 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {options.map(o => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <>
                <Input
                  autoFocus
                  type={type}
                  value={draft}
                  onChange={e => setDraft(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter") save(); if (e.key === "Escape") cancel(); }}
                  placeholder={placeholder || undefined}
                  className="h-7 text-sm py-0 px-2"
                />
                <button onClick={save} className="p-1 text-green-600 hover:text-green-700"><Check className="w-3.5 h-3.5" /></button>
                <button onClick={cancel} className="p-1 text-gray-400 hover:text-gray-600"><X className="w-3.5 h-3.5" /></button>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`group cursor-pointer ${className}`} onClick={start}>
      {labelRow("mb-0.5")}
      <p className={`text-sm font-medium mt-0.5 border-b border-transparent group-hover:border-dashed group-hover:border-gray-300 transition-all ${hasValue ? "text-gray-900" : "text-gray-300 italic"} ${multiline ? "whitespace-pre-wrap" : ""}`}>
        {options ? (options.find(o => o.value === value)?.label ?? value ?? "—") : (hasValue ? value : emptyDisplay)}
      </p>
    </div>
  );
}

function ScrapedCountHint({ stored, scraped, onUse }) {
  const hint = scrapedCountHint(stored, scraped);
  if (hint == null) return null;
  return (
    <div className="mt-1" onClick={(e) => e.stopPropagation()}>
      <p className="text-[11px] text-amber-700">Not saved. Scraped listing has {hint}.</p>
      <button
        type="button"
        onClick={onUse}
        className="text-[11px] font-medium text-[#0D1B2A] hover:underline"
      >
        Use scraped: {hint}
      </button>
    </div>
  );
}

function EditableSlug({ label, prefix, value, onSave, className = "" }) {
  const [editing, setEditing] = useState(false);
  const slug = value && prefix && value.startsWith(prefix) ? value.slice(prefix.length) : (value || "");
  const [draft, setDraft] = useState(slug);

  const start = () => { setDraft(slug); setEditing(true); };
  const cancel = () => setEditing(false);
  const save = () => { onSave(prefix + draft); setEditing(false); };

  if (editing) {
    return (
      <div className={className}>
        {label && <p className="text-xs text-gray-500 mb-1">{label}</p>}
        <div className="flex items-center gap-1">
          <span className="text-sm text-gray-400 whitespace-nowrap shrink-0">{prefix}</span>
          <Input
            autoFocus
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") save(); if (e.key === "Escape") cancel(); }}
            className="h-7 text-sm py-0 px-2"
          />
          <button onClick={save} className="p-1 text-green-600 hover:text-green-700"><Check className="w-3.5 h-3.5" /></button>
          <button onClick={cancel} className="p-1 text-gray-400 hover:text-gray-600"><X className="w-3.5 h-3.5" /></button>
        </div>
      </div>
    );
  }

  return (
    <div className={`group cursor-pointer ${className}`} onClick={start}>
      {label && <p className="text-xs text-gray-500 mb-0.5">{label}</p>}
      <p className={`text-sm font-medium mt-0.5 border-b border-transparent group-hover:border-dashed group-hover:border-gray-300 transition-all break-all ${slug ? "text-gray-900" : "text-gray-300 italic"}`}>
        {prefix}<span className="font-semibold">{slug || "—"}</span>
      </p>
    </div>
  );
}

// Fields that exist on both the Supabase propertiesbase44 row and the Base44
// Property entity under the same name. Inline edits saved to Supabase (source
// of truth) are mirrored to the Base44 entity so Base44-backed views — e.g.
// PartnerDetail's Properties tab, which reads base44.entities.Property — stay
// in sync instead of showing a stale market/value after a save.
const MIRROR_FIELDS = new Set([
  "property_name", "market", "address", "property_type", "bedrooms",
  "bathrooms", "half_bathrooms", "sleeps", "status", "onboarding_status", "photography_status",
  "launch_date", "vrm_url", "listing_url", "portal_visible", "excerpt", "text",
  "seo_title", "seo_description", "headline",
  "unique_feature", "why_onehundred", "amenities", "internal_notes",
  "partner_name", "partner_id", "latitude", "longitude",
]);

export default function PropertyDetail() {
  const urlParams = new URLSearchParams(window.location.search);
  const propertyId = urlParams.get("id");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [archiveModal, setArchiveModal] = useState(null);
  const [rewriteTextOpen, setRewriteTextOpen] = useState(false);
  const [checkingListingUrl, setCheckingListingUrl] = useState(false);
  const [currentUser, setCurrentUser] = useState(null);
  const marketOptions = useExistingMarkets().map(m => ({ value: m, label: m }));

  // Base44 entity — backbone for id, archive state, and related-entity joins.
  // May fail if the URL id is a Supabase UUID (no matching Base44 entity).
  const { data: baseProperty, isLoading: isLoadingBase } = useQuery({
    queryKey: ["property", propertyId],
    queryFn: async () => base44.entities.Property.get(propertyId),
    enabled: !!propertyId,
    retry: false,
  });

  // Neon cms.properties — source of truth for property content (portal + public site).
  const sbId = baseProperty?.supabase_property_id;
  const hasSbId = !!sbId && sbId !== "null" && sbId !== "undefined";
  const lookupUrl = baseProperty?.listing_url || baseProperty?.vrm_url;
  const cmsQueryKey = propertyId
    ? `cms:${propertyId}:${hasSbId ? sbId : lookupUrl || "none"}`
    : null;
  const { data: cmsPropertyRow, isLoading: isLoadingCms } = useQuery({
    queryKey: ["cms-property", cmsQueryKey],
    queryFn: async () => {
      const { getCmsProperty } = await import("@/lib/cmsProperty");
      return getCmsProperty([
        propertyId ? `base44:${propertyId}` : null,
        propertyId || null,
        hasSbId ? `supabase:${sbId}` : null,
        hasSbId ? String(sbId) : null,
        lookupUrl || null,
      ], {
        property_name: baseProperty?.property_name,
        name: baseProperty?.property_name,
        base44_property_id: propertyId,
        supabase_property_id: hasSbId ? String(sbId) : null,
      });
    },
    enabled: !!propertyId && !isLoadingBase,
  });

  // Keep a thin propertiesbase44 handle only for legacy gallery sync / ids.
  const supabaseProperty = cmsPropertyRow
    ? {
        ...cmsPropertyRow,
        id: cmsPropertyRow.supabase_property_id || cmsPropertyRow.id,
      }
    : null;
  const isLoadingSb = isLoadingCms;
  const sbQueryKey = cmsQueryKey;

  // Merge cms.properties content onto the Base44 entity for display/edit.
  // Lifecycle fields (status / active / portal_visible / offboarding / archive)
  // stay authoritative on the Base44 Property when present.
  const property = baseProperty
    ? (() => {
        const merged = { ...baseProperty };
        if (cmsPropertyRow) {
          const lifecycleKeys = new Set([
            "status",
            "active",
            "portal_visible",
            "archived_at",
            "archived_by_user_id",
            "offboarding_status",
            "offboarding_reason",
            "offboarding_initiated_at",
            "offboarding_initiated_by",
            "offboarding_approved_at",
            "offboarding_approved_by",
            "termination_date",
            "id",
            "supabase_property_id",
          ]);
          for (const [k, v] of Object.entries(cmsPropertyRow)) {
            if (lifecycleKeys.has(k)) continue;
            // CMS is source of truth for optional copy. Empty / null means the
            // admin cleared the field — do not keep a stale Base44 value.
            if (CMS_CLEARABLE_TEXT_FIELDS.has(k)) {
              merged[k] = v === "" ? null : v;
              continue;
            }
            if (v !== null && v !== undefined && v !== "") {
              if (
                (k === "propdescription" || k === "internal_notes") &&
                !asPlainObject(v) &&
                (asPlainObject(merged.propdescription) || asPlainObject(merged.internal_notes))
              ) {
                continue;
              }
              if (k === "reviews" && !reviewsForSync({ reviews: v }) && reviewsForSync({ reviews: merged.reviews ?? null })) {
                continue;
              }
              merged[k] = v;
            }
          }
        }
        merged.listing_url = baseProperty.listing_url || cmsPropertyRow?.listing_url;
        merged.vrm_url = cmsPropertyRow?.vrm_url || baseProperty.vrm_url;
        merged.status = baseProperty.status || cmsPropertyRow?.status || merged.status;
        merged.active = baseProperty.active ?? cmsPropertyRow?.active ?? merged.active;
        merged.portal_visible =
          baseProperty.portal_visible ?? cmsPropertyRow?.portal_visible ?? merged.portal_visible;
        merged.archived_at = baseProperty.archived_at ?? cmsPropertyRow?.archived_at;
        merged.archived_by_user_id = baseProperty.archived_by_user_id ?? cmsPropertyRow?.archived_by_user_id;
        merged.id = baseProperty.id;
        merged.supabase_property_id =
          baseProperty.supabase_property_id || cmsPropertyRow?.supabase_property_id;
        merged.cms_id = cmsPropertyRow?.id || (propertyId ? `base44:${propertyId}` : null);
        return merged;
      })()
    : cmsPropertyRow
      ? {
          ...cmsPropertyRow,
          id: cmsPropertyRow.base44_property_id || cmsPropertyRow.id || propertyId,
          cms_id: cmsPropertyRow.id,
          archived_at: cmsPropertyRow.archived_at || null,
          archived_by_user_id: cmsPropertyRow.archived_by_user_id || null,
        }
      : null;

  // Save an info field to cms.properties (source of truth).
  const save = useCallback((field) => async (value) => {
    const { cms } = await import("@/lib/cms");
    const cmsTarget =
      cmsPropertyRow?.id ||
      (propertyId ? `base44:${propertyId}` : null) ||
      (hasSbId ? `supabase:${sbId}` : null);

    const updateData = expandCmsPropertyTextAliases(
      field === "status"
        ? { status: value, active: value === "active", ...(value === "active" ? { portal_visible: true } : {}) }
        : { [field]: value }
    );
    // Keep common aliases in sync on CMS rows.
    if (field === "property_name") updateData.name = value;
    if (field === "market") updateData.destination = value;
    if (field === "listing_url") updateData.url = value;
    if (field === "sleeps") updateData.occupancy = value;
    if (field === "property_type") updateData.house_type = value;
    const mirrorData = MIRROR_FIELDS.has(field)
      ? expandCmsPropertyTextAliases({ [field]: value })
      : null;

    if (!cmsTarget && !cmsPropertyRow && !isLoadingCms) {
      const listingUrl = baseProperty?.listing_url || baseProperty?.vrm_url;
      const createData = {
        id: propertyId ? `base44:${propertyId}` : undefined,
        base44_property_id: propertyId || null,
        property_name: baseProperty?.property_name,
        name: baseProperty?.property_name,
        market: baseProperty?.market,
        destination: baseProperty?.market,
        listing_url: listingUrl,
        url: listingUrl,
        address: baseProperty?.address,
        bedrooms: baseProperty?.bedrooms,
        bathrooms: baseProperty?.bathrooms,
        half_bathrooms: baseProperty?.half_bathrooms,
        sleeps: baseProperty?.sleeps,
        occupancy: baseProperty?.sleeps,
        property_type: baseProperty?.property_type,
        house_type: baseProperty?.property_type,
        status: baseProperty?.status || "draft",
        active: (baseProperty?.status || "draft") === "active",
        partner_name: baseProperty?.partner_name,
        partner_id: baseProperty?.partner_id,
        portal_visible: true,
        onboarding_status: baseProperty?.onboarding_status || "not_started",
        photography_status: baseProperty?.photography_status || "not_started",
        launch_date: baseProperty?.launch_date,
        excerpt: baseProperty?.excerpt,
        unique_feature: baseProperty?.unique_feature,
        [field]: value,
      };
      const created = await cms.create("properties", expandCmsPropertyTextAliases(createData));
      const newRow = created?.item || created;
      if (newRow?.id && propertyId) {
        await base44.entities.Property.update(propertyId, {
          ...(hasSbId ? {} : {}),
          ...(mirrorData || {}),
        });
      }
      queryClient.invalidateQueries({ queryKey: ["cms-property"] });
      queryClient.invalidateQueries({ queryKey: ["cms-properties"] });
      queryClient.invalidateQueries({ queryKey: ["property", propertyId] });
      queryClient.invalidateQueries({ queryKey: ["partner-properties"] });
      return;
    }

    if (cmsTarget) {
      const updated = await cms.update("properties", cmsTarget, updateData);
      const row = normalizeCmsProperty(updated?.item || updated);
      if (row) {
        queryClient.setQueryData(["cms-property", cmsQueryKey], (prev) => ({
          ...(prev || {}),
          ...row,
          property_name: row.property_name || row.name,
          market: row.market || row.destination,
        }));
      }
      queryClient.invalidateQueries({ queryKey: ["cms-properties"] });
    }

    // Mirror to Base44 for partner-tab / archive joins.
    if (baseProperty && mirrorData) {
      try {
        await base44.entities.Property.update(propertyId, mirrorData);
        queryClient.invalidateQueries({ queryKey: ["property", propertyId] });
        queryClient.invalidateQueries({ queryKey: ["partner-properties"] });
        queryClient.invalidateQueries({ queryKey: ["cms-property"] });
      } catch {}
    }
  }, [hasSbId, sbId, cmsQueryKey, cmsPropertyRow, propertyId, queryClient, baseProperty, isLoadingCms]);

  const saveCount = useCallback((field) => async (value) => {
    const parsed = parseCountFieldSave(value);
    if (!parsed.ok) {
      toast({
        variant: "destructive",
        title: "Invalid number",
        description: "Enter a number, or leave the field blank to clear it.",
      });
      return;
    }
    await save(field)(parsed.value);
  }, [save, toast]);

  // Save address + geocode (Nominatim → Mapbox) onto Base44 Property and propertiesbase44.
  const [isGeocoding, setIsGeocoding] = useState(false);
  const saveAddress = useCallback(async (value) => {
    setIsGeocoding(true);
    try {
      let body = null;

      if (baseProperty?.id) {
        const res = await base44.functions.invoke("geocodePropertyAddress", {
          property_id: baseProperty.id || propertyId,
          address: value,
        });
        body = res?.data || res;
        if (body?.error) throw new Error(body.error);
      } else {
        // Supabase-only property (URL id is not a Base44 Property) — update via content API.
        const res = await base44.functions.invoke("updatePropertyContent", {
          supabaseRowId: hasSbId ? sbId : supabaseProperty?.id || propertyId,
          supabaseUrl: lookupUrl || undefined,
          fields: { address: value || null },
        });
        body = res?.data || res;
        if (body?.error) throw new Error(body.error);
      }

      const lat = body?.latitude ?? null;
      const lng = body?.longitude ?? null;
      const geocoded = !!(body?.geocoded || body?.results?.geocoded || (lat != null && lng != null));
      const via = body?.provider || body?.results?.geocode_provider;

      // Optimistic cache so coords show immediately
      queryClient.setQueryData(["property", propertyId], (prev) =>
        prev ? { ...prev, address: value || null, latitude: lat, longitude: lng } : prev
      );
      queryClient.setQueryData(["supabase-property", sbQueryKey], (prev) =>
        prev ? { ...prev, address: value || null, latitude: lat, longitude: lng } : prev
      );

      if (geocoded) {
        toast({
          title: "Address saved",
          description: `Geocoded${via ? ` via ${via}` : ""} to ${lat}, ${lng}.`,
        });
      } else if (value) {
        toast({ title: "Address saved", description: "No geocode match found for that address." });
      } else {
        toast({ title: "Address cleared" });
      }

      queryClient.invalidateQueries({ queryKey: ["property", propertyId] });
      queryClient.invalidateQueries({ queryKey: ["supabase-property"] });
      queryClient.invalidateQueries({ queryKey: ["propertiesbase44"] });
      queryClient.invalidateQueries({ queryKey: ["partner-properties"] });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Address save failed",
        description: err?.response?.data?.error || err?.message || "Please try again.",
      });
      throw err;
    } finally {
      setIsGeocoding(false);
    }
  }, [baseProperty?.id, propertyId, hasSbId, sbId, supabaseProperty?.id, lookupUrl, sbQueryKey, queryClient, toast]);

  useEffect(() => { base44.auth.me().then(setCurrentUser).catch(() => {}); }, []);

  const {
    generate: generateAltText,
    isGenerating: isGeneratingAltText,
    altTexts: fetchedAltTexts,
  } = usePropertyAltTexts(baseProperty?.id, {
    autoEnsure: true,
    photoUrls: baseProperty?.photo_urls,
    photoAltTexts: baseProperty?.photo_alt_texts,
    propertyName: baseProperty?.property_name || "",
  });
  const resolvedPhotoAltTexts = useMemo(() => {
    if (Array.isArray(fetchedAltTexts) && fetchedAltTexts.some((a) => String(a || "").trim())) {
      return fetchedAltTexts;
    }
    return baseProperty?.photo_alt_texts || [];
  }, [fetchedAltTexts, baseProperty?.photo_alt_texts]);
  const altTextMap = useMemo(
    () => buildAltTextMap(baseProperty?.photo_urls, resolvedPhotoAltTexts),
    [baseProperty?.photo_urls, resolvedPhotoAltTexts]
  );

  const handleGenerateAltText = async () => {
    try {
      const body = await generateAltText({ useVision: true });
      toast({
        title: "Alt text generated",
        description: body?.vision_count
          ? `Updated ${body.filled || 0} of ${body.total || 0} photos (${body.vision_count} via vision).`
          : `Ensured alt text on ${body?.total || 0} photos.`,
      });
    } catch (err) {
      toast({ variant: "destructive", title: "Generation failed", description: err?.message });
    }
  };

  const handleCheckListingUrl = async () => {
    const targetId = hasSbId ? String(sbId) : String(supabaseProperty?.id || "");
    const url = property?.vrm_url || property?.listing_url || "";
    if (!targetId) {
      toast({ variant: "destructive", title: "No Supabase property id", description: "Cannot check listing URL." });
      return;
    }
    if (!/^https?:\/\//i.test(url)) {
      toast({ variant: "destructive", title: "No listing URL", description: "Add an http(s) Listing URL first." });
      return;
    }
    setCheckingListingUrl(true);
    try {
      const res = await base44.functions.invoke("checkPropertyLinks", { ids: [targetId] });
      const body = res?.data || res;
      if (body?.error) throw new Error(body.error);
      const hit = Array.isArray(body?.results) ? body.results[0] : null;
      if (!hit) throw new Error("No check result returned");
      queryClient.setQueryData(["supabase-property", sbQueryKey], (prev) =>
        prev
          ? {
              ...prev,
              last_page_check_status: String(hit.status ?? ""),
              last_page_check_ok: hit.ok ? "true" : "false",
              last_page_check_at: hit.checked_at,
              last_page_check_final_url: hit.final_url,
              last_page_check_error: hit.error || null,
            }
          : prev
      );
      queryClient.invalidateQueries({ queryKey: ["propertiesbase44"] });
      const is404 = String(hit.status) === "404";
      toast({
        title: is404 ? "Listing URL is 404" : hit.ok ? "Listing URL available" : "Listing URL check finished",
        description: is404
          ? "Partner page returned 404."
          : hit.ok
            ? "Partner page is responding."
            : `Status: ${hit.status}${hit.error ? ` (${hit.error})` : ""}`,
        variant: is404 || !hit.ok ? "destructive" : undefined,
      });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Listing URL check failed",
        description: err?.message || "Try again",
      });
    } finally {
      setCheckingListingUrl(false);
    }
  };

  const { data: archivedByUser } = useQuery({
    queryKey: ["user-by-id", property?.archived_by_user_id],
    queryFn: async () => {
      try {
        const users = await base44.entities.User.list();
        return users.find(u => u.id === property.archived_by_user_id) || null;
      } catch { return null; }
    },
    enabled: !!property?.archived_by_user_id,
  });

  const handleArchiveRestore = async (isRestore) => {
    const now = new Date().toISOString();
    const cmsTarget =
      cmsPropertyRow?.id ||
      property?.cms_id ||
      (propertyId ? `base44:${propertyId}` : null);
    if (cmsTarget) {
      const { cms } = await import("@/lib/cms");
      await cms.update("properties", cmsTarget, isRestore
        ? { status: "active", active: true, portal_visible: true, archived_at: null, archived_by_user_id: null }
        : { status: "inactive", active: false, archived_at: now, archived_by_user_id: currentUser?.id }
      );
      queryClient.invalidateQueries({ queryKey: ["cms-property", cmsQueryKey] });
      queryClient.invalidateQueries({ queryKey: ["cms-properties"] });
    }
    if (baseProperty) {
      await base44.entities.Property.update(propertyId, isRestore
        ? { status: "active", archived_at: null, archived_by_user_id: null }
        : { status: "inactive", archived_at: now, archived_by_user_id: currentUser?.id }
      );
      queryClient.invalidateQueries({ queryKey: ["property", propertyId] });
    }
    queryClient.invalidateQueries({ queryKey: ["properties"] });
    queryClient.invalidateQueries({ queryKey: ["my-linked-properties-cms"] });
    toast({ title: `${isRestore ? "Restored" : "Archived"} "${property.property_name}"` });
    setArchiveModal(null);
  };

  const handleAdminOffboarding = async (action) => {
    if (!confirm(`Are you sure you want to ${action === "bring_online" ? "bring this property back online" : "cancel the scheduled offboarding"}?`)) return;
    try {
      await base44.functions.invoke("manageOffboarding", { action, propertyId });
      queryClient.invalidateQueries({ queryKey: ["property", propertyId] });
      queryClient.invalidateQueries({ queryKey: ["supabase-property"] });
      queryClient.invalidateQueries({ queryKey: ["propertiesbase44"] });
      toast({ title: action === "bring_online" ? "Property brought online" : "Scheduled offboarding cancelled" });
    } catch (err) {
      toast({ variant: "destructive", title: "Action failed", description: err?.message });
    }
  };

  const handleAdminForceTerminate = async () => {
    const reason = window.prompt("Enter a reason for force terminating this property:");
    if (!reason) return;
    try {
      await base44.functions.invoke("manageOffboarding", { action: "force_terminate", propertyId, reason });
      queryClient.invalidateQueries({ queryKey: ["property", propertyId] });
      queryClient.invalidateQueries({ queryKey: ["supabase-property"] });
      queryClient.invalidateQueries({ queryKey: ["propertiesbase44"] });
      toast({ title: "Property force terminated" });
    } catch (err) {
      toast({ variant: "destructive", title: "Action failed", description: err?.message });
    }
  };

  const { data: documents = [] } = useQuery({
    queryKey: ["property-docs", propertyId],
    queryFn: async () => { const r = await sb.list("documents", { property_id: propertyId }); return Array.isArray(r?.items) ? r.items : []; },
    enabled: !!propertyId,
  });
  const { data: tasks = [] } = useQuery({
    queryKey: ["property-tasks", propertyId],
    queryFn: async () => { const r = await sb.list("tasks", { property_id: propertyId }); return Array.isArray(r?.items) ? r.items : []; },
    enabled: !!propertyId,
  });
  const { data: notes = [] } = useQuery({
    queryKey: ["property-notes", propertyId],
    queryFn: async () => { const r = await sb.list("notes", { property_id: propertyId }); return Array.isArray(r?.items) ? r.items : []; },
    enabled: !!propertyId,
  });
  const { data: media = [] } = useQuery({
    queryKey: ["property-media", propertyId],
    queryFn: async () => { const r = await sb.list("media_assets", { property_id: propertyId }); return Array.isArray(r?.items) ? r.items : []; },
    enabled: !!propertyId,
  });
  const { data: onboarding = [] } = useQuery({
    queryKey: ["property-onboarding", propertyId],
    queryFn: async () => { const r = await sb.list("onboarding_items", { property_id: propertyId }); return Array.isArray(r?.items) ? r.items : []; },
    enabled: !!propertyId,
  });

  const { data: metadataImagesData } = usePropertyImages(property?.vrm_url || property?.listing_url);
  const metadataImages = Array.isArray(metadataImagesData) ? metadataImagesData : [];

  const cmsImagesArr = useMemo(() => {
    if (!cmsPropertyRow) return [];
    return Array.isArray(cmsPropertyRow.images) ? cmsPropertyRow.images : [];
  }, [cmsPropertyRow]);

  const seoTitleValue = useMemo(() => {
    const v = typeof property?.seo_title === "string" ? property.seo_title.trim() : "";
    return v || null;
  }, [property?.seo_title]);

  const seoDescriptionValue = useMemo(() => {
    const v = typeof property?.seo_description === "string" ? property.seo_description.trim() : "";
    return v || null;
  }, [property?.seo_description]);

  const basePhotoUrls = useMemo(
    () => (Array.isArray(baseProperty?.photo_urls) ? baseProperty.photo_urls.filter(Boolean) : []),
    [baseProperty?.photo_urls]
  );
  // cms.properties gallery is authoritative, including a curated empty list.
  const propertyImagesArr = useMemo(() => {
    if (cmsPropertyRow?.cms_gallery_stored) return cmsImagesArr;
    return basePhotoUrls;
  }, [cmsPropertyRow?.cms_gallery_stored, cmsImagesArr, basePhotoUrls]);

  // Hydrate CMS galleries from image_metadata only when nothing has been stored yet.
  const syncRef = useRef(null);
  useEffect(() => {
    const cmsTarget = cmsPropertyRow?.id || (propertyId ? `base44:${propertyId}` : null);
    if (!property || !cmsTarget) return;
    if (syncRef.current === cmsTarget) return;
    if (cmsPropertyRow?.cms_gallery_stored) return;
    if (cmsImagesArr.length > 0) return;

    const metadataUrls = metadataImages
      .map((img) => imageUrlFromMetadata(img))
      .filter(Boolean);
    if (metadataUrls.length === 0) return;

    syncRef.current = cmsTarget;
    const mergedSet = new Set();
    const merged = [];
    for (const u of metadataUrls) {
      const n = normalizeStorageUrl(u) || u;
      if (!n || mergedSet.has(n)) continue;
      mergedSet.add(n);
      merged.push(u);
    }
    if (!merged.length) return;

    import("@/lib/cms")
      .then(({ cms }) =>
        cms.update("properties", cmsTarget, {
          images: merged,
          photo_urls: merged,
          property_image: merged[0],
          photo_count: String(merged.length),
        })
      )
      .then(() => {
        queryClient.invalidateQueries({ queryKey: ["cms-property", cmsQueryKey] });
        queryClient.invalidateQueries({ queryKey: ["cms-properties"] });
        if (propertyId) {
          base44.entities.Property.update(propertyId, { photo_urls: merged }).catch(() => {});
          queryClient.invalidateQueries({ queryKey: ["property", propertyId] });
        }
      })
      .catch(() => {
        syncRef.current = null;
      });
  }, [
    property?.id,
    metadataImages,
    cmsImagesArr,
    cmsPropertyRow?.cms_gallery_stored,
    cmsPropertyRow?.id,
    cmsQueryKey,
    propertyId,
    queryClient,
  ]);

  if (isLoadingBase || isLoadingCms || !property) {
    if (!isLoadingBase && !isLoadingCms && !property) {
      return (
        <div className="text-center py-20">
          <p className="text-gray-400">Property not found.</p>
          <Button variant="outline" size="sm" className="mt-4" onClick={() => navigate(createPageUrl("Properties"))}>
            Back to Properties
          </Button>
        </div>
      );
    }
    return <div className="animate-shimmer h-8 w-48 rounded mb-4" />;
  }

  // property already carries propertiesbase44 values (source of truth).
  const excerptValue = typeof property.excerpt === "string" ? property.excerpt : null;
  const whyOnehundredValue = typeof property.why_onehundred === "string" ? property.why_onehundred : null;
  const textValue = typeof property.text === "string" ? property.text : null;

  const storedHundredPath = (() => {
    const candidates = [
      property.hundred_collection_url,
      property.onehundred_url,
      typeof property.url === "string" && property.url.includes("/destinations/")
        ? property.url
        : null,
    ];
    for (const candidate of candidates) {
      const value = String(candidate || "").trim();
      if (!value) continue;
      const pathMatch = value.match(/\/destinations\/[^?#]+/i);
      if (pathMatch) return pathMatch[0].replace(/\/+$/, "");
    }
    return null;
  })();
  const onehundredDestination = (property.destination || property.market || "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const onehundredPrefix = onehundredDestination ? `/destinations/${onehundredDestination}/` : "/destinations/";
  const propertySlug = (property.property_name || "").toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const onehundredUrlValue = storedHundredPath || (propertySlug ? `${onehundredPrefix}${propertySlug}` : null);
  const onehundredFullUrl = onehundredUrlValue
    ? `https://the100collection.com${onehundredUrlValue.startsWith("/") ? onehundredUrlValue : `/${onehundredUrlValue}`}`
    : null;



  // Match the first image shown in the Images tab: propertiesbase44 / CMS gallery,
  // then image_metadata, then property_image.
  const firstMetadataImage = imageUrlFromMetadata(metadataImages[0]);
  const heroImage = cmsPropertyRow?.cms_gallery_stored
    ? normalizeStorageUrl(propertyImagesArr[0] || null)
    : (normalizeStorageUrl(propertyImagesArr.length > 0 ? propertyImagesArr[0] : null)
      || firstMetadataImage
      || normalizeStorageUrl(property.property_image));

  // Parse propdescription / internal_notes (object from Neon jsonb, or JSON string)
  let parsedNotes = null;
  let plainNotes = property.propdescription ?? property.internal_notes;
  if (plainNotes && typeof plainNotes === "object" && !Array.isArray(plainNotes)) {
    parsedNotes = plainNotes;
    plainNotes = null;
  } else if (typeof plainNotes === "string" && plainNotes.trim()) {
    try {
      const parsed = JSON.parse(plainNotes);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        parsedNotes = parsed;
        plainNotes = null;
      }
    } catch {
      // not JSON, treat as plain text
    }
  } else {
    plainNotes = null;
  }

  const scrapedCounts = scrapedCountsFromNotes(parsedNotes);
  const storedBedrooms = cmsStoredCount(cmsPropertyRow, property, "bedrooms");
  const storedBathrooms = cmsStoredCount(cmsPropertyRow, property, "bathrooms");
  const storedHalfBathrooms = cmsStoredCount(cmsPropertyRow, property, "half_bathrooms");
  const storedSleeps = cmsStoredCount(cmsPropertyRow, property, "sleeps", ["occupancy"]);
  const scrapedSubtitle = parsedNotes?.subtitle;
  const scrapedStyle = parsedNotes?.overview?.style;
  const scrapedBestFor = Array.isArray(parsedNotes?.overview?.bestFor) ? parsedNotes.overview.bestFor : [];
  const scrapedLocation = Array.isArray(parsedNotes?.locationHighlights) ? parsedNotes.locationHighlights : [];
  const collectionDesignation = parsedNotes?.collection?.selectedFor;

  const completedOnboarding = onboarding.filter(i => i.completed).length;
  const totalOnboarding = onboarding.length;
  const pct = totalOnboarding > 0 ? Math.round((completedOnboarding / totalOnboarding) * 100) : 0;

  const statusOptions = [
    { value: "draft", label: "Draft" },
    { value: "active", label: "Active" },
    { value: "paused", label: "Paused" },
    { value: "inactive", label: "Inactive" },
  ];
  const onboardingStatusOptions = [
    { value: "not_started", label: "Not Started" },
    { value: "in_progress", label: "In Progress" },
    { value: "complete", label: "Complete" },
  ];
  const photographyStatusOptions = [
    { value: "not_started", label: "Not Started" },
    { value: "scheduled", label: "Scheduled" },
    { value: "completed", label: "Completed" },
    { value: "approved", label: "Approved" },
  ];
  const propertyTypeOptions = [
    { value: "villa", label: "Villa" },
    { value: "apartment", label: "Apartment" },
    { value: "house", label: "House" },
    { value: "condo", label: "Condo" },
    { value: "estate", label: "Estate" },
    { value: "cabin", label: "Cabin" },
    { value: "other", label: "Other" },
  ];

  return (
    <div className="space-y-6 animate-fade-up">
      {/* Archived info bar */}
      {property.archived_at && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <Archive className="w-4 h-4 flex-shrink-0" />
            <span>
              Archived on {format(new Date(property.archived_at), "MMM d, yyyy")}
              {archivedByUser ? ` by ${archivedByUser.full_name || archivedByUser.email}` : ""}
            </span>
          </div>
          <Button variant="outline" size="sm" onClick={() => setArchiveModal({ properties: [property], isRestore: true })}
            className="text-emerald-600 border-emerald-200 hover:bg-emerald-50">
            <RotateCcw className="w-3.5 h-3.5 mr-1.5" /> Restore
          </Button>
        </div>
      )}
      {/* Header */}
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={() => navigate(createPageUrl("Properties"))}>
          <ArrowLeft className="w-4 h-4" />
        </Button>
        {heroImage && (
          <img
            src={getImageUrl(heroImage, "thumb")}
            alt={
              resolveSavedAlt({
                url: heroImage,
                index: 0,
                galleryUrls: [heroImage],
                photoUrls: baseProperty?.photo_urls,
                photoAltTexts: resolvedPhotoAltTexts,
                propertyName: property.property_name,
              }) || getGalleryAlt(altTextMap, heroImage, 0, property.property_name)
            }
            className="w-16 h-16 rounded-lg object-cover border border-gray-100 shrink-0"
          />
        )}
        <div className="flex-1">
          <div className="flex items-center gap-3">
            <EditableField
              value={property.property_name}
              onSave={save("property_name")}
              className="flex-1"
            />
            <EditableField
              value={property.status}
              onSave={save("status")}
              options={statusOptions}
            />
            {property.offboarding_status === "temporary_offline" && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-medium whitespace-nowrap">Offline</span>
            )}
            {property.offboarding_status === "scheduled" && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 font-medium whitespace-nowrap">
                Offboards {property.termination_date ? new Date(property.termination_date).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : ""}
              </span>
            )}
            {property.offboarding_status === "terminated" && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-red-100 text-red-700 font-medium whitespace-nowrap">Terminated</span>
            )}
          </div>
          <div className="flex items-center gap-3 mt-1">
            {property.partner_name && (
              <button
                onClick={() => navigate(createPageUrl("PartnerDetail") + `?id=${property.partner_id}`)}
                className="text-sm text-[#C9A96E] hover:underline flex items-center gap-1"
              >
                <LinkIcon className="w-3 h-3" /> {property.partner_name}
              </button>
            )}
            {onehundredFullUrl && (
              <a
                href={onehundredFullUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-[#C9A96E] hover:underline flex items-center gap-1"
              >
                <ExternalLink className="w-3 h-3" /> View on 100 Collection
              </a>
            )}
          </div>
        </div>
        <div className="flex items-center gap-3">
          {property.archived_at ? (
            <Button variant="outline" size="sm" onClick={() => setArchiveModal({ properties: [property], isRestore: true })}
              className="text-emerald-600 border-emerald-200 hover:bg-emerald-50">
              <RotateCcw className="w-4 h-4 mr-1.5" /> Restore
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setArchiveModal({ properties: [property], isRestore: false })}
              className="text-red-500 border-red-200 hover:bg-red-50">
              <Archive className="w-4 h-4 mr-1.5" /> Archive
            </Button>
          )}
          {baseProperty?.id && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleGenerateAltText}
              disabled={isGeneratingAltText || !Array.isArray(baseProperty?.photo_urls) || baseProperty.photo_urls.length === 0}
              className="flex items-center gap-2 border-[#0F172A] text-[#0F172A] hover:bg-[#0F172A]/10"
            >
              <Sparkles className={`w-4 h-4 ${isGeneratingAltText ? "animate-pulse" : ""}`} />
              {isGeneratingAltText ? "Generating..." : "Generate Alt Text"}
            </Button>
          )}
          {property.offboarding_status === "temporary_offline" && (
            <Button variant="outline" size="sm" onClick={() => handleAdminOffboarding("bring_online")}
              className="text-emerald-600 border-emerald-200 hover:bg-emerald-50">
              <RotateCcw className="w-3.5 h-3.5 mr-1.5" /> Bring Online
            </Button>
          )}
          {property.offboarding_status === "scheduled" && (
            <Button variant="outline" size="sm" onClick={() => handleAdminOffboarding("cancel_scheduled")}
              className="text-orange-600 border-orange-200 hover:bg-orange-50">
              <X className="w-3.5 h-3.5 mr-1.5" /> Cancel Scheduled
            </Button>
          )}
          {!property.offboarding_status && (
            <Button variant="outline" size="sm" onClick={() => handleAdminForceTerminate()}
              className="text-red-500 border-red-200 hover:bg-red-50">
              <Archive className="w-3.5 h-3.5 mr-1.5" /> Force Terminate
            </Button>
          )}
        </div>
      </div>

      {/* Property Info Card */}
      <div className="bg-white rounded-xl border border-gray-100 p-5">
        {collectionDesignation && (
          <div className="mb-4 inline-flex items-center gap-1.5 bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium px-3 py-1 rounded-full">
            ★ {collectionDesignation}
          </div>
        )}
        {scrapedSubtitle && (
          <p className="text-sm text-gray-500 mb-4">{scrapedSubtitle}</p>
        )}

        <div className="grid grid-cols-2 md:grid-cols-4 gap-y-4 gap-x-6">
          <div className="col-span-2 md:col-span-4">
            <AddressGeocodeField
              value={property.address}
              latitude={property.latitude}
              longitude={property.longitude}
              saving={isGeocoding}
              onSave={saveAddress}
            />
          </div>
          <EditableField label="Market" value={property.market} onSave={save("market")} options={marketOptions} />
          <EditableField
            label="Property Type"
            value={property.property_type}
            onSave={save("property_type")}
            options={propertyTypeOptions}
          />
          <div>
            <EditableField label="Bedrooms" value={storedCountDisplay(storedBedrooms)} onSave={saveCount("bedrooms")} type="number" />
            <ScrapedCountHint stored={storedBedrooms} scraped={scrapedCounts.bedrooms} onUse={() => saveCount("bedrooms")(scrapedCounts.bedrooms)} />
          </div>
          <div>
            <EditableField label="Bathrooms" value={storedCountDisplay(storedBathrooms)} onSave={saveCount("bathrooms")} type="number" />
            <ScrapedCountHint stored={storedBathrooms} scraped={scrapedCounts.bathrooms} onUse={() => saveCount("bathrooms")(scrapedCounts.bathrooms)} />
          </div>
          <div>
            <EditableField
              label="Half Bathrooms"
              value={storedCountDisplay(storedHalfBathrooms)}
              onSave={saveCount("half_bathrooms")}
              type="number"
            />
            <ScrapedCountHint stored={storedHalfBathrooms} scraped={scrapedCounts.half_bathrooms} onUse={() => saveCount("half_bathrooms")(scrapedCounts.half_bathrooms)} />
          </div>
          <div>
            <EditableField label="Sleeps" value={storedCountDisplay(storedSleeps)} onSave={saveCount("sleeps")} type="number" />
            <ScrapedCountHint stored={storedSleeps} scraped={scrapedCounts.sleeps} onUse={() => saveCount("sleeps")(scrapedCounts.sleeps)} />
          </div>
          <EditableField
            label="Photography Status"
            value={property.photography_status}
            onSave={save("photography_status")}
            options={photographyStatusOptions}
          />
          <EditableField
            label="Onboarding Status"
            value={property.onboarding_status}
            onSave={save("onboarding_status")}
            options={onboardingStatusOptions}
          />
          <EditableField label="Launch Date" value={property.launch_date} onSave={save("launch_date")} type="date" />
          <div className="col-span-2">
            <EditableField label="Listing URL" value={property.vrm_url} onSave={save("vrm_url")} />
            {property.vrm_url && (
              <a href={property.vrm_url} target="_blank" rel="noopener noreferrer" className="text-xs text-[#C9A96E] hover:underline flex items-center gap-1 mt-1">
                View listing <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
          <div>
            <p className="text-xs text-gray-500 mb-1">Listing URL status</p>
            {(() => {
              const status = String(property.last_page_check_status || "");
              const ok =
                property.last_page_check_ok === true ||
                property.last_page_check_ok === "true";
              const hasUrl = /^https?:\/\//i.test(property.vrm_url || property.listing_url || "");
              let label = "Not checked";
              let cls = "bg-gray-100 text-gray-600";
              if (!hasUrl) {
                label = "No URL";
                cls = "bg-amber-100 text-amber-700";
              } else if (status === "404") {
                label = "404";
                cls = "bg-red-100 text-red-700";
              } else if (ok || (status && status !== "error" && status !== "404")) {
                // Non-404 successful checks show as available
                if (ok || /^2\d\d$/.test(status)) {
                  label = "available";
                  cls = "bg-emerald-100 text-emerald-700";
                } else if (status) {
                  label = status;
                  cls = "bg-amber-100 text-amber-700";
                }
              }
              return (
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`inline-flex items-center text-xs font-medium px-2 py-0.5 rounded-full ${cls}`}>
                    {label}
                  </span>
                  <button
                    type="button"
                    onClick={handleCheckListingUrl}
                    disabled={checkingListingUrl || !hasUrl}
                    className="text-xs text-[#0D1B2A] hover:underline disabled:opacity-50"
                  >
                    {checkingListingUrl ? "Checking…" : "Check now"}
                  </button>
                </div>
              );
            })()}
            {property.last_page_check_at && (
              <p className="text-[11px] text-gray-400 mt-1">
                Checked {format(new Date(property.last_page_check_at), "MMM d, yyyy h:mm a")}
              </p>
            )}
          </div>
        </div>

        {/* Extra Supabase fields */}
        <div className="mt-4 pt-4 border-t border-gray-50 grid grid-cols-2 md:grid-cols-3 gap-y-4 gap-x-6">
          <EditableField label="Partner Name" value={property.partner_name} onSave={save("partner_name")} />
          <EditableField label="VRM URL" value={property.vrm_url} onSave={save("vrm_url")} />
          <div className="col-span-2">
            <EditableField label="Excerpt" value={excerptValue} onSave={save("excerpt")} />
          </div>
          <div className="col-span-3 mt-2 pt-4 border-t border-gray-50 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">SEO meta</p>
            <EditableField
              label="SEO title"
              value={seoTitleValue}
              onSave={save("seo_title")}
              charLimit={SEO_TITLE_LIMIT}
              placeholder={`${property.property_name || property.name || "Property"} | ${(property.market || property.destination || "Destination").toString()} Vacation Rental | The 100 Collection™`}
            />
            <p className="text-[11px] text-gray-400 -mt-2">
              Leave blank to use the default page title above.
            </p>
            <EditableField
              label="SEO description"
              value={seoDescriptionValue}
              onSave={save("seo_description")}
              charLimit={SEO_DESCRIPTION_LIMIT}
              multiline
              rows={3}
              placeholder={excerptValue || "Defaults to the property excerpt"}
            />
            <p className="text-[11px] text-gray-400 -mt-2">
              Leave blank to use the excerpt as the meta description.
            </p>
          </div>
          <div className="col-span-3">
            <EditableField label="Unique Feature" value={typeof property.unique_feature === "string" ? property.unique_feature : null} onSave={save("unique_feature")} />
          </div>
          <div className="col-span-3">
            <EditableField label="Why 100 Collection" value={whyOnehundredValue} onSave={save("why_onehundred")} />
          </div>
          <div className="col-span-3">
            <div className="flex items-center justify-between gap-3 mb-1">
              <p className="text-xs text-gray-500">Text</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setRewriteTextOpen(true)}
                className="h-7 px-2.5 text-xs border-[#0F172A] text-[#0F172A] hover:bg-[#0F172A]/5"
              >
                <Sparkles className="w-3.5 h-3.5 mr-1.5" />
                AI write text
              </Button>
            </div>
            <EditableField label="" value={textValue} onSave={save("text")} multiline rows={6} />
          </div>
          <div className="col-span-3">
            <EditableSlug
              label="100 Collection URL"
              prefix={onehundredPrefix}
              value={onehundredUrlValue}
              onSave={save("onehundred_url")}
            />
            {onehundredFullUrl && (
              <a href={onehundredFullUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-[#C9A96E] hover:underline flex items-center gap-1 mt-1">
                View on 100 Collection <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
          {!parsedNotes && (
            <div className="col-span-3">
              <EditableField label="Internal Notes" value={typeof plainNotes === "string" ? plainNotes : null} onSave={save("internal_notes")} />
            </div>
          )}
        </div>

        {/* Scraped JSON notes (read-only display) */}
        {parsedNotes && (
          <div className="mt-4 pt-4 border-t border-gray-50 space-y-4">
            {scrapedStyle && (
              <div>
                <p className="text-xs text-gray-500 mb-1">Description</p>
                <p className="text-sm text-gray-700">{scrapedStyle}</p>
              </div>
            )}
            {scrapedBestFor.length > 0 && (
              <div>
                <p className="text-xs text-gray-500 mb-1">Best For</p>
                <div className="flex flex-wrap gap-1.5">
                  {scrapedBestFor.map((b, i) => (
                    <span key={i} className="text-xs bg-gray-100 text-gray-700 px-2 py-0.5 rounded-full">{b}</span>
                  ))}
                </div>
              </div>
            )}
            {scrapedLocation.length > 0 && (
              <div>
                <p className="text-xs text-gray-500 mb-1">Location Highlights</p>
                <div className="flex flex-wrap gap-1.5">
                  {scrapedLocation.map((l, i) => (
                    <span key={i} className="text-xs bg-green-50 text-green-700 px-2 py-0.5 rounded-full">{l}</span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <PetFriendlyToggle
        property={property}
        basePropertyId={baseProperty?.id}
        supabaseRowId={hasSbId ? sbId : supabaseProperty?.id}
        supabaseUrl={property?.listing_url || property?.vrm_url}
        onUpdated={() => {
          queryClient.invalidateQueries({ queryKey: ["cms-property", cmsQueryKey] });
          queryClient.invalidateQueries({ queryKey: ["cms-properties"] });
          queryClient.invalidateQueries({ queryKey: ["property", propertyId] });
          queryClient.invalidateQueries({ queryKey: ["supabase-property"] });
          queryClient.invalidateQueries({ queryKey: ["partner-properties"] });
        }}
      />

      <PropertyListingDetailsEditor
        property={property}
        basePropertyId={baseProperty?.id}
        supabaseRowId={hasSbId ? sbId : supabaseProperty?.id}
        supabaseUrl={property?.listing_url || property?.vrm_url}
        onUpdated={() => {
          queryClient.invalidateQueries({ queryKey: ["cms-property", cmsQueryKey] });
          queryClient.invalidateQueries({ queryKey: ["cms-properties"] });
          queryClient.invalidateQueries({ queryKey: ["property", propertyId] });
          queryClient.invalidateQueries({ queryKey: ["supabase-property"] });
          queryClient.invalidateQueries({ queryKey: ["partner-properties"] });
        }}
      />

      {/* Onboarding Progress */}
      {totalOnboarding > 0 && (
        <div className="bg-white rounded-xl border border-gray-100 p-5">
          <div className="flex items-center justify-between mb-2">
            <h4 className="text-sm font-semibold text-gray-900">Onboarding Progress</h4>
            <span className="text-sm font-bold text-gray-700">{pct}%</span>
          </div>
          <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
            <div className="h-full bg-[#C9A96E] rounded-full transition-all" style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}

      {/* Tabs */}
      <Tabs defaultValue="images" className="space-y-4">
        <TabsList className="bg-white border border-gray-100">
          <TabsTrigger value="images">Images</TabsTrigger>
          <TabsTrigger value="onboarding">Onboarding</TabsTrigger>
          <TabsTrigger value="documents">Documents ({documents.length})</TabsTrigger>
          <TabsTrigger value="media">Media ({media.length})</TabsTrigger>
          <TabsTrigger value="tasks">Tasks ({tasks.length})</TabsTrigger>
          <TabsTrigger value="notes">Notes ({notes.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="images">
          <PropertyImagesTab
            listingUrl={property.vrm_url || property.listing_url}
            propertyImages={propertyImagesArr}
            photoUrls={propertyImagesArr}
            galleryStored={!!cmsPropertyRow?.cms_gallery_stored || propertyImagesArr.length > 0}
            photoAltTexts={resolvedPhotoAltTexts}
            propertyName={property.property_name || "Property"}
            supabasePropertyId={hasSbId ? sbId : supabaseProperty?.id}
            propertyId={baseProperty?.id || propertyId}
            seedProperty={baseProperty || property}
            sbQueryKey={sbQueryKey}
            onSupabaseId={() => {
              queryClient.invalidateQueries({ queryKey: ["property", propertyId] });
              queryClient.invalidateQueries({ queryKey: ["supabase-property"] });
            }}
          />
        </TabsContent>
        <TabsContent value="onboarding"><RelatedEntitiesTab type="onboarding" items={onboarding} /></TabsContent>
        <TabsContent value="documents"><RelatedEntitiesTab type="documents" items={documents} /></TabsContent>
        <TabsContent value="media"><RelatedEntitiesTab type="media" items={media} /></TabsContent>
        <TabsContent value="tasks"><RelatedEntitiesTab type="tasks" items={tasks} /></TabsContent>
        <TabsContent value="notes"><RelatedEntitiesTab type="notes" items={notes} /></TabsContent>
      </Tabs>

      {archiveModal && (
        <ArchiveConfirmModal
          properties={archiveModal.properties}
          isRestore={archiveModal.isRestore}
          onClose={() => setArchiveModal(null)}
          onConfirm={() => handleArchiveRestore(archiveModal.isRestore)}
        />
      )}

      <RewritePropertyTextDialog
        open={rewriteTextOpen}
        onOpenChange={setRewriteTextOpen}
        property={property}
        currentText={textValue || ""}
        onReplace={async (next) => {
          await save("text")(next);
        }}
      />
    </div>
  );
}