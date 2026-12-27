import React, { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Trash2, Plus, ImageIcon, GripVertical, UploadCloud } from "lucide-react";
import { normalizeStorageUrl } from "@/lib/supabase";
import { compressImage } from "@/lib/imageCompression";
import { getImageUrl } from "@/lib/imageUrl";
import { uploadPropertyImage } from "@/lib/propertyImagesBlob";
import { base44 } from "@/api/base44Client";
import { cms } from "@/lib/cms";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import AiPhotoPullButton from "./AiPhotoPullButton";
import PasteHtmlButton from "./PasteHtmlButton";
import { syncPropertyGalleryImages } from "@/lib/syncPropertyGalleryImages";
import {
  getGalleryAlt,
  isGenericAlt,
  normalizeAltTexts,
  resolveSavedAlt,
} from "@/hooks/usePropertyAltTexts";

function altsForGallery(images, photoUrls, photoAltTexts, propertyName = "") {
  const gallery = Array.isArray(images) ? images : [];
  const alts = normalizeAltTexts(photoAltTexts);
  return gallery.map((url, i) =>
    resolveSavedAlt({
      url,
      index: i,
      galleryUrls: gallery,
      photoUrls,
      photoAltTexts: alts,
      localAlts: [],
      propertyName,
      rejectGeneric: true,
    })
  );
}

/**
 * Editable image gallery backed by the `propertiesbase44.images` column.
 * Supports drag-to-reorder, file upload, URL add, and delete — all of which
 * write the updated array to propertiesbase44.images AND Property.photo_urls.
 */
