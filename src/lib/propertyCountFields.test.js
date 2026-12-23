import assert from "node:assert/strict";
import test from "node:test";
import {
  cmsStoredCount,
  isBlankStoredCount,
  parseCountFieldSave,
  scrapedCountHint,
  scrapedCountsFromNotes,
  storedCountDisplay,
} from "./propertyCountFields.js";

test("blank stored counts stay unset and 0 is a real saved value", () => {
  assert.equal(isBlankStoredCount(null), true);
  assert.equal(isBlankStoredCount(undefined), true);
  assert.equal(isBlankStoredCount(""), true);
  assert.equal(isBlankStoredCount(0), false);
  assert.equal(isBlankStoredCount("0"), false);
  assert.equal(storedCountDisplay(null), null);
  assert.equal(storedCountDisplay(""), null);
  assert.equal(storedCountDisplay(0), "0");
  assert.equal(storedCountDisplay("0"), "0");
  assert.equal(storedCountDisplay(1), "1");
});

test("parseCountFieldSave keeps 0, clears empty, and rejects invalid input", () => {
  assert.deepEqual(parseCountFieldSave("0"), { ok: true, value: 0 });
  assert.deepEqual(parseCountFieldSave(0), { ok: true, value: 0 });
  assert.deepEqual(parseCountFieldSave("1"), { ok: true, value: 1 });
  assert.deepEqual(parseCountFieldSave("4.5"), { ok: true, value: 4.5 });
  assert.deepEqual(parseCountFieldSave(""), { ok: true, value: null });
  assert.deepEqual(parseCountFieldSave("   "), { ok: true, value: null });
  assert.deepEqual(parseCountFieldSave(null), { ok: true, value: null });
  assert.deepEqual(parseCountFieldSave(undefined), { ok: true, value: null });
  assert.deepEqual(parseCountFieldSave("abc"), { ok: false, value: null });
  assert.deepEqual(parseCountFieldSave("1 bathroom"), { ok: false, value: null });
});

test("CMS null columns are not filled from Base44 or occupancy aliases on another row", () => {
  const cmsRow = { bathrooms: null, bedrooms: "", sleeps: null, occupancy: null };
  const baseProperty = { bathrooms: 1, bedrooms: 3, sleeps: 5, occupancy: 5 };

  assert.equal(cmsStoredCount(cmsRow, baseProperty, "bathrooms"), null);
  assert.equal(cmsStoredCount(cmsRow, baseProperty, "bedrooms"), null);
  assert.equal(cmsStoredCount(cmsRow, baseProperty, "sleeps", ["occupancy"]), null);
  assert.equal(cmsStoredCount(cmsRow, baseProperty, "half_bathrooms"), null);
});

test("CMS stored counts win, including 0, and occupancy can fill sleeps on the same CMS row", () => {
  assert.equal(cmsStoredCount({ bathrooms: 0 }, { bathrooms: 2 }, "bathrooms"), 0);
  assert.equal(cmsStoredCount({ bathrooms: "1" }, { bathrooms: 2 }, "bathrooms"), "1");
  assert.equal(
    cmsStoredCount({ sleeps: null, occupancy: "6" }, { sleeps: 2 }, "sleeps", ["occupancy"]),
    "6"
  );
});

test("without a CMS row, stored counts come from the property record only", () => {
  assert.equal(cmsStoredCount(null, { bathrooms: 2 }, "bathrooms"), 2);
  assert.equal(cmsStoredCount(null, { bathrooms: null }, "bathrooms"), null);
});

test("scraped notes expose counts without treating them as stored values", () => {
  const notes = {
    sleepingArrangements: { total: { bedrooms: 3 } },
    bathrooms: { count: 1, half: 1 },
    overview: { sleeps: 5 },
  };
  assert.deepEqual(scrapedCountsFromNotes(notes), {
    bedrooms: 3,
    bathrooms: 1,
    half_bathrooms: 1,
    sleeps: 5,
  });
  assert.equal(scrapedCountHint(null, 1), 1);
  assert.equal(scrapedCountHint("", 1), 1);
  assert.equal(scrapedCountHint(0, 1), null);
  assert.equal(scrapedCountHint("1", 1), null);
  assert.equal(scrapedCountHint(null, null), null);
});

test("scrapedCountsFromNotes accepts numeric bathrooms and ignores junk", () => {
  assert.equal(scrapedCountsFromNotes({ bathrooms: 2 }).bathrooms, 2);
  assert.equal(scrapedCountsFromNotes({ bathrooms: { count: "1" } }).bathrooms, 1);
  assert.equal(scrapedCountsFromNotes(null).bathrooms, null);
  assert.equal(scrapedCountsFromNotes("1 bath").bathrooms, null);
});
