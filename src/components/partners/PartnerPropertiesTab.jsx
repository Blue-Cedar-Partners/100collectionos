import React, { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { cms } from "@/lib/cms";
import { Link } from "react-router-dom";
import { createPageUrl } from "@/utils";
import StatusBadge from "../shared/StatusBadge";
import EmptyState from "../shared/EmptyState";
import { Building2, CheckCircle2, Gift, GripVertical, Pencil, Plus, Sparkles, X, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import PropertyFormModal from "../properties/PropertyFormModal";
import AddPropertyWithAiModal from "../properties/AddPropertyWithAiModal";

const PROPERTY_STATUSES = [
  { value: "draft", label: "Draft" },
  { value: "active", label: "Active" },
  { value: "paused", label: "Paused" },
  { value: "inactive", label: "Inactive" },
];

const STATUS_SELECT_CLASS = {
  draft: "border-slate-200 bg-slate-50 text-slate-700",
  active: "border-emerald-200 bg-emerald-50 text-emerald-800",
  paused: "border-amber-200 bg-amber-50 text-amber-800",
  inactive: "border-slate-300 bg-slate-100 text-slate-600",
};

function LicenceSelector({ prop, lic, isChanging, isSaving, unusedLicenseRecords, stripeLicenses, availableStripeSlots, onApply, onCancel }) {
  const [selected, setSelected] = useState("");
  const options = isChanging ? stripeLicenses : unusedLicenseRecords;

  return (
    <div className="flex items-center gap-2">
      <select
        className="text-xs border border-blue-200 rounded px-2 py-1 bg-white focus:outline-none focus:ring-2 focus:ring-blue-300 max-w-[180px]"
        value={selected}
        onChange={e => setSelected(e.target.value)}
      >
        <option value="">{isChanging ? "Change licence…" : "Apply licence…"}</option>
        {options.map((c, i) => (
          <option key={c.id} value={c.id}>
            {c.property_name && c.id !== lic?.id ? `↩ ${c.property_name}` : `Licence ${i + 1}`}
            {c.paid_date ? ` (${c.paid_date})` : ""}
          </option>
        ))}
        {/* Show Stripe slot option when there are no unused records but Stripe has credits */}
        {!isChanging && unusedLicenseRecords.length === 0 && availableStripeSlots > 0 && (
          <option value="__new__">Apply from Stripe ({availableStripeSlots} available)</option>
        )}
      </select>
      <Button
        size="sm"
        disabled={!selected || isSaving}
        onClick={() => onApply(selected)}
        className="text-xs h-7 px-2.5 bg-blue-600 text-white hover:bg-blue-700"
      >
        {isSaving ? "…" : "Apply"}
      </Button>
      {isChanging && (
        <button onClick={onCancel} className="text-gray-400 hover:text-gray-600">
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}

function sortPartnerProperties(list) {
  return [...list].sort((a, b) => {
    const ao = a.partner_sort_order;
    const bo = b.partner_sort_order;
    const aHas = ao != null && ao !== "" && !Number.isNaN(Number(ao));
    const bHas = bo != null && bo !== "" && !Number.isNaN(Number(bo));
    if (aHas && bHas && Number(ao) !== Number(bo)) return Number(ao) - Number(bo);
    if (aHas && !bHas) return -1;
    if (!aHas && bHas) return 1;
    return String(a.property_name || "").localeCompare(String(b.property_name || ""));
  });
}

export default function PartnerPropertiesTab({ properties, partnerId, partner, stripeData, base44PartnerId }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuth();
  // propertyId -> true if in "change" mode
  const [changing, setChanging] = useState({});
  const [saving, setSaving] = useState(new Set());
  const [removing, setRemoving] = useState(new Set());
  const [statusSaving, setStatusSaving] = useState(new Set());
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [orderedProperties, setOrderedProperties] = useState(() => sortPartnerProperties(properties || []));
  const [reordering, setReordering] = useState(false);
  const [dragOverId, setDragOverId] = useState(null);
  const [dragSourceId, setDragSourceId] = useState(null);
  const dragSourceIdRef = useRef(null);

  useEffect(() => {
    setOrderedProperties(sortPartnerProperties(properties || []));
  }, [properties]);

  const handleStatusChange = async (prop, nextStatus) => {
    if (!prop?.id || prop._isDraftSubmission || prop.status === nextStatus) return;
    setStatusSaving((prev) => new Set(prev).add(prop.id));
    try {
      const patch =
        nextStatus === "active"
          ? { status: "active", archived_at: null, archived_by_user_id: null }
          : nextStatus === "inactive"
            ? {
                status: "inactive",
                archived_at: new Date().toISOString(),
                archived_by_user_id: user?.id || null,
              }
            : { status: nextStatus };

      // Partner list may only have _supabaseRowId from overlay — keep entity linked.
      const sbIdRaw = prop.supabase_property_id || prop._supabaseRowId;
      const sbId =
        sbIdRaw && sbIdRaw !== "null" && sbIdRaw !== "undefined" ? String(sbIdRaw) : null;
      if (sbId && !prop.supabase_property_id) {
        patch.supabase_property_id = sbId;
      }

      await base44.entities.Property.update(prop.id, patch);

      // Neon cms.properties is the source of truth for public destination pages.
      const cmsPayload = {
        status: nextStatus,
        active: nextStatus === "active",
        ...(nextStatus === "active" ? { portal_visible: true } : {}),
        ...(nextStatus === "active"
          ? { archived_at: null, archived_by_user_id: null }
          : {
              archived_at: patch.archived_at || new Date().toISOString(),
              archived_by_user_id: patch.archived_by_user_id || null,
            }),
      };
      try {
        const cmsId =
          prop.id?.startsWith?.("base44:") || prop.id?.startsWith?.("supabase:")
            ? prop.id
            : `base44:${prop.id}`;
        const cmsRes = await cms.update("properties", cmsId, cmsPayload);
        if (cmsRes?.error) {
          console.warn("[PartnerPropertiesTab] cms status update:", cmsRes.error);
        }
      } catch (e) {
        console.warn("[PartnerPropertiesTab] cms status update failed", e?.message || e);
      }

      // Keep propertiesbase44 mirror in sync (admin Properties table + legacy paths).
      const lookupUrl = prop.listing_url || prop.vrm_url || "";
      const sbPayload = {
        status: nextStatus,
        active: nextStatus === "active",
        ...(nextStatus === "active" ? { portal_visible: true } : {}),
      };
      let sbUpdated = false;
      if (sbId || lookupUrl) {
        const sbRes = await base44.functions.invoke("supabaseProperties", {
          action: "update",
          id: sbId || undefined,
          url: lookupUrl || undefined,
          data: {
            ...sbPayload,
            property_name: prop.property_name || prop.name,
            name: prop.property_name || prop.name,
            base44_property_id: prop.b44_id || prop.base44_property_id || prop.id,
          },
        });
        const sbBody = sbRes?.data || sbRes;
        if (sbBody?.error) throw new Error(sbBody.error);
        if (sbBody?.property) sbUpdated = true;
      }
      if (!sbUpdated) {
        // Fallback full sync (may no-op if photos are missing).
        await base44.functions
          .invoke("syncPropertyToSupabase", { action: "sync_property", id: prop.id })
          .catch(() => {});
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["partner-properties"] }),
        queryClient.invalidateQueries({ queryKey: ["properties"] }),
        queryClient.invalidateQueries({ queryKey: ["propertiesbase44"] }),
        queryClient.invalidateQueries({ queryKey: ["properties-b44"] }),
        queryClient.invalidateQueries({ queryKey: ["property"] }),
        queryClient.invalidateQueries({ queryKey: ["cms-properties"] }),
      ]);
      toast({
        title: "Status updated",
        description: `${prop.property_name || "Property"} → ${nextStatus}`,
      });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Could not update status",
        description: err?.message || "Try again",
      });
    } finally {
      setStatusSaving((prev) => {
        const next = new Set(prev);
        next.delete(prop.id);
        return next;
      });
    }
  };

  const handleAiCreated = () => {
    queryClient.invalidateQueries({ queryKey: ["partner-properties", partnerId, partner?.partner_name] });
    queryClient.invalidateQueries({ queryKey: ["properties"] });
    queryClient.invalidateQueries({ queryKey: ["propertiesbase44"] });
    queryClient.invalidateQueries({ queryKey: ["properties-b44"] });
  };

  const handleAddProperty = async (formData) => {
    const payload = {
      ...formData,
      partner_id: base44PartnerId || formData.partner_id || null,
      partner_name: partner?.partner_name || formData.partner_name || null,
    };
    const newProp = await base44.entities.Property.create(payload);
    // Push to Supabase so it also appears on the admin Properties page (non-fatal).
    base44.functions.invoke("syncPropertyToSupabase", { action: "sync_property", id: newProp.id }).catch(() => {});
    queryClient.invalidateQueries({ queryKey: ["partner-properties", partnerId, partner?.partner_name] });
    queryClient.invalidateQueries({ queryKey: ["properties"] });
    queryClient.invalidateQueries({ queryKey: ["propertiesbase44"] });
    queryClient.invalidateQueries({ queryKey: ["properties-b44"] });
    toast({ title: "Property added", description: payload.property_name });
  };

  const removeLicense = async (prop, lic) => {
    if (!lic?.id) return;
    setRemoving(prev => new Set(prev).add(prop.id));
    try {
      await base44.entities.LicenseRecord.update(lic.id, {
        property_id: "",
        property_name: "",
        license_status: "pending",
      });
      await queryClient.invalidateQueries({ queryKey: ["partner-licenses", partnerId] });
    } finally {
      setRemoving(prev => { const n = new Set(prev); n.delete(prop.id); return n; });
    }
  };

  const { data: licenses = [] } = useQuery({
    queryKey: ["partner-licenses", partnerId],
    queryFn: () => base44.entities.LicenseRecord.filter({ partner_id: partnerId }),
    enabled: !!partnerId,
  });

  // Fetch draft PropertySubmissions so in-progress portal drafts show in the table
  // even though no Property entity exists yet (Property is only created on approval).
  const partnerName = partner?.partner_name;
  const { data: draftSubmissions = [] } = useQuery({
    queryKey: ["partner-draft-submissions", partnerName],
    queryFn: async () => {
      if (!partnerName) return [];
      const subs = await base44.entities.PropertySubmission.filter({ partner_name: partnerName });
      return subs.filter(s => s.status === "draft");
    },
    enabled: !!partnerName,
  });

  // Normalise draft submissions into the same row shape as Property entities
  const draftRows = draftSubmissions.map(s => ({
    id: s.id,
    property_name: s.property_name,
    market: s.market,
    property_type: s.property_type,
    bedrooms: s.bedrooms,
    bathrooms: s.bathrooms,
    status: s.status,
    _isDraftSubmission: true,
  }));
  // Drafts stay pinned above; only real properties are reorderable.
  const allRows = [...draftRows, ...orderedProperties];

  const persistPropertyOrder = async (nextList, previousList) => {
    setReordering(true);
    try {
      // Compare against the pre-drag order. nextList already has partner_sort_order
      // rewritten to the new indices, so filtering against nextList would save nothing.
      const prevById = new Map(
        (previousList || []).map((p, index) => [
          String(p.id),
          Number.isFinite(Number(p.partner_sort_order)) ? Number(p.partner_sort_order) : index,
        ])
      );
      const updates = nextList
        .map((prop, index) => ({ prop, index }))
        .filter(({ prop, index }) => prevById.get(String(prop.id)) !== index);

      await Promise.all(
        updates.map(async ({ prop, index }) => {
          await base44.entities.Property.update(prop.id, { partner_sort_order: index });
          const cmsId =
            prop.id?.startsWith?.("base44:") || prop.id?.startsWith?.("supabase:")
              ? prop.id
              : `base44:${prop.id}`;
          const cmsRes = await cms.update("properties", cmsId, { partner_sort_order: index });
          if (cmsRes?.error) {
            console.warn("[PartnerPropertiesTab] cms sort update:", cmsRes.error);
          }
        })
      );
      toast({ title: "Property order saved" });
      queryClient.invalidateQueries({ queryKey: ["partner-properties"] });
    } catch (err) {
      setOrderedProperties(sortPartnerProperties(properties || []));
      toast({
        variant: "destructive",
        title: "Could not save order",
        description: err?.message || "Try again",
      });
    } finally {
      setReordering(false);
    }
  };

  const clearDragState = () => {
    dragSourceIdRef.current = null;
    setDragSourceId(null);
    setDragOverId(null);
  };

  const handlePropertyDrop = (dropPropId) => {
    const sourceId = dragSourceIdRef.current;
    clearDragState();
    if (!sourceId || sourceId === dropPropId) return;
    const from = orderedProperties.findIndex((p) => String(p.id) === String(sourceId));
    const to = orderedProperties.findIndex((p) => String(p.id) === String(dropPropId));
    if (from < 0 || to < 0 || from === to) return;
    const previousList = orderedProperties;
    const next = Array.from(orderedProperties);
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    const withOrder = next.map((p, index) => ({ ...p, partner_sort_order: index }));
    setOrderedProperties(withOrder);
    persistPropertyOrder(withOrder, previousList);
  };

  // All stripe-backed licences (assigned or not)
  const stripeLicenses = licenses.filter(l => l.stripe_invoice_id);
  // Unused = stripe-backed but no property linked
  const unusedLicenseRecords = stripeLicenses.filter(l => !l.property_id && !l.property_name?.trim());

  // Total paid licences from Stripe (the authoritative count)
  const stripeCredits = stripeData?.property_credits ?? 0;
  const creditSlots = stripeData?.credit_slots || [];
  // Already attributed licence records
  const attributedCount = licenses.filter(l => l.license_status === "active" && l.payment_status === "paid").length;
  // How many more can be applied directly from Stripe credits (no record yet)
  const availableStripeSlots = Math.max(0, stripeCredits - attributedCount);
  // Next unattributed slot (for __new__ creation)
  const nextSlot = creditSlots[attributedCount] || null;

  // A property can have a licence applied if there are unused records OR remaining Stripe slots
  const canApplyNew = unusedLicenseRecords.length > 0 || availableStripeSlots > 0;

  // For a given property, find its linked license (if any)
  const licenseForProperty = (prop) =>
    licenses.find(l =>
      (l.property_id && l.property_id.trim() && String(l.property_id) === String(prop.id)) ||
      (l.property_name && l.property_name.trim() && l.property_name === prop.property_name)
    );

  const applyLicense = async (prop, licenseId) => {
    setSaving(prev => new Set(prev).add(prop.id));
    const today = new Date().toISOString().split("T")[0];

    // If the property already has a licence record, unlink it first
    const existing = licenseForProperty(prop);
    if (existing && existing.id !== licenseId) {
      await base44.entities.LicenseRecord.update(existing.id, {
        property_name: null,
      });
    }

    if (licenseId === "__new__") {
      // Create a brand new LicenseRecord from a Stripe credit slot
      const propId = String(prop.id || "");
      const submissionId = propId || `prop-${prop.property_name}-${Date.now()}`;
      // Use the next available slot for invoice number and fee
      const slot = nextSlot;
      let licenseNumber;
      if (slot?.invoice_number) {
        const sameInvoiceSlots = creditSlots.filter(s => s.invoice_id === slot.invoice_id);
        const slotIdx = sameInvoiceSlots.indexOf(slot);
        licenseNumber = `${slot.invoice_number}-${slotIdx + 1}`;
      }
      await base44.entities.LicenseRecord.create({
        partner_id: partnerId,
        partner_name: partner?.partner_name,
        ...(propId ? { property_id: propId } : {}),
        property_name: prop.property_name,
        submission_id: submissionId,
        license_status: "active",
        payment_status: "paid",
        paid_date: slot?.paid_date || today,
        invoice_date: slot?.invoice_date || undefined,
        stripe_invoice_id: slot?.invoice_id || undefined,
        ...(licenseNumber ? { license_number: licenseNumber } : {}),
        ...(slot?.unit_price != null ? { annual_fee: slot.unit_price } : {}),
      });
    } else {
      const lic = licenses.find(l => l.id === licenseId);
      if (!lic) { setSaving(prev => { const n = new Set(prev); n.delete(prop.id); return n; }); return; }
      const propId = String(prop.id || "");
      await base44.entities.LicenseRecord.update(licenseId, {
        ...(propId ? { property_id: propId } : {}),
        property_name: prop.property_name,
        license_status: "active",
        payment_status: "paid",
        paid_date: lic.paid_date || today,
      });
    }

    queryClient.invalidateQueries({ queryKey: ["partner-licenses", partnerId] });
    setSaving(prev => { const n = new Set(prev); n.delete(prop.id); return n; });
    setChanging(prev => { const n = { ...prev }; delete n[prop.id]; return n; });
  };

  if (allRows.length === 0) {
    return (
      <div className="space-y-3">
        <EmptyState
          icon={Building2}
          title="No properties yet"
          description="Add a property for this partner directly, or it will appear here once linked."
          actionLabel="Add Property"
          onAction={() => setAddModalOpen(true)}
        />
        <PropertyFormModal
          open={addModalOpen}
          onOpenChange={setAddModalOpen}
          property={null}
          presetPartnerId={base44PartnerId}
          partners={base44PartnerId && partner?.partner_name ? [{ id: base44PartnerId, partner_name: partner.partner_name }] : []}
          onSave={handleAddProperty}
        />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex justify-end gap-2">
        <Button onClick={() => setAiModalOpen(true)} variant="outline" className="border-[#C9A96E] text-[#A68B4B] hover:bg-[#FAF6EE]">
          <Sparkles className="w-4 h-4 mr-1.5" /> Add with AI
        </Button>
        <Button onClick={() => setAddModalOpen(true)} className="bg-[#0F172A] hover:bg-[#1E293B] text-white">
          <Plus className="w-4 h-4 mr-1.5" /> Add Property
        </Button>
      </div>
      {(unusedLicenseRecords.length > 0 || availableStripeSlots > 0) && (
        <div className="flex items-center gap-2 bg-blue-50 border border-blue-200 rounded-lg px-4 py-2.5 text-sm text-blue-700">
          <Gift className="w-4 h-4 shrink-0" />
          <span>
            <strong>{unusedLicenseRecords.length + availableStripeSlots}</strong> licence{(unusedLicenseRecords.length + availableStripeSlots) !== 1 ? "s" : ""} available — apply them to properties below.
          </span>
        </div>
      )}

      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        {reordering && (
          <div className="px-5 py-2 text-xs text-slate-500 bg-slate-50 border-b border-gray-100">
            Saving property order…
          </div>
        )}
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-100 bg-gray-50">
              <th className="w-10 px-2 py-3" aria-label="Reorder" />
              <th className="text-left px-5 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Property</th>
              <th className="text-left px-5 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Market</th>
              <th className="text-left px-5 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Type</th>
              <th className="text-left px-5 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Beds / Baths</th>
              <th className="text-left px-5 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Status</th>
              <th className="text-left px-5 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Property Licence</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {allRows.map(prop => {
              const isDraft = prop._isDraftSubmission;
              const lic = isDraft ? null : licenseForProperty(prop);
              const hasLicence = !!lic;
              const isSaving = saving.has(prop.id);
              const isRemoving = removing.has(prop.id);
              const isChanging = changing[prop.id];
              const isDragging = !isDraft && String(dragSourceId) === String(prop.id);
              const isDragOver = !isDraft && String(dragOverId) === String(prop.id);

              return (
                <tr
                  key={prop.id}
                  draggable={!isDraft && !reordering}
                  onDragStart={(e) => {
                    if (isDraft) return;
                    // Don't start a reorder drag from interactive controls.
                    const tag = e.target?.closest?.("a,button,select,input,textarea,label");
                    if (tag && !tag.dataset?.reorderHandle) {
                      e.preventDefault();
                      return;
                    }
                    dragSourceIdRef.current = prop.id;
                    setDragSourceId(prop.id);
                    e.dataTransfer.effectAllowed = "move";
                    try {
                      e.dataTransfer.setData("text/plain", String(prop.id));
                    } catch {
                      /* some browsers require setData for drag to work */
                    }
                  }}
                  onDragEnd={clearDragState}
                  className={`hover:bg-gray-50 transition-colors ${
                    isDraft || prop.status === "draft" ? "bg-amber-50/40" : ""
                  } ${!isDraft ? "cursor-grab active:cursor-grabbing" : ""} ${
                    isDragging ? "opacity-40" : ""
                  } ${isDragOver ? "ring-2 ring-inset ring-[#C9A96E]/60 bg-[#FAF6EE]" : ""}`}
                  onDragOver={(e) => {
                    if (isDraft) return;
                    e.preventDefault();
                    setDragOverId(prop.id);
                  }}
                  onDragLeave={() => {
                    if (String(dragOverId) === String(prop.id)) setDragOverId(null);
                  }}
                  onDrop={(e) => {
                    if (isDraft) return;
                    e.preventDefault();
                    handlePropertyDrop(prop.id);
                  }}
                >
                  <td className="px-2 py-3 text-gray-300">
                    {isDraft ? (
                      <span className="inline-block w-4" />
                    ) : (
                      <span
                        data-reorder-handle="true"
                        className="inline-flex p-1 rounded text-gray-400"
                        title="Drag to reorder"
                        aria-label={`Reorder ${prop.property_name || "property"}`}
                      >
                        <GripVertical className="w-4 h-4" />
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3 font-medium text-gray-900">
                    {isDraft ? (
                      <Link
                        to={`/admin/hub?tab=submissions&submissionId=${prop.id}`}
                        className="hover:text-blue-600 hover:underline"
                      >
                        {prop.property_name}
                      </Link>
                    ) : (
                      <Link
                        to={createPageUrl("PropertyDetail") + `?id=${prop.id}`}
                        className="hover:text-blue-600 hover:underline"
                      >
                        {prop.property_name}
                      </Link>
                    )}
                  </td>
                  <td className="px-5 py-3 text-gray-500">{prop.market || "—"}</td>
                  <td className="px-5 py-3 text-gray-500 capitalize">{prop.property_type?.replace(/_/g, " ") || "—"}</td>
                  <td className="px-5 py-3 text-gray-500">
                    {prop.bedrooms || prop.bathrooms || prop.half_bathrooms
                      ? `${prop.bedrooms ?? "—"} BD / ${prop.bathrooms ?? "—"} BA${
                          prop.half_bathrooms ? ` / ${prop.half_bathrooms} ½` : ""
                        }`
                      : "—"}
                  </td>
                  <td className="px-5 py-3">
                    {isDraft ? (
                      <StatusBadge status={prop.status} />
                    ) : (
                      <select
                        value={PROPERTY_STATUSES.some((s) => s.value === prop.status) ? prop.status : "draft"}
                        disabled={statusSaving.has(prop.id)}
                        onChange={(e) => handleStatusChange(prop, e.target.value)}
                        className={`text-xs font-medium rounded-full border px-2.5 py-1 focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/40 disabled:opacity-60 ${
                          STATUS_SELECT_CLASS[prop.status] || STATUS_SELECT_CLASS.draft
                        }`}
                        title="Change property status"
                      >
                        {!PROPERTY_STATUSES.some((s) => s.value === prop.status) && prop.status && (
                          <option value={prop.status}>{prop.status}</option>
                        )}
                        {PROPERTY_STATUSES.map((s) => (
                          <option key={s.value} value={s.value}>
                            {s.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td className="px-5 py-3">
                    {hasLicence && !isChanging ? (
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs text-green-700 bg-green-50 border border-green-200 px-2.5 py-1 rounded-full font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Licence Applied
                          {lic.license_number ? ` #${lic.license_number}` : ""}
                        </span>
                        {canApplyNew && (
                          <button
                            onClick={() => setChanging(prev => ({ ...prev, [prop.id]: true }))}
                            className="text-gray-400 hover:text-blue-500 transition-colors"
                            title="Change licence"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          onClick={() => removeLicense(prop, lic)}
                          disabled={isRemoving}
                          className="text-gray-300 hover:text-red-500 transition-colors"
                          title="Remove licence from property"
                        >
                          {isRemoving ? <span className="text-xs text-gray-400">…</span> : <Trash2 className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    ) : isChanging || (!hasLicence && canApplyNew) ? (
                      <LicenceSelector
                        prop={prop}
                        lic={lic}
                        isChanging={isChanging}
                        isSaving={isSaving}
                        unusedLicenseRecords={unusedLicenseRecords}
                        stripeLicenses={stripeLicenses}
                        availableStripeSlots={availableStripeSlots}
                        onApply={(licenseId) => applyLicense(prop, licenseId)}
                        onCancel={() => setChanging(prev => { const n = { ...prev }; delete n[prop.id]; return n; })}
                      />
                    ) : isDraft ? (
                      <span className="text-xs text-amber-600 italic">Draft submission</span>
                    ) : (
                      <span className="text-xs text-gray-400 italic">No licences available</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <PropertyFormModal
        open={addModalOpen}
        onOpenChange={setAddModalOpen}
        property={null}
        presetPartnerId={base44PartnerId}
        partners={base44PartnerId && partner?.partner_name ? [{ id: base44PartnerId, partner_name: partner.partner_name }] : []}
        onSave={handleAddProperty}
      />
      <AddPropertyWithAiModal
        open={aiModalOpen}
        onOpenChange={setAiModalOpen}
        partners={base44PartnerId && partner?.partner_name ? [{ id: base44PartnerId, partner_name: partner.partner_name, market: partner.market }] : []}
        presetPartnerId={base44PartnerId}
        onCreated={handleAiCreated}
        />
        </div>
        );
        }