export default function SupabaseImagesGallery({
  images: propImages = [],
  photoUrls = [],
  photoAltTexts = [],
  propertyName = "Property",
  supabasePropertyId,
  propertyId,
  seedProperty,
  sbQueryKey,
  listingUrl,
  onSupabaseId,
  /** Admin-only AI / HTML import buttons. Portal partners get reorder/remove/upload only. */
  showImportTools = true,
}) {
  const queryClient = useQueryClient();
  const [localImages, setLocalImages] = useState(propImages);
  const [localAlts, setLocalAlts] = useState(() =>
    altsForGallery(propImages, photoUrls, photoAltTexts, propertyName)
  );
  const [linkedSbId, setLinkedSbId] = useState(supabasePropertyId || null);
  const [addOpen, setAddOpen] = useState(false);
  const [newUrl, setNewUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [dropUploading, setDropUploading] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [deletingIndex, setDeletingIndex] = useState(null);
  const dragSourceRef = useRef(null);
  const [dragOverIndex, setDragOverIndex] = useState(null);
  const [altEdit, setAltEdit] = useState(null); // { index, url, value }
  const [savingAlt, setSavingAlt] = useState(false);

  const altTextMap = useMemo(() => {
    const map = new Map();
    localImages.forEach((url, i) => {
      const alt = String(localAlts[i] || "").trim();
      if (!url || !alt) return;
      map.set(url, alt);
      const normalized = normalizeStorageUrl(url) || url;
      if (normalized && normalized !== url) map.set(normalized, alt);
    });
    return map;
  }, [localImages, localAlts]);

  // Sync local state when the prop changes (after Supabase update resolves)
  useEffect(() => {
    setLocalImages(propImages);
    setLocalAlts(altsForGallery(propImages, photoUrls, photoAltTexts, propertyName));
  }, [propImages, photoUrls, photoAltTexts, propertyName]);

  useEffect(() => {
    setLinkedSbId(supabasePropertyId || null);
  }, [supabasePropertyId]);

  const invalidatePropertyQueries = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["supabase-property", sbQueryKey] });
    queryClient.invalidateQueries({ queryKey: ["propertiesbase44"] });
    queryClient.invalidateQueries({ queryKey: ["properties"] });
    queryClient.invalidateQueries({ queryKey: ["cms-property"] });
    queryClient.invalidateQueries({ queryKey: ["cms-properties"] });
    queryClient.invalidateQueries({ queryKey: ["my-linked-properties"] });
    if (propertyId) {
      queryClient.invalidateQueries({ queryKey: ["property", propertyId] });
      queryClient.invalidateQueries({ queryKey: ["property-alt-texts", propertyId] });
    }
  }, [queryClient, sbQueryKey, propertyId]);

  // Persist to propertiesbase44.images + Property.photo_urls (create/link row if needed)
  const saveImages = useCallback(async (newImages, nextAlts = localAlts) => {
    setSaving(true);
    try {
      const result = await syncPropertyGalleryImages({
        propertyId,
        supabasePropertyId: linkedSbId || supabasePropertyId,
        images: newImages,
        seed: seedProperty || {},
        listingUrl,
      });
      if (result.supabasePropertyId && result.supabasePropertyId !== linkedSbId) {
        setLinkedSbId(result.supabasePropertyId);
        onSupabaseId?.(result.supabasePropertyId);
      }
      if (result.property) {
        queryClient.setQueryData(["supabase-property", sbQueryKey], result.property);
      }
      // Keep alt texts aligned with the saved gallery order.
      if (propertyId) {
        const aligned = newImages.map((url, i) => String(nextAlts[i] || "").trim());
        await base44.entities.Property.update(propertyId, {
          photo_urls: newImages,
          photo_alt_texts: aligned,
        });
        const cmsPatch = {
          images: newImages,
          photo_urls: newImages,
          photo_alt_texts: aligned,
          property_image: newImages[0] || null,
          photo_count: String(newImages.length),
        };
        await cms.update("properties", `base44:${propertyId}`, cmsPatch).catch(() => {});
        const sbId = result.supabasePropertyId || linkedSbId || supabasePropertyId;
        if (sbId) {
          await cms.update("properties", `supabase:${sbId}`, cmsPatch).catch(() => {});
        }
        setLocalAlts(aligned);
      }
      invalidatePropertyQueries();
    } catch (e) {
      console.error("[SupabaseImagesGallery] save failed:", e?.message || e);
      // Revert optimistic reorder/edits when Neon write fails.
      setLocalImages(propImages);
      setLocalAlts(altsForGallery(propImages, photoUrls, photoAltTexts));
      window.alert(e?.message || "Could not save photo order. Please try again.");
    } finally {
      setSaving(false);
    }
  }, [
    linkedSbId,
    supabasePropertyId,
    propertyId,
    seedProperty,
    listingUrl,
    sbQueryKey,
    queryClient,
    onSupabaseId,
    localAlts,
    propImages,
    photoUrls,
    photoAltTexts,
    invalidatePropertyQueries,
  ]);

  const openAltEditor = (index) => {
    const url = localImages[index];
    if (!url) return;
    // Prefer the saved alt for this image — never seed the editor with a
    // generated "Property - Photo N" placeholder when real alt text exists.
    const current = resolveSavedAlt({
      url,
      index,
      galleryUrls: localImages,
      photoUrls,
      photoAltTexts,
      localAlts,
      propertyName,
      rejectGeneric: true,
    });
    setAltEdit({
      index,
      url,
      value: current,
    });
  };

  const saveAltText = async () => {
    if (!altEdit) return;
    const { index, value } = altEdit;
    const nextAlts = localImages.map((_, i) =>
      i === index ? String(value || "").trim() : String(localAlts[i] || "").trim()
    );
    setLocalAlts(nextAlts);
    setSavingAlt(true);
    try {
      if (propertyId) {
        await base44.entities.Property.update(propertyId, {
          photo_urls: localImages,
          photo_alt_texts: nextAlts,
        });
        const cmsPatch = {
          images: localImages,
          photo_urls: localImages,
          photo_alt_texts: nextAlts,
          property_image: localImages[0] || null,
          photo_count: String(localImages.length),
        };
        await cms.update("properties", `base44:${propertyId}`, cmsPatch).catch(() => {});
        const sbId = linkedSbId || supabasePropertyId;
        if (sbId) {
          await cms.update("properties", `supabase:${sbId}`, cmsPatch).catch(() => {});
        }
      }
      invalidatePropertyQueries();
      setAltEdit(null);
    } catch (e) {
      console.error("[SupabaseImagesGallery] alt save failed:", e?.message || e);
      window.alert(e?.message || "Could not save alt text. Please try again.");
    } finally {
      setSavingAlt(false);
    }
  };

  // Upload files via the Add Image dialog
  const handleFiles = useCallback(async (files) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      const urls = [];
      for (const file of Array.from(files)) {
        if (!file.type.startsWith("image/")) continue;
        urls.push(await uploadPropertyImage(await compressImage(file)));
      }
      if (urls.length > 0) {
        const updated = [...localImages, ...urls];
        const updatedAlts = [...localAlts, ...urls.map(() => "")];
        setLocalImages(updated);
        setLocalAlts(updatedAlts);
        await saveImages(updated, updatedAlts);
      }
      setAddOpen(false);
    } catch {
    } finally {
      setUploading(false);
    }
  }, [localImages, localAlts, saveImages]);

  // Upload files dropped directly onto the grid
  const handleDropUpload = useCallback(async (files) => {
    if (!files || files.length === 0) return;
    setDropActive(false);
    setDropUploading(true);
    try {
      const urls = [];
      for (const file of Array.from(files)) {
        if (!file.type.startsWith("image/")) continue;
        urls.push(await uploadPropertyImage(await compressImage(file)));
      }
      if (urls.length > 0) {
        const updated = [...localImages, ...urls];
        const updatedAlts = [...localAlts, ...urls.map(() => "")];
        setLocalImages(updated);
        setLocalAlts(updatedAlts);
        await saveImages(updated, updatedAlts);
      }
    } catch {
    } finally {
      setDropUploading(false);
    }
  }, [localImages, localAlts, saveImages]);

  // Add image by URL
  const handleAddUrl = async () => {
    if (!newUrl.trim()) return;
    const updated = [...localImages, newUrl.trim()];
    const updatedAlts = [...localAlts, ""];
    setLocalImages(updated);
    setLocalAlts(updatedAlts);
    setNewUrl("");
    setAddOpen(false);
    await saveImages(updated, updatedAlts);
  };

  // Delete image by index
  const handleDelete = async (index) => {
    if (!confirm("Remove this image?")) return;
    setDeletingIndex(index);
    const updated = localImages.filter((_, i) => i !== index);
    const updatedAlts = localAlts.filter((_, i) => i !== index);
    setLocalImages(updated);
    setLocalAlts(updatedAlts);
    await saveImages(updated, updatedAlts);
    setDeletingIndex(null);
  };

  // Drag-and-drop reorder
  const handleDrop = (e, dropIndex) => {
    e.preventDefault();
    const sourceIndex = dragSourceRef.current;
    dragSourceRef.current = null;
    setDragOverIndex(null);
    if (sourceIndex === null || sourceIndex === dropIndex) return;
    const reordered = Array.from(localImages);
    const [moved] = reordered.splice(sourceIndex, 1);
    reordered.splice(dropIndex, 0, moved);
    const reorderedAlts = Array.from(localAlts);
    const [movedAlt] = reorderedAlts.splice(sourceIndex, 1);
    reorderedAlts.splice(dropIndex, 0, movedAlt);
    setLocalImages(reordered);
    setLocalAlts(reorderedAlts);
    setReordering(true);
    saveImages(reordered, reorderedAlts).finally(() => setReordering(false));
  };

  return (
    <div
      className={`space-y-4 relative transition-colors ${
        dropActive ? "bg-blue-50 ring-2 ring-blue-400 ring-inset rounded-xl" : ""
      }`}
      onDragEnter={(e) => { e.preventDefault(); e.stopPropagation(); if (dragSourceRef.current === null) setDropActive(true); }}
      onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); if (dragSourceRef.current === null) setDropActive(true); }}
      onDragLeave={(e) => { e.preventDefault(); e.stopPropagation(); if (dragSourceRef.current === null) setDropActive(false); }}
      onDrop={(e) => {
        e.preventDefault(); e.stopPropagation();
        if (dragSourceRef.current === null && e.dataTransfer.files.length > 0) {
          handleDropUpload(e.dataTransfer.files);
        }
        setDropActive(false);
      }}
    >
      {dropActive && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-blue-50/90 rounded-xl pointer-events-none">
          <UploadCloud className="w-10 h-10 text-blue-500 mb-2" />
          <p className="text-sm font-medium text-blue-700">Drop images to upload</p>
        </div>
      )}
      {dropUploading && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-white/80 rounded-xl">
          <div className="w-8 h-8 border-2 border-gray-300 border-t-blue-500 rounded-full animate-spin mb-2" />
          <p className="text-xs text-gray-500">Uploading…</p>
        </div>
      )}
      <div className="flex items-center justify-between">
        <p className="text-sm text-gray-500">
          {localImages.length} image{localImages.length !== 1 ? "s" : ""}
          {reordering ? " · saving order…" : ""}
          {saving && !reordering ? " · saving…" : ""}
        </p>
        <div className="flex items-center gap-2">
          {showImportTools && (
            <>
              <AiPhotoPullButton
                listingUrl={listingUrl}
                supabasePropertyId={linkedSbId || supabasePropertyId}
                propertyId={propertyId}
                seedProperty={seedProperty}
                sbQueryKey={sbQueryKey}
                currentImages={localImages}
                onImagesChange={async (next) => {
                  const altByUrl = new Map();
                  localImages.forEach((u, i) => {
                    if (u && localAlts[i]) altByUrl.set(u, localAlts[i]);
                  });
                  const nextAlts = next.map((u) => altByUrl.get(u) || "");
                  setLocalImages(next);
                  setLocalAlts(nextAlts);
                  await saveImages(next, nextAlts);
                }}
              />
              <PasteHtmlButton
                listingUrl={listingUrl}
                supabasePropertyId={linkedSbId || supabasePropertyId}
                propertyId={propertyId}
                seedProperty={seedProperty}
                sbQueryKey={sbQueryKey}
                currentImages={localImages}
                onImagesChange={async (next) => {
                  const altByUrl = new Map();
                  localImages.forEach((u, i) => {
                    if (u && localAlts[i]) altByUrl.set(u, localAlts[i]);
                  });
                  const nextAlts = next.map((u) => altByUrl.get(u) || "");
                  setLocalImages(next);
                  setLocalAlts(nextAlts);
                  await saveImages(next, nextAlts);
                }}
              />
            </>
          )}
          <Button size="sm" onClick={() => setAddOpen(true)}>
            <Plus className="w-3.5 h-3.5 mr-1.5" /> Add Image
          </Button>
        </div>
      </div>

      {localImages.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-gray-400 bg-gray-50 rounded-xl border border-dashed border-gray-200">
          <ImageIcon className="w-10 h-10 mb-3" />
          <p className="text-sm">No images yet. Drag & drop images here, or click Add Image.</p>
          <Button size="sm" variant="outline" className="mt-3" onClick={() => setAddOpen(true)}>
            <Plus className="w-3.5 h-3.5 mr-1.5" /> Add Image
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
          {localImages.map((url, index) => {
            const savedAlt = resolveSavedAlt({
              url,
              index,
              galleryUrls: localImages,
              photoUrls,
              photoAltTexts,
              localAlts,
              propertyName,
              rejectGeneric: true,
            });
            const alt = savedAlt || getGalleryAlt(altTextMap, url, index, propertyName);
            const hasCustomAlt = Boolean(savedAlt) && !isGenericAlt(savedAlt, propertyName);
            return (
              <div
                key={index}
                className={`relative ${dragOverIndex === index && dragSourceRef.current !== null ? "ring-2 ring-blue-400 rounded-lg" : ""}`}
                onDragOver={(e) => { e.preventDefault(); setDragOverIndex(index); }}
                onDrop={(e) => handleDrop(e, index)}
              >
                <div
                  draggable
                  onDragStart={() => { dragSourceRef.current = index; }}
                  onDragEnd={() => { dragSourceRef.current = null; setDragOverIndex(null); }}
                  onClick={() => {
                    // Ignore click that ends a drag-reorder.
                    if (dragSourceRef.current !== null) return;
                    openAltEditor(index);
                  }}
                  className={`relative group rounded-lg overflow-hidden border bg-gray-50 aspect-video cursor-pointer ${
                    dragSourceRef.current === index ? "opacity-40" : ""
                  } border-gray-100`}
                  title="Click to edit alt text"
                >
                  <img
                    src={getImageUrl(normalizeStorageUrl(url) || url, "small")}
                    alt={alt}
                    className="w-full h-full object-cover pointer-events-none"
                    onError={(e) => { e.target.style.display = "none"; }}
                  />
                  <div
                    className="absolute top-2 left-2 bg-black/40 text-white rounded p-1 opacity-0 group-hover:opacity-100 transition-opacity cursor-grab active:cursor-grabbing"
                    title="Drag to reorder"
                    onClick={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                  >
                    <GripVertical className="w-3.5 h-3.5" />
                  </div>
                  <button
                    onClick={(e) => { e.stopPropagation(); e.preventDefault(); handleDelete(index); }}
                    draggable={false}
                    disabled={deletingIndex === index}
                    className="absolute top-2 right-2 bg-red-500 text-white rounded-full p-1 opacity-0 group-hover:opacity-100 transition-opacity hover:bg-red-600 disabled:opacity-50"
                  >
                    {deletingIndex === index ? (
                      <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-2 py-1.5 opacity-0 group-hover:opacity-100 transition-opacity">
                    <p className="text-[10px] text-white/90 line-clamp-2 leading-snug">
                      {hasCustomAlt ? alt : "Add alt text"}
                    </p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Dialog
        open={!!altEdit}
        onOpenChange={(open) => {
          if (!open && !savingAlt) setAltEdit(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit image alt text</DialogTitle>
            <DialogDescription>
              Describe this photo for accessibility and SEO. Shown on the public property page.
            </DialogDescription>
          </DialogHeader>
          {altEdit && (
            <div className="space-y-3 py-1">
              <div className="rounded-lg overflow-hidden border border-gray-100 bg-gray-50 aspect-video">
                <img
                  src={getImageUrl(normalizeStorageUrl(altEdit.url) || altEdit.url, "medium")}
                  alt={altEdit.value || "Property photo"}
                  className="w-full h-full object-cover"
                />
              </div>
              <div>
                <label className="text-xs font-medium text-gray-600 mb-1 block">
                  Alt text · photo {altEdit.index + 1}
                </label>
                <Textarea
                  value={altEdit.value}
                  onChange={(e) => setAltEdit((prev) => (prev ? { ...prev, value: e.target.value } : prev))}
                  rows={4}
                  className="text-sm resize-y"
                  placeholder={`${propertyName} - Photo ${altEdit.index + 1}`}
                  autoFocus
                />
              </div>
            </div>
          )}
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setAltEdit(null)} disabled={savingAlt}>
              Cancel
            </Button>
            <Button onClick={saveAltText} disabled={savingAlt}>
              {savingAlt ? "Saving…" : "Save alt text"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add Image</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div
              onDragEnter={(e) => { e.preventDefault(); e.stopPropagation(); setDragActive(true); }}
              onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDragActive(true); }}
              onDragLeave={(e) => { e.preventDefault(); e.stopPropagation(); setDragActive(false); }}
              onDrop={(e) => {
                e.preventDefault(); e.stopPropagation();
                setDragActive(false);
                handleFiles(e.dataTransfer.files);
              }}
              className={`border-2 border-dashed rounded-lg p-4 text-center transition-colors cursor-pointer ${
                dragActive ? "border-blue-400 bg-blue-50" : "border-gray-200 hover:border-gray-300"
              }`}
              onClick={() => document.getElementById("sb-image-file-input")?.click()}
            >
              {uploading ? (
                <div className="flex flex-col items-center gap-2 py-2">
                  <div className="w-6 h-6 border-2 border-gray-300 border-t-blue-500 rounded-full animate-spin" />
                  <p className="text-xs text-gray-500">Uploading…</p>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-1.5 py-2">
                  <UploadCloud className="w-7 h-7 text-gray-400" />
                  <p className="text-xs text-gray-500">Drag & drop images here, or click to browse</p>
                </div>
              )}
              <input
                id="sb-image-file-input"
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => handleFiles(e.target.files)}
              />
            </div>

            <div className="flex items-center gap-2">
              <Input
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") handleAddUrl(); }}
                placeholder="…or paste an image URL"
                className="text-sm"
              />
              <Button size="sm" onClick={handleAddUrl} disabled={!newUrl.trim()}>
                Add
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}