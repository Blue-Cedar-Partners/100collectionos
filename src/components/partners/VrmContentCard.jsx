import React, { useState, useEffect } from "react";
import { cms } from "@/lib/cms";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Save, FileText, ExternalLink, Upload, ImagePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { uploadPropertyImage } from "@/lib/propertyImagesBlob";

// ── Sanity Portable Text helpers ────────────────────────────────────────────

function portableTextToPlainText(json) {
  if (!json) return "";
  try {
    const blocks = typeof json === "string" ? JSON.parse(json) : json;
    if (!Array.isArray(blocks)) return "";
    return blocks
      .map((block) => {
        if (block._type === "block" && Array.isArray(block.children)) {
          return block.children.map((child) => child.text || "").join("");
        }
        return "";
      })
      .filter((t) => t !== "")
      .join("\n\n");
  } catch {
    return "";
  }
}

function genKey() {
  return Math.random().toString(36).slice(2, 12);
}

function plainTextToPortableText(text) {
  if (!text || !text.trim()) return [];
  return text
    .split(/\n\n+/)
    .filter((p) => p.trim())
    .map((para) => ({
      _key: genKey(),
      _type: "block",
      style: "normal",
      markDefs: [],
      children: [{ _key: genKey(), _type: "span", text: para.trim(), marks: [] }],
    }));
}

// ── Component ────────────────────────────────────────────────────────────────
// Branding (name, title, logo, headshot, bio) is edited in PartnerProfileAdminCard
// and synced to vrms. This card only covers destination-page copy that is unique
// to the public destination About section.

