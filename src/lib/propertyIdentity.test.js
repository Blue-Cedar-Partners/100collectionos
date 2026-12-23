import assert from "node:assert/strict";
import test from "node:test";
import {
  canUseUrlFallback,
  matchIndexedProperty,
  indexPropertiesForMatch,
  namesMatch,
  pickMatchingPropertyRow,
  rowMatchesIdentity,
} from "./propertyIdentity.js";

const SHARED_URL =
  "https://aaaredlodgerentals.guestybookings.com/en/properties/68d1c9dee364fa0013865212";

const orionsView = {
  id: "base44:69d3def6aae851e1ae00b491",
  base44_property_id: "69d3def6aae851e1ae00b491",
  property_name: "Orion's View",
  name: "Orion's View",
  listing_url: SHARED_URL,
  vrm_url: SHARED_URL,
  bedrooms: "3",
  bathrooms: "1",
  sleeps: "5",
};

const westForkHaven = {
  id: "base44:69d3def6f5868341791507e4",
  base44_property_id: "69d3def6f5868341791507e4",
  property_name: "West Fork Haven",
  name: "West Fork Haven",
  listing_url: SHARED_URL,
  vrm_url: SHARED_URL,
  bedrooms: "4",
  bathrooms: "2",
  sleeps: "12",
};

test("shared booking URL does not match a different property", () => {
  const incoming = {
    base44Id: orionsView.base44_property_id,
    property_name: orionsView.property_name,
    listing_url: SHARED_URL,
    vrm_url: SHARED_URL,
  };
  assert.equal(pickMatchingPropertyRow([westForkHaven], incoming), null);
  assert.equal(canUseUrlFallback(incoming, westForkHaven, { urlMatchCount: 1 }), false);
});

test("two properties sharing a URL stay separate even when both rows exist", () => {
  const incomingOrion = {
    base44Id: orionsView.base44_property_id,
    property_name: "Orion's View",
    listing_url: SHARED_URL,
  };
  const incomingWest = {
    base44Id: westForkHaven.base44_property_id,
    property_name: "West Fork Haven",
    listing_url: SHARED_URL,
  };
  const rows = [westForkHaven, orionsView];
  assert.equal(pickMatchingPropertyRow(rows, incomingOrion)?.id, orionsView.id);
  assert.equal(pickMatchingPropertyRow(rows, incomingWest)?.id, westForkHaven.id);
});

test("publishing Orion's View does not select West Fork Haven by URL", () => {
  const cmsRows = [westForkHaven];
  const publishOrion = {
    id: orionsView.base44_property_id,
    base44_property_id: orionsView.base44_property_id,
    property_name: "Orion's View",
    name: "Orion's View",
    listing_url: SHARED_URL,
    vrm_url: SHARED_URL,
    url: "/destinations/red-lodge/orions-view",
  };
  assert.equal(pickMatchingPropertyRow(cmsRows, publishOrion), null);
});

test("identity match wins even when names were previously overwritten", () => {
  const corruptedWestFork = {
    ...westForkHaven,
    property_name: "Orion's View",
    name: "Orion's View",
    bedrooms: "3",
  };
  const incomingWest = {
    base44Id: westForkHaven.base44_property_id,
    property_name: "West Fork Haven",
    listing_url: SHARED_URL,
  };
  assert.equal(
    pickMatchingPropertyRow([corruptedWestFork], incomingWest)?.id,
    westForkHaven.id
  );
  assert.equal(rowMatchesIdentity(incomingWest, corruptedWestFork), true);
});

test("legacy URL fallback matches the same property by normalized name", () => {
  const legacyWestFork = {
    id: "legacy-west-fork",
    name: "West Fork Haven",
    listing_url: SHARED_URL,
    vrm_url: SHARED_URL,
  };
  const incoming = {
    property_name: "West Fork Haven",
    listing_url: SHARED_URL,
  };
  assert.equal(pickMatchingPropertyRow([legacyWestFork], incoming)?.id, "legacy-west-fork");
  assert.equal(namesMatch(incoming, legacyWestFork), true);
});

test("legacy URL fallback refuses a unique row with a different name", () => {
  const legacyWestFork = {
    id: "legacy-west-fork",
    name: "West Fork Haven",
    vrm_url: SHARED_URL,
  };
  const incoming = {
    base44Id: orionsView.base44_property_id,
    property_name: "Orion's View",
    listing_url: SHARED_URL,
  };
  assert.equal(pickMatchingPropertyRow([legacyWestFork], incoming), null);
});

test("same-property supabase and base44 twins still match by supabase id", () => {
  const supabaseTwin = {
    id: "supabase:521",
    supabase_property_id: "521",
    name: "West Fork Haven",
    listing_url: SHARED_URL,
    vrm_url: SHARED_URL,
  };
  const incoming = {
    base44Id: westForkHaven.base44_property_id,
    supabaseId: "521",
    property_name: "West Fork Haven",
    listing_url: SHARED_URL,
  };
  assert.equal(pickMatchingPropertyRow([supabaseTwin], incoming)?.id, "supabase:521");
});

test("same-property URL twin matches when the legacy row has no conflicting id", () => {
  const supabaseTwin = {
    id: "supabase:521",
    supabase_property_id: "521",
    name: "Orion's View",
    vrm_url: SHARED_URL,
  };
  const incoming = {
    base44Id: orionsView.base44_property_id,
    property_name: "Orion's View",
    listing_url: SHARED_URL,
  };
  assert.equal(pickMatchingPropertyRow([supabaseTwin], incoming)?.id, "supabase:521");
});

test("ambiguous shared URL without a matching name does not pick a row", () => {
  const incoming = { listing_url: SHARED_URL };
  assert.equal(pickMatchingPropertyRow([westForkHaven, orionsView], incoming), null);
});

test("indexed portal match prefers ids and ignores a colliding URL", () => {
  const index = indexPropertiesForMatch([
    {
      id: westForkHaven.base44_property_id,
      property_name: "West Fork Haven",
      listing_url: SHARED_URL,
    },
    {
      id: orionsView.base44_property_id,
      property_name: "Orion's View",
      listing_url: SHARED_URL,
    },
  ]);
  const cmsOrionMissingId = {
    property_name: "Orion's View",
    listing_url: SHARED_URL,
  };
  assert.equal(
    matchIndexedProperty(cmsOrionMissingId, index)?.id,
    orionsView.base44_property_id
  );
  const cmsUnknown = {
    property_name: "Some Other Cabin",
    listing_url: SHARED_URL,
  };
  assert.equal(matchIndexedProperty(cmsUnknown, index), null);
});
