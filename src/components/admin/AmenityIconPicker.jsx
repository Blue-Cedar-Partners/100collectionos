import React, { useEffect, useMemo, useRef, useState } from "react";
import * as LucideIcons from "lucide-react";
import { ChevronDown, Search } from "lucide-react";
import { AMENITY_ICON_OPTIONS } from "@/lib/amenityIcons";

function IconPreview({ name, className = "w-4 h-4" }) {
  const Comp = LucideIcons[name] || LucideIcons.Check;
  return <Comp className={className} />;
}

/**
 * Visual Lucide icon picker for amenity mappings.
 * Shows a searchable grid of icon previews while selecting.
 */
export default function AmenityIconPicker({
  value = "Check",
  options = AMENITY_ICON_OPTIONS,
  onChange,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef(null);
  const searchRef = useRef(null);

  const available = useMemo(() => {
    const list = Array.isArray(options) && options.length ? options : AMENITY_ICON_OPTIONS;
    // Only keep icons that exist in the installed lucide-react build.
    return list.filter((name) => LucideIcons[name] != null);
  }, [options]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return available;
    return available.filter((name) => name.toLowerCase().includes(q));
  }, [available, query]);

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    const t = setTimeout(() => searchRef.current?.focus(), 0);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
      clearTimeout(t);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30"
      >
        <span className="w-8 h-8 rounded-lg border border-slate-100 bg-slate-50 flex items-center justify-center text-[#C8A62C] shrink-0">
          <IconPreview name={value} className="w-4 h-4" />
        </span>
        <span className="flex-1 text-left text-[#0D1B2A] truncate">{value}</span>
        <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="absolute z-30 mt-2 w-[min(100vw-2rem,28rem)] sm:w-[28rem] rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden">
          <div className="p-3 border-b border-slate-100">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search icons…"
                className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#C9A96E]/30"
              />
            </div>
            <p className="mt-2 text-[11px] text-slate-400">
              {filtered.length} of {available.length} icons
            </p>
          </div>

          <div className="max-h-72 overflow-y-auto p-2">
            {filtered.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-400">No icons match “{query}”.</div>
            ) : (
              <div className="grid grid-cols-4 sm:grid-cols-5 gap-1.5">
                {filtered.map((name) => {
                  const selected = name === value;
                  return (
                    <button
                      key={name}
                      type="button"
                      title={name}
                      onClick={() => {
                        onChange?.(name);
                        setOpen(false);
                        setQuery("");
                      }}
                      className={`flex flex-col items-center gap-1.5 rounded-xl px-2 py-2.5 text-center transition-colors ${
                        selected
                          ? "bg-[#0D1B2A] text-white"
                          : "hover:bg-slate-50 text-slate-700"
                      }`}
                    >
                      <span
                        className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                          selected ? "bg-white/10 text-[#C9A96E]" : "bg-slate-50 text-[#C8A62C]"
                        }`}
                      >
                        <IconPreview name={name} className="w-4 h-4" />
                      </span>
                      <span className={`text-[10px] leading-tight truncate w-full ${selected ? "text-white/80" : "text-slate-500"}`}>
                        {name}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export { IconPreview };
