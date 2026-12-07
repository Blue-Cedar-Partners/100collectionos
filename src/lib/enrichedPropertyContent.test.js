import assert from "node:assert/strict";
import test from "node:test";
import {
  applySetIfMissing,
  buildEnrichedPatch,
  mergePropDescription,
  resolvePropDescriptionForCms,
  reviewsForSync,
  reviewsToSave,
} from "./enrichedPropertyContent.js";

const stored = {
  title: "Cottage at Deer Ridge",
  subtitle: "A quiet stay",
  overview: { style: "Cottage", bestFor: ["Families"] },
  generalAmenities: ["Wifi"],
  indoorLiving: ["Fireplace"],
  outdoorLiving: ["Deck"],
  kitchenDining: ["Dishwasher"],
  sleepingArrangements: [
    { name: "Primary", beds: ["King"], bath: "Ensuite", features: ["Blackout shades"] },
  ],
  sleepingSummary: "Sleeps 4",
  neighborhood: "Old paragraph",
  nearby: [{ name: "Downtown", walk_min: 12, note: "Saturday market" }],
  faq: [{ q: "Is there parking?", a: "Yes", category: "arrival" }],
  reviewSummary: { value: 5, count: 3, source: "Stay Charlottesville", source_url: "https://example.com", extra: "keep" },
  houseRules: "Do not drop this",
};

test("merge keeps unknown propdescription keys and room extras", () => {
  const patch = buildEnrichedPatch({
    generalAmenities: ["Wifi", "Parking"],
    indoorLiving: ["Fireplace"],
    outdoorLiving: ["Deck"],
    kitchenDining: ["Dishwasher"],
    sleepingRooms: [{ name: "Primary", beds: ["King"], bath: "Ensuite" }],
    sleepingSummary: "Sleeps 4",
    neighborhood: "Updated neighborhood\n\nSecond paragraph",
    nearby: [{ name: "Downtown", walk_min: 12 }],
    faq: [
      { q: "Is there parking?", a: "Yes, two spaces." },
      { q: "Are pets allowed?", a: "No" },
    ],
    reviewSummary: { value: 5, count: 4, source: "Stay Charlottesville", source_url: "https://example.com" },
  });

  const merged = mergePropDescription(stored, patch);

  assert.equal(merged.title, "Cottage at Deer Ridge");
  assert.equal(merged.subtitle, "A quiet stay");
  assert.deepEqual(merged.overview, stored.overview);
  assert.equal(merged.houseRules, "Do not drop this");
  assert.equal(merged.reviewSummary.extra, "keep");
  assert.equal(merged.reviewSummary.count, 4);
  assert.deepEqual(merged.generalAmenities, ["Wifi", "Parking"]);
  assert.equal(merged.sleepingArrangements[0].features[0], "Blackout shades");
  assert.equal(merged.nearby[0].note, "Saturday market");
  assert.equal(merged.faq[0].category, "arrival");
  assert.equal(merged.faq[0].a, "Yes, two spaces.");
  assert.equal(merged.faq.length, 2);
  assert.equal(merged.neighborhood, "Updated neighborhood\n\nSecond paragraph");
  assert.ok(!("subtitle" in patch));
  assert.ok(!("houseRules" in patch));
});

test("a stale full object is not required; omitted keys survive", () => {
  const merged = mergePropDescription(stored, {
    neighborhood: "Only this key was edited",
  });
  assert.equal(merged.neighborhood, "Only this key was edited");
  assert.equal(merged.houseRules, "Do not drop this");
  assert.deepEqual(merged.faq, stored.faq);
  assert.deepEqual(merged.sleepingArrangements, stored.sleepingArrangements);
});

test("string internal_notes cannot replace a propdescription object", () => {
  const cmsObject = { ...stored };
  const resolved = resolvePropDescriptionForCms(
    {
      internal_notes: "Call the owner before arrival.",
      propdescription: { neighborhood: "From the portal object", houseRules: "Still here" },
    },
    cmsObject
  );
  assert.equal(typeof resolved, "object");
  assert.equal(resolved.neighborhood, "From the portal object");
  assert.equal(resolved.title, "Cottage at Deer Ridge");
  assert.equal(resolved.houseRules, "Still here");
  assert.notEqual(resolved, "Call the owner before arrival.");

  const stringOnly = resolvePropDescriptionForCms(
    { internal_notes: "Call the owner before arrival." },
    cmsObject
  );
  assert.equal(stringOnly, undefined);

  const proseWhenEmpty = resolvePropDescriptionForCms(
    { internal_notes: "Legacy prose note" },
    null
  );
  assert.equal(proseWhenEmpty, "Legacy prose note");
});

