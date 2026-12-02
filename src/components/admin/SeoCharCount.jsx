/** Google-friendly SERP limits. Soft warnings only — never block save or truncate. */
export const SEO_TITLE_LIMIT = 60;
export const SEO_DESCRIPTION_LIMIT = 160;

/**
 * Live "x/limit" counter. Amber once past the limit, red once clearly past it,
 * with a short truncation hint. Stays visible in read-only and edit states.
 */
export default function SeoCharCount({ value, limit }) {
  const length = value == null ? 0 : String(value).length;
  const over = length > limit;
  const severe = length >= limit + 10;
  const tone = severe
    ? "text-red-600 font-medium"
    : over
      ? "text-amber-700 font-medium"
      : "text-gray-400";

  return (
    <span className={`text-[11px] tabular-nums shrink-0 whitespace-nowrap ${tone}`} aria-live="polite">
      {length}/{limit}
      {over ? <span className="ml-1.5 font-normal">Google may truncate</span> : null}
    </span>
  );
}