export default function VrmContentCard({ partnerName }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: vrm, isLoading } = useQuery({
    queryKey: ["cms-vrm-content", partnerName],
    queryFn: async () => {
      const res = await cms.list("vrms", { partner_name: partnerName }, null, 1);
      if (res?.error) throw new Error(res.error);
      return res?.items?.[0] || null;
    },
    enabled: !!partnerName,
  });

  const [bodyText, setBodyText] = useState("");
  const [heroUrl, setHeroUrl] = useState("");
  const [muxPlaybackId, setMuxPlaybackId] = useState("");
  const [uploadingHero, setUploadingHero] = useState(false);

  useEffect(() => {
    if (vrm) {
      setBodyText(vrm.body_text || portableTextToPlainText(vrm.body_json) || "");
      setHeroUrl(vrm.main_image_url || "");
      setMuxPlaybackId(vrm.mux_playback_id || "");
    }
  }, [vrm]);

  const updateMutation = useMutation({
    mutationFn: async (data) => {
      const res = await cms.update("vrms", vrm.id, data);
      if (res?.error) throw new Error(res.error);
      return res;
    },
    onSuccess: () => {
      toast({ title: "Destination page content saved to Neon." });
      queryClient.invalidateQueries({ queryKey: ["cms-vrm-content", partnerName] });
    },
    onError: (e) => {
      toast({ title: "Failed to update content.", description: e?.message, variant: "destructive" });
    },
  });

  const handleHeroUpload = async (e) => {
    const file = e.target?.files?.[0];
    if (!file) return;
    if (!String(file.type || "").startsWith("image/")) {
      toast({ variant: "destructive", title: "Please choose an image file" });
      return;
    }
    setUploadingHero(true);
    try {
      const file_url = await uploadPropertyImage(file);
      setHeroUrl(file_url);
      toast({ title: "Destination hero uploaded" });
    } catch (err) {
      toast({ variant: "destructive", title: "Upload failed", description: err?.message });
    } finally {
      setUploadingHero(false);
      if (e.target) e.target.value = "";
    }
  };

  const handleSave = () => {
    const muxId = String(muxPlaybackId || "").trim() || null;
    updateMutation.mutate({
      body_text: bodyText || null,
      body_json: plainTextToPortableText(bodyText),
      main_image_url: heroUrl || null,
      mux_playback_id: muxId,
      video_json: muxId ? { _type: "mux.video", asset: { playbackId: muxId } } : null,
    });
  };

  if (isLoading) {
    return (
      <div className="bg-white rounded-xl border border-gray-100 p-5 flex items-center justify-center">
        <Loader2 className="w-5 h-5 text-gray-400 animate-spin" />
      </div>
    );
  }

  if (!vrm) return null;

  const PUBLIC_SITE = "https://theonehundredcollection.com";
  const destSlugs = [
    ...(Array.isArray(vrm.destination_slugs) ? vrm.destination_slugs : []),
    vrm.first_destination_slug,
  ]
    .map((s) => String(s || "").trim())
    .filter(Boolean)
    .filter((s, i, arr) => arr.indexOf(s) === i);
  const primaryDest = destSlugs[0] || null;
  const destinationUrl = primaryDest
    ? vrm.slug
      ? `${PUBLIC_SITE}/destinations/${primaryDest}/${vrm.slug}`
      : `${PUBLIC_SITE}/destinations/${primaryDest}`
    : null;

  return (
    <div className="bg-white rounded-xl border border-gray-100 p-5">
      <div className="flex items-center justify-between mb-1">
        <h4 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
          <FileText className="w-4 h-4 text-gray-400" /> Destination About Text
        </h4>
        <div className="flex items-center gap-2">
          {destinationUrl && (
            <a
              href={destinationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs text-[#A68B4B] hover:underline flex items-center gap-1"
            >
              View live page <ExternalLink className="w-3 h-3" />
            </a>
          )}
          <Button size="sm" onClick={handleSave} disabled={updateMutation.isPending}>
            {updateMutation.isPending ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
            ) : (
              <Save className="w-3.5 h-3.5 mr-1" />
            )}
            Save
          </Button>
        </div>
      </div>
      {destSlugs.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-3">
          {destSlugs.map((slug) => (
            <a
              key={slug}
              href={`${PUBLIC_SITE}/destinations/${slug}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md bg-slate-50 border border-slate-200 text-slate-600 hover:text-[#A68B4B] hover:border-[#C9A96E]"
            >
              {`/destinations/${slug}`}
              <ExternalLink className="w-3 h-3" />
            </a>
          ))}
        </div>
      )}
      <p className="text-xs text-gray-500 mb-4">
        Hero image and market description for the public destination page. Partner name, title, logo,
        and bio are edited above in Partner Profile & Branding.
      </p>

      <div className="space-y-5">
        <div>
          <Label className="text-xs text-gray-500 mb-1.5 block">Destination Hero Image</Label>
          <div className="flex items-start gap-3">
            {heroUrl ? (
              <img
                src={heroUrl}
                alt=""
                className="w-full max-w-md max-h-40 object-cover rounded-lg border border-gray-100"
              />
            ) : (
              <div className="w-full max-w-md h-28 rounded-lg border border-dashed border-gray-200 bg-gray-50 flex items-center justify-center text-gray-300">
                <ImagePlus className="w-6 h-6" />
              </div>
            )}
            <div className="flex flex-col gap-1 shrink-0 pt-1">
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[#C9A96E] hover:underline cursor-pointer">
                {uploadingHero ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                {heroUrl ? "Replace" : "Upload"}
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  disabled={uploadingHero}
                  onChange={handleHeroUpload}
                />
              </label>
              {heroUrl && (
                <button
                  type="button"
                  onClick={() => setHeroUrl("")}
                  className="text-[11px] text-gray-400 hover:text-red-500 text-left"
                >
                  Remove
                </button>
              )}
              <p className="text-[10px] text-gray-400">Wide hero at the top of the destination page (16:9 recommended)</p>
            </div>
          </div>
        </div>

        <div>
          <Label className="text-xs text-gray-500 mb-1.5 block">Destination Mux video</Label>
          <input
            value={muxPlaybackId}
            onChange={(e) => setMuxPlaybackId(e.target.value)}
            placeholder="Mux playback ID"
            className="w-full text-sm border border-gray-200 rounded-md px-3 py-2 focus:outline-none focus:ring-1 focus:ring-[#C9A96E]"
          />
          {muxPlaybackId ? (
            <div className="mt-2 rounded-lg overflow-hidden border border-gray-200 bg-black aspect-video max-w-md">
              <iframe
                title="Mux destination video"
                src={`https://player.mux.com/${encodeURIComponent(String(muxPlaybackId).trim())}`}
                allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture"
                allowFullScreen
                className="w-full h-full"
              />
            </div>
          ) : (
            <p className="text-[11px] text-gray-400 mt-1">Paste a Mux playback ID to preview the destinations-card video.</p>
          )}
        </div>

        <div>
          <Label className="text-xs text-gray-500">Destination Text</Label>
          <Textarea
            value={bodyText}
            onChange={(e) => setBodyText(e.target.value)}
            rows={7}
            placeholder="Destination description shown on the destination page"
            className="mt-1"
          />
          <p className="text-xs text-gray-400 mt-1">Separate paragraphs with a blank line.</p>
        </div>
      </div>
    </div>
  );
}
