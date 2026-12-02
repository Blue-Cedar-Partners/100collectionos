import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Bed, Loader2, Pencil, Plus, Save, Trash2, Wifi, X } from "lucide-react";
import { toast } from "sonner";
import { listingDetailsFromPropDescription } from "@/lib/parsePropDescription";

/**
 * Partner editor for the guest-facing listing sections that the public
 * property page renders from `propdescription`:
 *   - Bedrooms (sleepingArrangements.bedrooms)
 *   - General Amenities / Indoor Living / Outdoor Living / Kitchen & Dining
 */
export default function PropertyListingDetailsEditor({
  property,
  basePropertyId,
  supabaseRowId,
  supabaseUrl,
  onUpdated,
}) {
  const source = property?.propdescription ?? property?.internal_notes;
  const initial = useMemo(() => listingDetailsFromPropDescription(source), [source]);

  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [bedrooms, setBedrooms] = useState(initial.bedrooms);
  const [generalAmenities, setGeneralAmenities] = useState(initial.generalAmenities);
  const [indoorLiving, setIndoorLiving] = useState(initial.indoorLiving);
  const [outdoorLiving, setOutdoorLiving] = useState(initial.outdoorLiving);
  const [kitchenDining, setKitchenDining] = useState(initial.kitchenDining);

  const startEdit = () => {
    const next = listingDetailsFromPropDescription(property?.propdescription ?? property?.internal_notes);
    setBedrooms(
      next.bedrooms.map((br) => ({
        name: br?.name || "",
        beds: Array.isArray(br?.beds) ? [...br.beds] : [],
        features: Array.isArray(br?.features) ? [...br.features] : [],
      }))
    );
    setGeneralAmenities([...next.generalAmenities]);
    setIndoorLiving([...next.indoorLiving]);
    setOutdoorLiving([...next.outdoorLiving]);
    setKitchenDining([...next.kitchenDining]);
    setEditing(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const baseNotes = listingDetailsFromPropDescription(
        property?.propdescription ?? property?.internal_notes
      ).notes;
      const cleanedBedrooms = bedrooms
        .map((br) => ({
          name: String(br.name || "").trim(),
          beds: (Array.isArray(br.beds) ? br.beds : [])
            .map((b) => String(b || "").trim())
            .filter(Boolean),
          features: (Array.isArray(br.features) ? br.features : [])
            .map((f) => String(f || "").trim())
            .filter(Boolean),
        }))
        .filter((br) => br.name || br.beds.length || br.features.length);

      const propdescription = {
        ...baseNotes,
        sleepingArrangements: {
          ...(baseNotes.sleepingArrangements || {}),
          bedrooms: cleanedBedrooms,
          total: {
            ...(baseNotes.sleepingArrangements?.total || {}),
            bedrooms: cleanedBedrooms.length,
          },
        },
        generalAmenities: generalAmenities.map((s) => String(s || "").trim()).filter(Boolean),
        indoorLiving: indoorLiving.map((s) => String(s || "").trim()).filter(Boolean),
        outdoorLiving: outdoorLiving.map((s) => String(s || "").trim()).filter(Boolean),
        kitchenDining: kitchenDining.map((s) => String(s || "").trim()).filter(Boolean),
      };

      const res = await base44.functions.invoke("updatePropertyContent", {
        basePropertyId: basePropertyId || undefined,
        supabaseRowId: supabaseRowId || undefined,
        supabaseUrl: supabaseUrl || undefined,
        fields: { propdescription },
      });

      const body = res?.data || res;
      if (body?.error) {
        toast.error(body.error);
        return;
      }

      toast.success("Listing details saved — synced to the public property page.");
      setEditing(false);
      onUpdated?.();
    } catch (e) {
      console.error("[PropertyListingDetailsEditor] save failed", e);
      toast.error(e?.message || "Failed to save. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const display = listingDetailsFromPropDescription(source);
  const hasAny =
    display.bedrooms.length > 0 ||
    display.generalAmenities.length > 0 ||
    display.indoorLiving.length > 0 ||
    display.outdoorLiving.length > 0 ||
    display.kitchenDining.length > 0;

  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-6 mb-4 impersonation-allow-writes">
      <div className="flex items-center justify-between border-b border-slate-50 pb-3 mb-4">
        <div>
          <h3 className="text-sm font-semibold text-[#0D1B2A]">Guest Listing Details</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Same bedrooms &amp; amenity sections shown on the100collection.com
          </p>
        </div>
        {!editing && (
          <button
            type="button"
            data-impersonation-exempt
            onClick={startEdit}
            className="flex items-center gap-1.5 text-xs font-medium text-[#C9A96E] hover:text-[#A68B4B] transition-colors"
          >
            <Pencil className="w-3 h-3" /> Edit Listing Details
          </button>
        )}
      </div>

      {editing ? (
        <div className="space-y-6">
          <BedroomEditor bedrooms={bedrooms} setBedrooms={setBedrooms} />
          <ListEditor
            label="General Amenities"
            hint="e.g. wifi, washer, parking"
            items={generalAmenities}
            setItems={setGeneralAmenities}
          />
          <ListEditor
            label="Indoor Living"
            items={indoorLiving}
            setItems={setIndoorLiving}
          />
          <ListEditor
            label="Outdoor Living"
            items={outdoorLiving}
            setItems={setOutdoorLiving}
          />
          <ListEditor
            label="Kitchen & Dining"
            items={kitchenDining}
            setItems={setKitchenDining}
          />

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              data-impersonation-exempt
              onClick={() => setEditing(false)}
              disabled={saving}
              className="flex items-center gap-1.5 border border-slate-200 text-slate-600 text-sm px-4 py-2 rounded-xl hover:bg-slate-50 disabled:opacity-50 transition-colors"
            >
              <X className="w-3.5 h-3.5" /> Cancel
            </button>
            <button
              type="button"
              data-impersonation-exempt
              onClick={handleSave}
              disabled={saving}
              className="flex items-center gap-1.5 bg-[#0D1B2A] text-white text-sm font-medium px-5 py-2 rounded-xl hover:bg-[#1a2e45] disabled:opacity-50 transition-colors"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              {saving ? "Saving…" : "Save Changes"}
            </button>
          </div>
        </div>
      ) : hasAny ? (
        <div className="space-y-6">
          {display.bedrooms.length > 0 && (
            <section>
              <h4 className="text-xs font-semibold text-[#C9A96E] uppercase tracking-wide mb-3">Bedrooms</h4>
              <div className="space-y-3">
                {display.bedrooms.map((br, i) => (
                  <div key={i} className="rounded-xl border border-slate-100 bg-slate-50/60 px-4 py-3">
                    <div className="flex items-center gap-2 text-sm font-medium text-[#0D1B2A]">
                      <Bed className="w-3.5 h-3.5 text-slate-400" />
                      {br.name || `Bedroom ${i + 1}`}
                    </div>
                    {Array.isArray(br.beds) && br.beds.length > 0 && (
                      <p className="text-sm text-slate-600 mt-1">{br.beds.join(", ")}</p>
                    )}
                    {Array.isArray(br.features) && br.features.length > 0 && (
                      <ul className="mt-2 space-y-1">
                        {br.features.map((f, fi) => (
                          <li key={fi} className="text-xs text-slate-500">• {f}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          <AmenitySection title="General Amenities" items={display.generalAmenities} icon />
          <AmenitySection title="Indoor Living" items={display.indoorLiving} />
          <AmenitySection title="Outdoor Living" items={display.outdoorLiving} />
          <AmenitySection title="Kitchen & Dining" items={display.kitchenDining} />
        </div>
      ) : (
        <p className="text-sm text-slate-400 italic">
          No guest-facing bedrooms or amenities yet. Edit to add what visitors see on the public listing.
        </p>
      )}
    </div>
  );
}

function AmenitySection({ title, items, icon = false }) {
  if (!items?.length) return null;
  return (
    <section>
      <h4 className="text-xs font-semibold text-[#C9A96E] uppercase tracking-wide mb-3 flex items-center gap-1.5">
        {icon ? <Wifi className="w-3.5 h-3.5" /> : null}
        {title}
      </h4>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {items.map((item, i) => (
          <div key={i} className="flex items-center gap-2 text-sm text-slate-700">
            <span className="text-[#C9A96E]">•</span>
            <span className="capitalize">{item}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function ListEditor({ label, hint, items, setItems }) {
  return (
    <div>
      <label className="text-xs font-medium text-slate-600 uppercase tracking-wide block mb-1.5">
        {label}
      </label>
      {hint ? <p className="text-[11px] text-slate-400 mb-1.5">{hint}</p> : null}
      <textarea
        value={items.join("\n")}
        onChange={(e) =>
          setItems(
            e.target.value
              .split("\n")
              .map((line) => line.replace(/^\s*[•\-]\s*/, "").trimEnd())
          )
        }
        rows={Math.max(3, items.length || 3)}
        placeholder="One item per line"
        className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30 resize-y"
      />
    </div>
  );
}

function BedroomEditor({ bedrooms, setBedrooms }) {
  const update = (index, patch) => {
    setBedrooms((prev) => prev.map((br, i) => (i === index ? { ...br, ...patch } : br)));
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Bedrooms</label>
        <button
          type="button"
          onClick={() =>
            setBedrooms((prev) => [
              ...prev,
              { name: `Bedroom ${prev.length + 1}`, beds: [], features: [] },
            ])
          }
          className="flex items-center gap-1 text-xs font-medium text-[#C9A96E] hover:text-[#A68B4B]"
        >
          <Plus className="w-3.5 h-3.5" /> Add Bedroom
        </button>
      </div>
      <div className="space-y-3">
        {bedrooms.map((br, i) => (
          <div key={i} className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 space-y-2">
            <div className="flex items-center gap-2">
              <Bed className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <input
                value={br.name}
                onChange={(e) => update(i, { name: e.target.value })}
                placeholder={`Bedroom ${i + 1}`}
                className="flex-1 text-sm font-medium bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30"
              />
              <button
                type="button"
                onClick={() => setBedrooms((prev) => prev.filter((_, idx) => idx !== i))}
                className="text-slate-300 hover:text-red-500 p-1"
                title="Remove bedroom"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
            <input
              value={(br.beds || []).join(", ")}
              onChange={(e) =>
                update(i, {
                  beds: e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
              placeholder="Beds (e.g. King Bed, Queen Sofa)"
              className="w-full text-sm bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30"
            />
            <textarea
              value={(br.features || []).join("\n")}
              onChange={(e) =>
                update(i, {
                  features: e.target.value
                    .split("\n")
                    .map((line) => line.replace(/^\s*[•\-]\s*/, "").trimEnd())
                    .filter((line, idx, arr) => line || idx < arr.length - 1),
                })
              }
              placeholder="Features — one per line"
              rows={Math.max(2, (br.features || []).length || 2)}
              className="w-full text-xs bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30 resize-y"
            />
          </div>
        ))}
        {bedrooms.length === 0 && (
          <p className="text-sm text-slate-400 italic">No bedrooms listed yet.</p>
        )}
      </div>
    </div>
  );
}
