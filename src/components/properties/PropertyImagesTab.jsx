import React, { useMemo } from "react";
import { ImageIcon } from "lucide-react";
import { imageUrlFromMetadata } from "@/lib/supabase";
import { usePropertyImages } from "@/hooks/usePropertyImages";
import { displayGalleryUrls } from "@/lib/cmsPropertyGallery";
import SupabaseImagesGallery from "./SupabaseImagesGallery";

/**
 * Admin Images tab.
 * A saved CMS gallery is the only source of truth. Metadata and Base44
 * photo_urls seed the editor only when no gallery has been stored yet.
 */
export default function PropertyImagesTab({
  listingUrl,
  propertyImages = [],
  photoUrls = [],
  photoAltTexts = [],
  propertyName = "Property",
  supabasePropertyId,
  propertyId,
  seedProperty,
  sbQueryKey,
  onSupabaseId,
  galleryStored = false,
}) {
  const { data: metadataImagesData } = usePropertyImages(listingUrl);
  const metadataImages = Array.isArray(metadataImagesData) ? metadataImagesData : [];

  const galleryImages = useMemo(() => {
    const metadataUrls = metadataImages
      .map((img) => imageUrlFromMetadata(img))
      .filter(Boolean);
    return displayGalleryUrls({
      saved: galleryStored ? propertyImages : null,
      fallbacks: [
        ...(Array.isArray(propertyImages) ? propertyImages : []),
        ...(Array.isArray(photoUrls) ? photoUrls : []),
      ],
      metadataUrls,
    });
  }, [propertyImages, photoUrls, metadataImages, galleryStored]);

  const canEdit = Boolean(propertyId || supabasePropertyId || listingUrl);

  if (!canEdit) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-gray-400">
        <ImageIcon className="w-10 h-10 mb-3" />
        <p className="text-sm">No property linked yet. Save the property before managing images.</p>
      </div>
    );
  }

  return (
    <SupabaseImagesGallery
      images={galleryImages}
      photoUrls={galleryImages}
      photoAltTexts={photoAltTexts}
      propertyName={propertyName}
      supabasePropertyId={supabasePropertyId}
      propertyId={propertyId}
      seedProperty={seedProperty}
      sbQueryKey={sbQueryKey}
      listingUrl={listingUrl}
      onSupabaseId={onSupabaseId}
    />
  );
}
