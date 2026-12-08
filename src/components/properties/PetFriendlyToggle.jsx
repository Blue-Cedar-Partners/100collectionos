import React, { useEffect, useMemo, useState } from "react";
import { ExternalLink, Loader2, PawPrint } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/use-toast";
import { normalizeFilteredAmenities } from "@/lib/filteredAmenities";

function isPetFriendlyValue(value) {
  if (value === true || value === 1) return true;
  if (value === false || value === 0 || value == null) return false;
  const s = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "y"].includes(s)) return true;
  if (["false", "0", "no", "n", ""].includes(s)) return false;
  return false;
}

/**
 * Dedicated Property Detail control for the public "Pet Friendly" badge.
 * Writes pet_friendly + keeps filtered_amenities / pet_policy_url in sync.
 */
export default function PetFriendlyToggle({
  property,
  basePropertyId,
  supabaseRowId,
  supabaseUrl,
  onUpdated,
}) {
  const { toast } = useToast();
  const initialOn = useMemo(() => {
    if (isPetFriendlyValue(property?.pet_friendly)) return true;
    const filters = normalizeFilteredAmenities(property?.filtered_amenities);
    return filters.includes("pet_friendly");
  }, [property?.pet_friendly, property?.filtered_amenities]);

  const [enabled, setEnabled] = useState(initialOn);
  const [policyUrl, setPolicyUrl] = useState(property?.pet_policy_url || "");
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setEnabled(initialOn);
    setPolicyUrl(property?.pet_policy_url || "");
    setDirty(false);
  }, [initialOn, property?.pet_policy_url, property?.id]);

  const save = async () => {
    setSaving(true);
    try {
      const currentFilters = normalizeFilteredAmenities(property?.filtered_amenities);
      const filtered_amenities = enabled
        ? Array.from(new Set([...currentFilters, "pet_friendly"]))
        : currentFilters.filter((key) => key !== "pet_friendly");

      const res = await base44.functions.invoke("updatePropertyContent", {
        basePropertyId: basePropertyId || undefined,
        supabaseRowId: supabaseRowId || undefined,
        supabaseUrl: supabaseUrl || undefined,
        fields: {
          pet_friendly: enabled,
          pet_policy_url: enabled ? String(policyUrl || "").trim() || null : null,
          filtered_amenities,
        },
      });
      const body = res?.data || res;
      if (body?.error) {
        toast({ title: "Could not save", description: body.error, variant: "destructive" });
        return;
      }
      toast({
        title: enabled ? "Marked pet friendly" : "Pet friendly turned off",
        description: "Synced to the public property page.",
      });
      setDirty(false);
      onUpdated?.();
    } catch (e) {
      toast({
        title: "Could not save",
        description: e?.message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-6 mb-4 impersonation-allow-writes">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-[#0D1B2A] flex items-center gap-2">
            <PawPrint className="w-4 h-4 text-[#C9A96E]" />
            Pet Friendly
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            Controls the Pet Friendly badge on the100collection.com property page.
          </p>
        </div>
        <Switch
          checked={enabled}
          disabled={saving}
          onCheckedChange={(checked) => {
            setEnabled(checked);
            setDirty(true);
            if (!checked) setPolicyUrl("");
          }}
          data-impersonation-exempt
        />
      </div>

      {enabled && (
        <div className="mt-4">
          <label className="text-[11px] text-gray-500 block mb-1">
            Pet policy URL (optional)
          </label>
          <div className="flex items-center gap-2">
            <input
              type="url"
              value={policyUrl}
              disabled={saving}
              onChange={(e) => {
                setPolicyUrl(e.target.value);
                setDirty(true);
              }}
              placeholder="https://partner-site.com/pet-policy"
              className="flex-1 px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30"
              data-impersonation-exempt
            />
            {policyUrl ? (
              <a
                href={policyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-slate-400 hover:text-[#C9A96E]"
                title="Open policy"
              >
                <ExternalLink className="w-4 h-4" />
              </a>
            ) : null}
          </div>
        </div>
      )}

      <div className="mt-4 flex items-center gap-2">
        <button
          type="button"
          disabled={!dirty || saving}
          onClick={save}
          data-impersonation-exempt
          className="inline-flex items-center gap-1.5 text-xs font-medium text-white bg-[#0D1B2A] hover:bg-[#1a2d42] disabled:opacity-50 px-3 py-1.5 rounded-md"
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
          {saving ? "Saving…" : "Save"}
        </button>
        {dirty ? (
          <span className="text-[11px] text-amber-600">Unsaved changes</span>
        ) : (
          <span className={`text-[11px] ${enabled ? "text-emerald-600" : "text-slate-400"}`}>
            {enabled ? "On" : "Off"}
          </span>
        )}
      </div>
    </div>
  );
}
