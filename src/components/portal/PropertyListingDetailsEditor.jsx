import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import {
  Bed,
  ChevronDown,
  ChevronUp,
  Loader2,
  MapPin,
  Pencil,
  Plus,
  Save,
  Star,
  Trash2,
  Wifi,
  X,
} from "lucide-react";
import { toast } from "sonner";
import AmenitiesEditor, { AmenitiesSummary } from "@/components/properties/AmenitiesEditor";
import {
  buildEnrichedPatch,
  readEnrichedContent,
  reviewsToSave,
} from "@/lib/enrichedPropertyContent";

/**
 * Guest-facing listing sections stored on propdescription, plus the flat
 * amenities list and reviews. The save sends only these keys. The server
 * loads the current record and deep-merges them.
 */
export default function PropertyListingDetailsEditor({
  property,
  basePropertyId,
  supabaseRowId,
  supabaseUrl,
  onUpdated,
  initialEditing = false,
}) {
  const content = useMemo(() => readEnrichedContent(property), [property]);
  const [editing, setEditing] = useState(initialEditing);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(content);

  const startEdit = () => {
    setForm(readEnrichedContent(property));
    setEditing(true);
  };

  const patch = (partial) => setForm((prev) => ({ ...prev, ...partial }));

  const handleSave = async () => {
    setSaving(true);
    try {
      const entered = Array.isArray(form.reviews) ? form.reviews.length : 0;
      const reviews = reviewsToSave(form.reviews);
      const kept = reviews?.length || 0;
      if (entered > kept) {
        toast.error("Only 5-star reviews with text are saved. Other reviews were left out.");
      }

      const fields = {
        amenities: Array.isArray(form.amenities)
          ? form.amenities.map((item) => String(item || "").trim()).filter(Boolean)
          : [],
        propdescription: buildEnrichedPatch(form),
      };
      if (reviews) fields.reviews = reviews;

      const res = await base44.functions.invoke("updatePropertyContent", {
        basePropertyId: basePropertyId || undefined,
        supabaseRowId: supabaseRowId || undefined,
        supabaseUrl: supabaseUrl || undefined,
        fields,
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

  const hasAny =
    content.amenities.length ||
    content.generalAmenities.length ||
    content.indoorLiving.length ||
    content.outdoorLiving.length ||
    content.kitchenDining.length ||
    content.sleepingRooms.length ||
    content.sleepingSummary ||
    content.neighborhood ||
    content.nearby.length ||
    content.faq.length ||
    content.reviews.length ||
    content.reviewSummary.value ||
    content.reviewSummary.count;

  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-6 mb-4 impersonation-allow-writes">
      <div className="flex items-center justify-between border-b border-slate-50 pb-3 mb-4">
        <div>
          <h3 className="text-sm font-semibold text-[#0D1B2A]">Guest Listing Details</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Amenities, sleeping, neighborhood, nearby, FAQ, and reviews shown on the100collection.com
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
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide block mb-1.5">
              Amenities
            </label>
            <p className="text-[11px] text-slate-400 mb-2">The full flat list published with the property.</p>
            <AmenitiesEditor value={form.amenities} onChange={(amenities) => patch({ amenities })} />
          </div>
          <ChipListEditor
            label="General Amenities"
            hint="One tag at a time, for example wifi or parking"
            items={form.generalAmenities}
            onChange={(generalAmenities) => patch({ generalAmenities })}
          />
          <ChipListEditor
            label="Indoor Living"
            items={form.indoorLiving}
            onChange={(indoorLiving) => patch({ indoorLiving })}
          />
          <ChipListEditor
            label="Outdoor Living"
            items={form.outdoorLiving}
            onChange={(outdoorLiving) => patch({ outdoorLiving })}
          />
          <ChipListEditor
            label="Kitchen & Dining"
            items={form.kitchenDining}
            onChange={(kitchenDining) => patch({ kitchenDining })}
          />

          <SleepingEditor
            rooms={form.sleepingRooms}
            summary={form.sleepingSummary}
            onRooms={(sleepingRooms) => patch({ sleepingRooms })}
            onSummary={(sleepingSummary) => patch({ sleepingSummary })}
          />

          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide block mb-1.5">
              Neighborhood
            </label>
            <p className="text-[11px] text-slate-400 mb-1.5">Separate paragraphs with a blank line.</p>
            <textarea
              value={form.neighborhood}
              onChange={(e) => patch({ neighborhood: e.target.value })}
              rows={5}
              className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30 resize-y"
            />
          </div>

          <NearbyEditor items={form.nearby} onChange={(nearby) => patch({ nearby })} />
          <FaqEditor items={form.faq} onChange={(faq) => patch({ faq })} />
          <ReviewsEditor
            reviews={form.reviews}
            summary={form.reviewSummary}
            onReviews={(reviews) => patch({ reviews })}
            onSummary={(reviewSummary) => patch({ reviewSummary })}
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
      ) : (
        <div className="space-y-6">
          <section>
            <h4 className="text-xs font-semibold text-[#C9A96E] uppercase tracking-wide mb-3 flex items-center gap-1.5">
              <Wifi className="w-3.5 h-3.5" />
              Amenities
            </h4>
            <AmenitiesSummary value={content.amenities} />
          </section>
          <AmenitySection title="General Amenities" items={content.generalAmenities} />
          <AmenitySection title="Indoor Living" items={content.indoorLiving} />
          <AmenitySection title="Outdoor Living" items={content.outdoorLiving} />
          <AmenitySection title="Kitchen & Dining" items={content.kitchenDining} />
          {(content.sleepingRooms.length > 0 || content.sleepingSummary) && (
            <section>
              <h4 className="text-xs font-semibold text-[#C9A96E] uppercase tracking-wide mb-3">Sleeping Arrangements</h4>
              {content.sleepingSummary && (
                <p className="text-sm text-slate-600 mb-3 whitespace-pre-wrap">{content.sleepingSummary}</p>
              )}
              <div className="space-y-3">
                {content.sleepingRooms.map((room, i) => (
                  <div key={i} className="rounded-xl border border-slate-100 bg-slate-50/60 px-4 py-3">
                    <div className="flex items-center gap-2 text-sm font-medium text-[#0D1B2A]">
                      <Bed className="w-3.5 h-3.5 text-slate-400" />
                      {room.name || `Room ${i + 1}`}
                    </div>
                    {room.beds.length > 0 && <p className="text-sm text-slate-600 mt-1">{room.beds.join(", ")}</p>}
                    {room.bath && <p className="text-xs text-slate-500 mt-1">Bath: {room.bath}</p>}
                  </div>
                ))}
              </div>
            </section>
          )}
          {content.neighborhood && (
            <section>
              <h4 className="text-xs font-semibold text-[#C9A96E] uppercase tracking-wide mb-3">Neighborhood</h4>
              <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">{content.neighborhood}</p>
            </section>
          )}
          {content.nearby.length > 0 && (
            <section>
              <h4 className="text-xs font-semibold text-[#C9A96E] uppercase tracking-wide mb-3">Nearby</h4>
              <ul className="space-y-1.5">
                {content.nearby.map((item, i) => (
                  <li key={i} className="text-sm text-slate-700 flex items-center gap-2">
                    <MapPin className="w-3.5 h-3.5 text-slate-400" />
                    <span>{item.name}</span>
                    <span className="text-xs text-slate-400">
                      {[
                        item.walk_min !== "" && item.walk_min != null ? `${item.walk_min} min walk` : "",
                        item.drive_min !== "" && item.drive_min != null ? `${item.drive_min} min drive` : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {content.faq.length > 0 && (
            <section>
              <h4 className="text-xs font-semibold text-[#C9A96E] uppercase tracking-wide mb-3">FAQ</h4>
              <div className="space-y-3">
                {content.faq.map((item, i) => (
                  <div key={i}>
                    <p className="text-sm font-medium text-[#0D1B2A]">{item.q}</p>
                    <p className="text-sm text-slate-600 mt-0.5 whitespace-pre-wrap">{item.a}</p>
                  </div>
                ))}
              </div>
            </section>
          )}
          {(content.reviews.length > 0 || content.reviewSummary.value || content.reviewSummary.count) && (
            <section>
              <h4 className="text-xs font-semibold text-[#C9A96E] uppercase tracking-wide mb-3">Reviews</h4>
              {(content.reviewSummary.value || content.reviewSummary.count) && (
                <p className="text-sm text-slate-600 mb-3">
                  {content.reviewSummary.value ? `${content.reviewSummary.value} / 5` : "Rating"}
                  {content.reviewSummary.count ? ` · ${content.reviewSummary.count} reviews` : ""}
                  {content.reviewSummary.source ? ` · ${content.reviewSummary.source}` : ""}
                </p>
              )}
              <div className="space-y-3">
                {content.reviews.map((review, i) => (
                  <div key={i} className="rounded-xl border border-slate-100 bg-slate-50/60 px-4 py-3">
                    <p className="text-xs text-slate-400 mb-1">
                      {review.rating} stars{review.date ? ` · ${review.date}` : ""}
                      {review.source ? ` · ${review.source}` : ""}
                    </p>
                    <p className="text-sm text-slate-700 whitespace-pre-wrap">{review.text}</p>
                  </div>
                ))}
              </div>
            </section>
          )}
          {!hasAny && (
            <p className="text-sm text-slate-400 italic">
              No guest-facing amenities, rooms, neighborhood, FAQ, or reviews yet. Edit to add what visitors see on the public listing.
            </p>
          )}
        </div>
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
      <div className="flex flex-wrap gap-2">
        {items.map((item, i) => (
          <span key={i} className="text-xs text-slate-700 bg-slate-50 border border-slate-100 px-2.5 py-1 rounded-full">
            {item}
          </span>
        ))}
      </div>
    </section>
  );
}

function ChipListEditor({ label, hint = "", items, onChange }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const next = draft.trim();
    if (!next) return;
    onChange([...(items || []), next]);
    setDraft("");
  };
  return (
    <div>
      <label className="text-xs font-medium text-slate-600 uppercase tracking-wide block mb-1.5">{label}</label>
      {hint ? <p className="text-[11px] text-slate-400 mb-1.5">{hint}</p> : null}
      <div className="flex flex-wrap gap-2 mb-2">
        {(items || []).map((item, i) => (
          <span
            key={`${item}-${i}`}
            className="inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded-full bg-[#0D1B2A] text-white"
          >
            {item}
            <button
              type="button"
              onClick={() => onChange(items.filter((_, idx) => idx !== i))}
              className="ml-0.5 rounded-full hover:bg-white/15"
              aria-label={`Remove ${item}`}
            >
              <X className="w-3 h-3" />
            </button>
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          placeholder="Add a tag"
          className="flex-1 px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30"
        />
        <button type="button" onClick={add} className="text-xs font-medium text-[#C9A96E] px-3">
          Add
        </button>
      </div>
    </div>
  );
}

function SleepingEditor({ rooms, summary, onRooms, onSummary }) {
  const update = (index, partial) => {
    onRooms(rooms.map((room, i) => (i === index ? { ...room, ...partial } : room)));
  };
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Sleeping Arrangements</label>
        <button
          type="button"
          onClick={() => onRooms([...(rooms || []), { name: `Room ${rooms.length + 1}`, beds: [], bath: "" }])}
          className="flex items-center gap-1 text-xs font-medium text-[#C9A96E] hover:text-[#A68B4B]"
        >
          <Plus className="w-3.5 h-3.5" /> Add Room
        </button>
      </div>
      <textarea
        value={summary}
        onChange={(e) => onSummary(e.target.value)}
        rows={2}
        placeholder="Sleeping summary, for example Sleeps 8 across four bedrooms"
        className="w-full mb-3 px-3 py-2.5 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30 resize-y"
      />
      <div className="space-y-3">
        {(rooms || []).map((room, i) => (
          <div key={i} className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 space-y-2">
            <div className="flex items-center gap-2">
              <Bed className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <input
                value={room.name}
                onChange={(e) => update(i, { name: e.target.value })}
                placeholder={`Room ${i + 1}`}
                className="flex-1 text-sm font-medium bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30"
              />
              <button
                type="button"
                onClick={() => onRooms(rooms.filter((_, idx) => idx !== i))}
                className="text-slate-300 hover:text-red-500 p-1"
                title="Remove room"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
            <input
              value={(room.beds || []).join(", ")}
              onChange={(e) =>
                update(i, {
                  beds: e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
              placeholder="Beds (King, Queen sofa)"
              className="w-full text-sm bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30"
            />
            <input
              value={room.bath || ""}
              onChange={(e) => update(i, { bath: e.target.value })}
              placeholder="Bath (optional, for example Ensuite)"
              className="w-full text-sm bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30"
            />
          </div>
        ))}
        {(rooms || []).length === 0 && <p className="text-sm text-slate-400 italic">No rooms listed yet.</p>}
      </div>
    </div>
  );
}

function NearbyEditor({ items, onChange }) {
  const update = (index, partial) => onChange(items.map((item, i) => (i === index ? { ...item, ...partial } : item)));
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Nearby</label>
        <button
          type="button"
          onClick={() => onChange([...(items || []), { name: "", walk_min: "", drive_min: "" }])}
          className="flex items-center gap-1 text-xs font-medium text-[#C9A96E]"
        >
          <Plus className="w-3.5 h-3.5" /> Add Place
        </button>
      </div>
      <div className="space-y-2">
        {(items || []).map((item, i) => (
          <div key={i} className="grid grid-cols-1 sm:grid-cols-[1fr_90px_90px_auto] gap-2">
            <input
              value={item.name}
              onChange={(e) => update(i, { name: e.target.value })}
              placeholder="Place name"
              className="px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30"
            />
            <input
              value={item.walk_min}
              onChange={(e) => update(i, { walk_min: e.target.value })}
              placeholder="Walk min"
              inputMode="numeric"
              className="px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30"
            />
            <input
              value={item.drive_min}
              onChange={(e) => update(i, { drive_min: e.target.value })}
              placeholder="Drive min"
              inputMode="numeric"
              className="px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30"
            />
            <button type="button" onClick={() => onChange(items.filter((_, idx) => idx !== i))} className="text-slate-300 hover:text-red-500 px-2">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function FaqEditor({ items, onChange }) {
  const update = (index, partial) => onChange(items.map((item, i) => (i === index ? { ...item, ...partial } : item)));
  const move = (index, dir) => {
    const next = [...items];
    const target = index + dir;
    if (target < 0 || target >= next.length) return;
    const [row] = next.splice(index, 1);
    next.splice(target, 0, row);
    onChange(next);
  };
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">FAQ</label>
        <button
          type="button"
          onClick={() => onChange([...(items || []), { q: "", a: "" }])}
          className="flex items-center gap-1 text-xs font-medium text-[#C9A96E]"
        >
          <Plus className="w-3.5 h-3.5" /> Add Question
        </button>
      </div>
      <div className="space-y-3">
        {(items || []).map((item, i) => (
          <div key={i} className="rounded-xl border border-slate-200 p-3 space-y-2">
            <div className="flex items-center gap-2">
              <input
                value={item.q}
                onChange={(e) => update(i, { q: e.target.value })}
                placeholder="Question"
                className="flex-1 text-sm font-medium bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30"
              />
              <button type="button" onClick={() => move(i, -1)} className="text-slate-300 hover:text-slate-600" title="Move up">
                <ChevronUp className="w-4 h-4" />
              </button>
              <button type="button" onClick={() => move(i, 1)} className="text-slate-300 hover:text-slate-600" title="Move down">
                <ChevronDown className="w-4 h-4" />
              </button>
              <button type="button" onClick={() => onChange(items.filter((_, idx) => idx !== i))} className="text-slate-300 hover:text-red-500">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
            <textarea
              value={item.a}
              onChange={(e) => update(i, { a: e.target.value })}
              placeholder="Answer"
              rows={2}
              className="w-full text-sm bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30 resize-y"
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function ReviewsEditor({ reviews, summary, onReviews, onSummary }) {
  const update = (index, partial) =>
    onReviews(reviews.map((review, i) => (i === index ? { ...review, ...partial } : review)));
  const field = "w-full text-sm bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30";
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Reviews</label>
        <button
          type="button"
          onClick={() =>
            onReviews([
              ...(reviews || []),
              { rating: 5, date: "", text: "", source: "Stay Charlottesville" },
            ])
          }
          className="flex items-center gap-1 text-xs font-medium text-[#C9A96E]"
        >
          <Plus className="w-3.5 h-3.5" /> Add Review
        </button>
      </div>
      <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2 mb-3 flex items-start gap-1.5">
        <Star className="w-3.5 h-3.5 mt-0.5 shrink-0" />
        Only 5-star reviews should be added. Reviews below 5 stars are not saved.
      </p>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3">
        <input
          value={summary.value}
          onChange={(e) => onSummary({ ...summary, value: e.target.value })}
          placeholder="Rating"
          className={field}
        />
        <input
          value={summary.count}
          onChange={(e) => onSummary({ ...summary, count: e.target.value })}
          placeholder="Count"
          className={field}
        />
        <input
          value={summary.source}
          onChange={(e) => onSummary({ ...summary, source: e.target.value })}
          placeholder="Source"
          className={field}
        />
        <input
          value={summary.source_url}
          onChange={(e) => onSummary({ ...summary, source_url: e.target.value })}
          placeholder="Source URL"
          className={field}
        />
      </div>
      <div className="space-y-3">
        {(reviews || []).map((review, i) => (
          <div key={i} className="rounded-xl border border-slate-200 p-3 space-y-2">
            <div className="grid grid-cols-2 sm:grid-cols-[80px_140px_1fr_auto] gap-2">
              <input
                value={review.rating}
                onChange={(e) => update(i, { rating: e.target.value })}
                placeholder="5"
                className={field}
              />
              <input
                value={review.date}
                onChange={(e) => update(i, { date: e.target.value })}
                placeholder="YYYY-MM-DD"
                className={field}
              />
              <input
                value={review.source}
                onChange={(e) => update(i, { source: e.target.value })}
                placeholder="Stay Charlottesville"
                className={field}
              />
              <button type="button" onClick={() => onReviews(reviews.filter((_, idx) => idx !== i))} className="text-slate-300 hover:text-red-500">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
            <textarea
              value={review.text}
              onChange={(e) => update(i, { text: e.target.value })}
              placeholder="Review text"
              rows={3}
              className="w-full text-sm bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30 resize-y"
            />
          </div>
        ))}
      </div>
    </div>
  );
}
