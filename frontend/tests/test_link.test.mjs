/**
 * Unit regression tests for Issue 3: Test Code vs Link Clipboard Separation
 * & absence of hardcoded localhost URLs in frontend source code.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { getPublicAppUrl, buildTestInviteUrl } from "../src/utils/testLink.js";

// 1. Uses configured VITE_PUBLIC_APP_URL cleanly when provided (stripping trailing slashes)
assert.equal(
  getPublicAppUrl({ configuredUrl: "https://exam.intelliscreen.edu/", origin: "http://example.local:5173" }),
  "https://exam.intelliscreen.edu"
);

// 2. Falls back cleanly to runtime origin when configured URL is unset/empty
assert.equal(
  getPublicAppUrl({ configuredUrl: "", origin: "https://staging.intelliscreen.app/" }),
  "https://staging.intelliscreen.app"
);

// 3. Builds full candidate invite link without altering shareable code
const invite = buildTestInviteUrl("abc123def456", {
  configuredUrl: "https://exam.intelliscreen.edu",
  origin: "https://unused.local",
});
assert.equal(invite, "https://exam.intelliscreen.edu/test/abc123def456");

// 4. Verify zero hardcoded localhost strings in frontend/src/
const srcRoot = path.resolve(process.cwd(), "src");
const walk = (dir) => {
  let files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files = files.concat(walk(full));
    else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) files.push(full);
  }
  return files;
};

const localhostHits = [];
for (const file of walk(srcRoot)) {
  const txt = fs.readFileSync(file, "utf8");
  if (/localhost/i.test(txt)) {
    localhostHits.push(file);
  }
}
assert.deepEqual(localhostHits, [], `Found hardcoded localhost in frontend/src: ${localhostHits.join(", ")}`);

console.log("PASS: All testLink & zero-hardcoded-localhost checks passed cleanly.");
