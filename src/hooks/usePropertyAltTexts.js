import { useState, useCallback, useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { normalizeStorageUrl } from "@/lib/supabase";

/** Template alts from contextual backfill — not image-specific custom copy. */
export function isGenericAlt(alt, propertyName = "") {
  const text = String(alt || "").trim();
  if (!text) return true;
  if (/— photo \d+$/i.test(text)) return true;
  if (/\(image \d+\)$/i.test(text)) return true;
  if (/^Interior or exterior view of /i.test(text)) return true;
  if (/curated property photography \d+$/i.test(text)) return true;
  if (/^Photo \d+$/i.test(text)) return true;
  const name = String(propertyName || "").trim();
  if (name) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`^${escaped} - Photo \\d+$`, "i").test(text)) return true;
    if (new RegExp(`^${escaped}, a luxury .+ — photo \\d+$`, "i").test(text)) return true;
  }
  return false;
}

function altsIncomplete(photoUrls, photoAltTexts, propertyName = "") {
  const urls = Array.isArray(photoUrls) ? photoUrls.filter(Boolean) : [];
  if (!urls.length) return false;
  const alts = Array.isArray(photoAltTexts) ? photoAltTexts : [];
  if (alts.length < urls.length) return true;
  return urls.some((_, i) => isGenericAlt(alts[i], propertyName));
}

/**
 * Fetches photo_alt_texts for a property and provides a generate() function
 * that triggers the generatePropertyAltText backend function (admin only).
 * When autoEnsure is true, missing alts are filled automatically on load.
 */
export function usePropertyAltTexts(
  propertyId,
  { autoEnsure = false, photoUrls, photoAltTexts, propertyName = "" } = {}
) {
  const queryClient = useQueryClient();
  const [isGenerating, setIsGenerating] = useState(false);
  const ensureStarted = useRef(false);

  const { data: altTexts = [] } = useQuery({
    queryKey: ["property-alt-texts", propertyId],
    queryFn: async () => {
      const prop = await base44.entities.Property.get(propertyId);
      return Array.isArray(prop?.photo_alt_texts) ? prop.photo_alt_texts : [];
    },
    enabled: !!propertyId,
    staleTime: 300_000,
    initialData: Array.isArray(photoAltTexts) ? photoAltTexts : undefined,
  });

  const generate = useCallback(async ({ useVision = true, replaceGeneric = true } = {}) => {
    if (!propertyId) return null;
    setIsGenerating(true);
    try {
      const res = await base44.functions.invoke("generatePropertyAltText", {
        property_id: propertyId,
        use_vision: useVision,
        replace_generic: replaceGeneric,
      });
      const body = res?.data || res;
      await queryClient.invalidateQueries({ queryKey: ["property-alt-texts", propertyId] });
      await queryClient.invalidateQueries({ queryKey: ["property", propertyId] });
      return body;
    } finally {
      setIsGenerating(false);
    }
  }, [propertyId, queryClient]);

  // Upgrade missing/generic alts with vision (never persist template placeholders).
  useEffect(() => {
    if (!autoEnsure || !propertyId || ensureStarted.current) return;
    if (!altsIncomplete(photoUrls, photoAltTexts ?? altTexts, propertyName)) return;
    ensureStarted.current = true;
    generate({ useVision: true, replaceGeneric: true }).catch(() => {
      ensureStarted.current = false;
    });
  }, [autoEnsure, propertyId, photoUrls, photoAltTexts, altTexts, propertyName, generate]);

  return { altTexts, generate, isGenerating };
}

/** Coerce photo_alt_texts from array / JSON string / null into a string[]. */
export function normalizeAltTexts(photoAltTexts) {
  if (Array.isArray(photoAltTexts)) {
    return photoAltTexts.map((a) => String(a ?? ""));
  }
  if (typeof photoAltTexts === "string" && photoAltTexts.trim()) {
    try {
      const parsed = JSON.parse(photoAltTexts);
      if (Array.isArray(parsed)) return parsed.map((a) => String(a ?? ""));
    } catch {
      /* not JSON */
    }
  }
  return [];
}

/**
 * Builds a Map of URL -> alt text from parallel photo_urls and photo_alt_texts arrays.
 * Stores both the raw and normalized URL as keys for flexible lookup.
 */
export function buildAltTextMap(photoUrls, photoAltTexts) {
  const map = new Map();
  const urls = Array.isArray(photoUrls) ? photoUrls : [];
  const alts = normalizeAltTexts(photoAltTexts);
  if (!urls.length || !alts.length) return map;
  urls.forEach((url, i) => {
    const alt = String(alts[i] || "").trim();
    if (!alt || !url) return;
    map.set(url, alt);
    const normalized = normalizeStorageUrl(url) || url;
    if (normalized && normalized !== url) map.set(normalized, alt);
  });
  return map;
}

/**
 * Resolve the saved alt text for a gallery image (no generated fallback).
 */
export function resolveSavedAlt({
  url,
  index,
  galleryUrls = [],
  photoUrls = [],
  photoAltTexts = [],
  localAlts = [],
  propertyName = "",
  /** When true (default), template placeholders are treated as missing. */
  rejectGeneric = true,
} = {}) {
  const alts = normalizeAltTexts(photoAltTexts);
  const accept = (value) => {
    const text = String(value || "").trim();
    if (!text) return "";
    if (rejectGeneric && isGenericAlt(text, propertyName)) return "";
    return text;
  };

  const fromLocal = accept(localAlts?.[index]);
  if (fromLocal) return fromLocal;

  const map = buildAltTextMap(
    Array.isArray(photoUrls) && photoUrls.length ? photoUrls : galleryUrls,
    alts
  );
  if (url && map.has(url)) {
    const hit = accept(map.get(url));
    if (hit) return hit;
  }
  if (url) {
    const normalized = normalizeStorageUrl(url) || url;
    if (map.has(normalized)) {
      const hit = accept(map.get(normalized));
      if (hit) return hit;
    }
  }

  const urls = Array.isArray(photoUrls) && photoUrls.length ? photoUrls : galleryUrls;
  if (url && Array.isArray(urls) && urls.length) {
    const normalized = normalizeStorageUrl(url) || url;
    const urlIdx = urls.findIndex((u) => {
      if (!u) return false;
      if (u === url) return true;
      return (normalizeStorageUrl(u) || u) === normalized;
    });
    if (urlIdx >= 0) {
      const hit = accept(alts[urlIdx]);
      if (hit) return hit;
    }
  }

  return accept(alts[index]);
}

/**
 * Returns alt text for a gallery URL by looking up the altTextMap,
 * falling back to a dynamic alt text with the property name and photo index.
 */
export function getGalleryAlt(altTextMap, url, index, propertyName = "Property") {
  if (url && altTextMap?.has(url)) return altTextMap.get(url);
  if (url) {
    const normalized = normalizeStorageUrl(url) || url;
    if (altTextMap?.has(normalized)) return altTextMap.get(normalized);
  }
  return `${propertyName} - Photo ${index + 1}`;
}
