import assert from "node:assert/strict";
import test from "node:test";
import {
  cmsGalleryWasStored,
  displayGalleryUrls,
  expandCmsPropertyGalleryAliases,
  galleryPatchFromUrls,
  readAuthoritativeGallery,
} from "./cmsPropertyGallery.js";

test("readAuthoritativeGallery keeps a shortened or emptied images list", () => {
  assert.deepEqual(
    readAuthoritativeGallery({
      images: ["b.jpg", "a.jpg"],
      photo_urls: ["a.jpg", "b.jpg", "c.jpg"],
    }),
    ["b.jpg", "a.jpg"]
  );
  assert.deepEqual(
    readAuthoritativeGallery({
      images: [],
      photo_urls: ["a.jpg"],
    }),
    []
  );
});

test("expandCmsPropertyGalleryAliases copies removal and reorder onto every alias", () => {
  assert.deepEqual(expandCmsPropertyGalleryAliases({ images: ["b.jpg", "a.jpg"] }), {
    images: ["b.jpg", "a.jpg"],
    photo_urls: ["b.jpg", "a.jpg"],
    vrm_images: ["b.jpg", "a.jpg"],
    property_image: "b.jpg",
    photo_count: "2",
  });
  assert.deepEqual(expandCmsPropertyGalleryAliases({ photo_urls: [] }), {
    photo_urls: [],
    images: [],
    vrm_images: [],
    property_image: null,
    photo_count: "0",
  });
  assert.deepEqual(expandCmsPropertyGalleryAliases({ seo_title: "Keep" }), { seo_title: "Keep" });
});

test("displayGalleryUrls does not re-add metadata photos after a gallery was saved", () => {
  assert.deepEqual(
    displayGalleryUrls({
      saved: ["b.jpg", "a.jpg"],
      fallbacks: ["a.jpg", "b.jpg", "c.jpg"],
      metadataUrls: ["a.jpg", "b.jpg", "c.jpg"],
    }),
    ["b.jpg", "a.jpg"]
  );
  assert.deepEqual(
    displayGalleryUrls({
      saved: [],
      fallbacks: ["a.jpg"],
      metadataUrls: ["a.jpg"],
    }),
    []
  );
  assert.deepEqual(
    displayGalleryUrls({
      saved: null,
      fallbacks: ["a.jpg"],
      metadataUrls: ["b.jpg"],
    }),
    ["a.jpg", "b.jpg"]
  );
});

test("cmsGalleryWasStored treats an empty saved array as curated", () => {
  assert.equal(cmsGalleryWasStored({ images: [] }), true);
  assert.equal(cmsGalleryWasStored({ photo_urls: ["a.jpg"] }), true);
  assert.equal(cmsGalleryWasStored({ images: null, photo_urls: null }), false);
  assert.deepEqual(galleryPatchFromUrls(["cover.jpg"]).property_image, "cover.jpg");
});
