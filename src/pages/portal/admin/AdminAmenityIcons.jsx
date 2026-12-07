import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as LucideIcons from "lucide-react";
import { Plus, Pencil, Trash2, RefreshCw, Check, X } from "lucide-react";
import { AMENITY_ICON_OPTIONS, manageAmenityIcons } from "@/lib/amenityIcons";
import { useToast } from "@/components/ui/use-toast";

function IconPreview({ name, className = "w-4 h-4" }) {
  const Comp = LucideIcons[name] || LucideIcons.Check;
  return <Comp className={className} />;
}

const emptyForm = {
  id: "",
  match_text: "",
  icon_key: "Check",
  label: "",
  sort_order: 0,
  enabled: true,
};

export default function AdminAmenityIcons() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ["amenity-icons-admin"],
    queryFn: async () => {
      const res = await manageAmenityIcons({ action: "list" });
      if (res?.error) throw new Error(res.error);
      return res;
    },
  });

  const items = data?.items || [];
  const allowed = data?.allowed_icons?.length ? data.allowed_icons : AMENITY_ICON_OPTIONS;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((row) =>
      [row.match_text, row.label, row.icon_key].some((v) => String(v || "").toLowerCase().includes(q))
    );
  }, [items, search]);

  const openCreate = () => {
    setEditing("new");
    setForm(emptyForm);
  };

  const openEdit = (row) => {
    setEditing(row.id);
    setForm({
      id: row.id,
      match_text: row.match_text || "",
      icon_key: row.icon_key || "Check",
      label: row.label || row.match_text || "",
      sort_order: row.sort_order ?? 0,
      enabled: row.enabled !== false,
    });
  };

  const closeForm = () => {
    setEditing(null);
    setForm(emptyForm);
  };

  const save = async () => {
    const match = String(form.match_text || "").trim();
    if (!match) {
      toast({ title: "Match text is required", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const res = await manageAmenityIcons({
        action: "upsert",
        id: form.id || undefined,
        match_text: match,
        icon_key: form.icon_key,
        label: form.label || match,
        sort_order: Number(form.sort_order) || 0,
        enabled: form.enabled !== false,
      });
      if (res?.error) throw new Error(res.error);
      toast({ title: editing === "new" ? "Amenity icon added" : "Amenity icon updated" });
      closeForm();
      qc.invalidateQueries({ queryKey: ["amenity-icons-admin"] });
    } catch (e) {
      toast({ title: "Save failed", description: e.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (row) => {
    if (!confirm(`Delete icon mapping for “${row.match_text}”?`)) return;
    try {
      const res = await manageAmenityIcons({ action: "delete", id: row.id });
      if (res?.error) throw new Error(res.error);
      toast({ title: "Deleted" });
      qc.invalidateQueries({ queryKey: ["amenity-icons-admin"] });
    } catch (e) {
      toast({ title: "Delete failed", description: e.message, variant: "destructive" });
    }
  };

  const seedDefaults = async () => {
    setSaving(true);
    try {
      const res = await manageAmenityIcons({ action: "seed" });
      if (res?.error) throw new Error(res.error);
      toast({
        title: res.seeded ? `Seeded ${res.seeded} defaults` : "Defaults already present",
      });
      qc.invalidateQueries({ queryKey: ["amenity-icons-admin"] });
    } catch (e) {
      toast({ title: "Seed failed", description: e.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 mb-6">
        <div>
          <div className="text-xs font-semibold text-[#C9A96E] uppercase tracking-widest mb-1">Content</div>
          <h1 className="text-2xl font-light text-[#0D1B2A]">Amenity Icons</h1>
          <p className="text-slate-400 text-sm mt-1 max-w-xl">
            Control which Lucide icons appear next to amenity items on public property pages.
            Match text is matched as a case-insensitive substring (longer matches win).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={seedDefaults}
            disabled={saving}
            className="inline-flex items-center gap-1.5 text-sm border border-slate-200 px-3 py-2 rounded-lg hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? "animate-spin" : ""}`} />
            Seed defaults
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 text-sm bg-[#0D1B2A] text-white px-4 py-2 rounded-lg hover:bg-[#1a2e45]"
          >
            <Plus className="w-4 h-4" /> Add mapping
          </button>
        </div>
      </div>

      <div className="mb-4">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search match text or icon…"
          className="w-full max-w-md border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30"
        />
      </div>

      {editing && (
        <div className="mb-6 bg-white rounded-2xl border border-slate-100 shadow-sm p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-[#0D1B2A]">
              {editing === "new" ? "New amenity icon" : "Edit amenity icon"}
            </h2>
            <button type="button" onClick={closeForm} className="text-slate-400 hover:text-slate-600">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <label className="text-xs text-slate-500 space-y-1.5">
              <span>Match text</span>
              <input
                value={form.match_text}
                onChange={(e) => setForm((f) => ({ ...f, match_text: e.target.value }))}
                placeholder="e.g. hot tub"
                className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"
              />
            </label>
            <label className="text-xs text-slate-500 space-y-1.5">
              <span>Label (optional)</span>
              <input
                value={form.label}
                onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
                placeholder="Display label"
                className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"
              />
            </label>
            <label className="text-xs text-slate-500 space-y-1.5">
              <span>Icon</span>
              <div className="flex items-center gap-2">
                <select
                  value={form.icon_key}
                  onChange={(e) => setForm((f) => ({ ...f, icon_key: e.target.value }))}
                  className="flex-1 border border-slate-200 rounded-lg px-3 py-2 text-sm"
                >
                  {allowed.map((key) => (
                    <option key={key} value={key}>{key}</option>
                  ))}
                </select>
                <span className="w-9 h-9 rounded-lg border border-slate-200 flex items-center justify-center text-[#C8A62C]">
                  <IconPreview name={form.icon_key} className="w-4 h-4" />
                </span>
              </div>
            </label>
            <label className="text-xs text-slate-500 space-y-1.5">
              <span>Sort order</span>
              <input
                type="number"
                value={form.sort_order}
                onChange={(e) => setForm((f) => ({ ...f, sort_order: e.target.value }))}
                className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"
              />
            </label>
          </div>
          <div className="mt-4 flex items-center justify-between">
            <label className="inline-flex items-center gap-2 text-sm text-slate-600">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
              />
              Enabled on property pages
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={closeForm}
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={save}
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm bg-[#0D1B2A] text-white rounded-lg hover:bg-[#1a2e45] disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
        {isLoading ? (
          <div className="p-6 space-y-3">
            {[...Array(5)].map((_, i) => (
              <div key={i} className="h-12 bg-slate-50 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-14 text-center text-slate-400 text-sm">
            No amenity icon mappings yet. Seed defaults or add one.
          </div>
        ) : (
          <div className="divide-y divide-slate-50">
            <div className="hidden sm:grid grid-cols-[56px_1.4fr_1fr_1fr_0.7fr_auto] gap-4 px-6 py-3 bg-slate-50/70 text-[10px] font-semibold text-slate-400 uppercase tracking-wide">
              <span>Icon</span>
              <span>Match text</span>
              <span>Label</span>
              <span>Icon key</span>
              <span>Status</span>
              <span />
            </div>
            {filtered.map((row) => (
              <div
                key={row.id}
                className="grid grid-cols-1 sm:grid-cols-[56px_1.4fr_1fr_1fr_0.7fr_auto] gap-2 sm:gap-4 px-6 py-3 items-center"
              >
                <div className="w-10 h-10 rounded-xl border border-slate-100 bg-slate-50 flex items-center justify-center text-[#C8A62C]">
                  <IconPreview name={row.icon_key} />
                </div>
                <div>
                  <div className="text-sm font-medium text-[#0D1B2A]">{row.match_text}</div>
                  <div className="sm:hidden text-xs text-slate-400 mt-0.5">{row.icon_key}</div>
                </div>
                <div className="text-sm text-slate-600 hidden sm:block">{row.label || "—"}</div>
                <div className="text-sm text-slate-500 hidden sm:block">{row.icon_key}</div>
                <div>
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded-full ${
                      row.enabled !== false
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-slate-100 text-slate-500"
                    }`}
                  >
                    {row.enabled !== false ? "Enabled" : "Disabled"}
                  </span>
                </div>
                <div className="flex items-center gap-1 justify-end">
                  <button
                    type="button"
                    onClick={() => openEdit(row)}
                    className="p-2 text-slate-400 hover:text-[#0D1B2A] rounded-lg hover:bg-slate-50"
                    title="Edit"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => remove(row)}
                    className="p-2 text-slate-400 hover:text-red-600 rounded-lg hover:bg-red-50"
                    title="Delete"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
