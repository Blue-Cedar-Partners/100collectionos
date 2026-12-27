import assert from "node:assert/strict";
import test from "node:test";
import {
  expandCmsPropertyTextAliases,
  pickSyncedAliasedText,
  readAliasedCmsText,
} from "./cmsPropertyText.js";

test("expandCmsPropertyTextAliases copies a cleared canonical field onto its alias", () => {
  assert.deepEqual(expandCmsPropertyTextAliases({ why_onehundred: null }), {
    why_onehundred: null,
    why_100_collection: null,
  });
  assert.deepEqual(expandCmsPropertyTextAliases({ why_100_collection: "" }), {
    why_100_collection: "",
    why_onehundred: "",
  });
  assert.deepEqual(expandCmsPropertyTextAliases({ unique_feature: null, excerpt: "Hi" }), {
    unique_feature: null,
    unique_features: null,
    excerpt: "Hi",
    short_summary: "Hi",
  });
});

test("expandCmsPropertyTextAliases leaves unrelated fields and already-paired writes alone", () => {
  assert.deepEqual(
    expandCmsPropertyTextAliases({
      why_onehundred: "New",
      why_100_collection: "New",
      market: "North Myrtle Beach",
    }),
    {
      why_onehundred: "New",
      why_100_collection: "New",
      market: "North Myrtle Beach",
    }
  );
  assert.deepEqual(expandCmsPropertyTextAliases({ status: "active" }), { status: "active" });
});

test("readAliasedCmsText keeps an explicit empty canonical value", () => {
  assert.equal(readAliasedCmsText("", "Cause it is badass"), "");
  assert.equal(readAliasedCmsText("Kept", "Old"), "Kept");
  assert.equal(readAliasedCmsText(null, "Cause it is badass"), "Cause it is badass");
  assert.equal(readAliasedCmsText(null, null), null);
});

test("pickSyncedAliasedText clears only when every provided alias is empty", () => {
  assert.equal(pickSyncedAliasedText(null, null), null);
  assert.equal(pickSyncedAliasedText("", ""), null);
  assert.equal(pickSyncedAliasedText(null, "Cause it is badass"), "Cause it is badass");
  assert.equal(pickSyncedAliasedText("Cause it is badass", null), "Cause it is badass");
  assert.equal(pickSyncedAliasedText(undefined, "From submission"), "From submission");
  assert.equal(pickSyncedAliasedText(null, undefined), null);
  assert.equal(pickSyncedAliasedText(undefined, undefined), undefined);
});
