import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { cms } from "@/lib/cms";
import { ExternalLink, MapPin } from "lucide-react";

const PUBLIC_SITE = "https://theonehundredcollection.com";

const slugify = (name) =>
  (name || "")
    .toLowerCase()
    .trim()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

function asSlugList(value) {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value
      .map((s) => (typeof s === "string" ? s : s?.slug || s?.name || ""))
      .map((s) => slugify(s))
      .filter(Boolean);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      if (trimmed.startsWith("[")) return asSlugList(JSON.parse(trimmed));
    } catch {
      /* plain CSV / single slug */
    }
    return trimmed
      .split(/[,|\n]+/)
      .map((s) => slugify(s))
      .filter(Boolean);
  }
  return [];
}

/**
 * Public destination page links for a partner — from VRM destination_slugs /
 * first_destination_slug, partner market, and property markets.
 */
export default function PartnerDestinationLinks({
  partnerName,
  market,
  properties = [],
  className = "",
  compact = false,
}) {
  const { data: vrm } = useQuery({
    queryKey: ["cms-vrm-destinations", partnerName],
    queryFn: async () => {
      const res = await cms.list("vrms", { partner_name: partnerName }, null, 5);
      if (res?.error) throw new Error(res.error);
      const items = res?.items || [];
      return items.find((v) => v.first_destination_slug || v.destination_slugs) || items[0] || null;
    },
    enabled: !!partnerName,
  });

  const { data: destinations = [] } = useQuery({
    queryKey: ["cms-destinations-for-partner-links"],
    queryFn: async () => {
      const res = await cms.list("destinations", {}, null, 500);
      if (res?.error) throw new Error(res.error);
      return res?.items || [];
    },
  });

  const links = useMemo(() => {
    const slugSet = new Set();
    for (const s of asSlugList(vrm?.destination_slugs)) slugSet.add(s);
    if (vrm?.first_destination_slug) slugSet.add(slugify(vrm.first_destination_slug));
    if (market) slugSet.add(slugify(market));
    for (const p of properties || []) {
      if (p?.destination) slugSet.add(slugify(p.destination));
      if (p?.market) slugSet.add(slugify(p.market));
    }

    const bySlug = new Map();
    for (const d of destinations) {
      const slug = slugify(d.slug || d.name);
      if (slug) bySlug.set(slug, d);
    }

    return [...slugSet]
      .filter(Boolean)
      .map((slug) => {
        const dest = bySlug.get(slug);
        const label = dest?.name || dest?.title || slug.replace(/-/g, " ");
        const partnerPage =
          vrm?.slug && (dest || slug)
            ? `${PUBLIC_SITE}/destinations/${slug}/${vrm.slug}`
            : null;
        return {
          slug,
          label,
          destinationUrl: `${PUBLIC_SITE}/destinations/${slug}`,
          partnerPageUrl: partnerPage,
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [vrm, market, properties, destinations]);

  if (!links.length) return null;

  if (compact) {
    return (
      <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 ${className}`}>
        <span className="text-xs text-gray-400 inline-flex items-center gap-1">
          <MapPin className="w-3 h-3" /> Destinations:
        </span>
        {links.map((link) => (
          <a
            key={link.slug}
            href={link.destinationUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-[#A68B4B] hover:text-[#0D1B2A] hover:underline"
          >
            {link.label}
            <ExternalLink className="w-3 h-3" />
          </a>
        ))}
      </div>
    );
  }

  return (
    <div className={`bg-white rounded-xl border border-gray-100 p-5 ${className}`}>
      <h4 className="text-sm font-semibold text-gray-900 mb-3 flex items-center gap-2">
        <MapPin className="w-4 h-4 text-gray-400" /> Public destination pages
      </h4>
      <ul className="space-y-2">
        {links.map((link) => (
          <li key={link.slug} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <a
              href={link.destinationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-[#0D1B2A] hover:text-[#A68B4B] hover:underline inline-flex items-center gap-1.5"
            >
              {link.label}
              <ExternalLink className="w-3.5 h-3.5 text-[#C9A96E]" />
            </a>
            {link.partnerPageUrl && (
              <a
                href={link.partnerPageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-gray-500 hover:text-[#A68B4B] hover:underline inline-flex items-center gap-1"
              >
                Partner page on this destination
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
