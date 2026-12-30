import assert from "node:assert/strict";
import test from "node:test";
import { diffManifest } from "../etl/site/manifest";

test("publish uploads only what changed and removes what is gone", () => {
  const old = { projects: 10, files: { "projects/00.txt": "a", "projects/01.txt": "a", "islands.json": "x", "old.json": "x" } };
  const next = { projects: 11, files: { "projects/00.txt": "a", "projects/01.txt": "b", "islands.json": "x", "new.json": "x" } };
  assert.deepEqual(diffManifest(old, next), { upload: ["projects/01.txt", "new.json"], remove: ["old.json"] });
  assert.equal(diffManifest({ projects: 0, files: {} }, next).upload.length, 4);
});

test("publish refuses to wipe the site when projects suddenly disappear", () => {
  assert.throws(() => diffManifest({ projects: 100, files: {} }, { projects: 69, files: {} }), /三成/);
  assert.throws(() => diffManifest({ projects: 100, files: {} }, { projects: 0, files: {} }), /沒有任何建案/);
  assert.doesNotThrow(() => diffManifest({ projects: 100, files: {} }, { projects: 71, files: {} }));
});
