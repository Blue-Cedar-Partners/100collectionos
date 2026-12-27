import assert from "node:assert/strict";
import test from "node:test";
import { normalizeCmsProperty } from "./cmsProperty.js";

test("normalizeCmsProperty falls back to alias copy when the canonical field was never set", () => {
  const row = normalizeCmsProperty({
    id: "base44:abc",
    why_onehundred: null,
    why_100_collection: "Cause it is badass",
    excerpt: null,
    short_summary: "Short",
    text: null,
    description: "Long description",
  });
  assert.equal(row.why_onehundred, "Cause it is badass");
  assert.equal(row.excerpt, "Short");
  assert.equal(row.text, "Long description");
});

test("normalizeCmsProperty does not revive an explicitly cleared canonical field", () => {
  const row = normalizeCmsProperty({
    id: "base44:abc",
    why_onehundred: "",
    why_100_collection: "Cause it is badass",
    excerpt: "",
    short_summary: "Short",
    text: "",
    description: "Long description",
    unique_feature: "",
    unique_features: "Dock",
  });
  assert.equal(row.why_onehundred, "");
  assert.equal(row.excerpt, "");
  assert.equal(row.text, "");
  assert.equal(row.unique_feature, "");
});