test("legacy bedroom objects still merge into the contract room list", () => {
  const merged = mergePropDescription(
    {
      sleepingArrangements: {
        bedrooms: [{ name: "Loft", beds: ["Queen"], features: ["Skylight"] }],
        total: { bedrooms: 1 },
      },
      customFlag: true,
    },
    {
      sleepingArrangements: [{ name: "Loft", beds: ["Queen", "Twin"], bath: "Hall" }],
    }
  );
  assert.ok(Array.isArray(merged.sleepingArrangements));
  assert.equal(merged.sleepingArrangements[0].features[0], "Skylight");
  assert.equal(merged.sleepingArrangements[0].bath, "Hall");
  assert.deepEqual(merged.sleepingArrangements[0].beds, ["Queen", "Twin"]);
  assert.equal(merged.customFlag, true);
});

test("reviews sync skips a missing key, null, and an empty list", () => {
  assert.equal(reviewsForSync({ propdescription: stored }), undefined);
  assert.equal(reviewsForSync({ reviews: null }), undefined);
  assert.equal(reviewsForSync({ reviews: [] }), undefined);
  assert.equal(reviewsForSync({ reviews: "[]" }), undefined);
  const copied = reviewsForSync({
    reviews: [
      { rating: 5, date: "2026-01-02", text: "Wonderful.", source: "Stay Charlottesville" },
    ],
  });
  assert.equal(copied.length, 1);
  assert.equal(copied[0].text, "Wonderful.");
});

test("only 5-star reviews with text are saved", () => {
  const saved = reviewsToSave([
    { rating: 5, date: "2026-03-01", text: "Perfect.", source: "Stay Charlottesville" },
    { rating: 4, date: "2026-03-02", text: "Nice but not five stars.", source: "Stay Charlottesville" },
    { rating: 5, text: "   " },
  ]);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].text, "Perfect.");
  assert.equal(reviewsToSave([]), undefined);
});

test("setIfMissing does not overwrite non-empty content", () => {
  const existing = {
    amenities: ["Pool"],
    reviews: [{ rating: 5, text: "Loved it.", date: "2026-02-01", source: "Stay Charlottesville" }],
    text: "Hand-edited description",
    description: "Hand-edited description",
    propdescription: stored,
    internal_notes: "Staff note",
  };
  const incoming = {
    amenities: ["Wifi"],
    reviews: [],
    text: "Scraped blurb",
    description: "Scraped blurb",
    propdescription: {
      neighborhood: "Scraped neighborhood",
      generalAmenities: ["Hot tub"],
      faq: [{ q: "New?", a: "No" }],
    },
    internal_notes: "Imported note that must not become the object",
  };
  const merged = applySetIfMissing(existing, incoming);
  assert.deepEqual(merged.amenities, ["Pool"]);
  assert.equal(merged.reviews[0].text, "Loved it.");
  assert.equal(merged.text, "Hand-edited description");
  assert.equal(merged.description, "Hand-edited description");
  assert.equal(merged.propdescription.neighborhood, "Old paragraph");
  assert.equal(merged.propdescription.houseRules, "Do not drop this");
  assert.equal(merged.propdescription.title, "Cottage at Deer Ridge");
  assert.deepEqual(merged.propdescription.generalAmenities, ["Wifi"]);
  assert.equal(merged.internal_notes, "Imported note that must not become the object");
});

test("setIfMissing fills empty propdescription keys only", () => {
  const merged = applySetIfMissing(
    { propdescription: { neighborhood: "", faq: [] }, text: "", amenities: [] },
    {
      text: "Generated copy",
      amenities: ["Sauna"],
      propdescription: { neighborhood: "Filled in", faq: [{ q: "Q", a: "A" }], title: "Keep if new" },
    }
  );
  assert.equal(merged.text, "Generated copy");
  assert.deepEqual(merged.amenities, ["Sauna"]);
  assert.equal(merged.propdescription.neighborhood, "Filled in");
  assert.equal(merged.propdescription.faq[0].q, "Q");
  assert.equal(merged.propdescription.title, "Keep if new");
});
