"use strict";
const crypto = require("node:crypto");
const C = require("./v15-contract");
const M = require("./menu-contract");
const sliceBytes = 42 * 1024;
const hash = b => crypto.createHash("sha256").update(b).digest("hex");
function* frames(type, data) {
  if (type !== "projection.patch" || Buffer.byteLength(JSON.stringify(data)) + 200 <= 65536) {
    yield {type, data};
    return;
  }
  const {changes, previous_digest, digest, revision, ...envelope} = data;
  const bytes = Buffer.from(C.canonical({revision, previous_digest, digest, changes}));
  if (bytes.length > M.MENU_BYTES) C.fail("PAYLOAD_TOO_LARGE", 413);
  const part_count = Math.ceil(bytes.length / sliceBytes), patch_sha256 = hash(bytes);
  const base = {...envelope, revision, part_count, patch_sha256};
  for (let i = 0; i < part_count; i++)
    yield {
      type: "projection.part",
      data: {
        ...base,
        part_index: i,
        bytes: bytes.subarray(i * sliceBytes, (i + 1) * sliceBytes).toString("base64")
      }
    };
  yield {type: "projection.commit", data: {...base, previous_digest, digest}};
}
class Assembly {
  parts = [];
  consume(type, data) {
    if (!["projection.part", "projection.commit"].includes(type)) {
      if (this.parts.length) C.fail("INCOMPLETE_PROJECTION", 422);
      return {type, data};
    }
    const {revision, part_count, patch_sha256, part_index, bytes, previous_digest, digest, ...envelope} = data;
    if (!Number.isSafeInteger(part_count) || part_count < 1 ||
        part_count > Math.ceil(M.MENU_BYTES / sliceBytes) || !Number.isSafeInteger(revision) || revision < 0 ||
        !/^[a-f0-9]{64}$/.test(patch_sha256))
      C.fail("INVALID_PROJECTION_PART", 422);
    const identity = C.canonical([revision, part_count, patch_sha256, envelope]);
    if (this.parts.length && identity !== this.identity) C.fail("INVALID_PROJECTION_PART", 422);
    if (type === "projection.part") {
      if (part_index !== this.parts.length || part_index >= part_count || typeof bytes !== "string" ||
          bytes.length > 4 * Math.ceil(sliceBytes / 3))
        C.fail("INVALID_PROJECTION_PART", 422);
      const b = Buffer.from(bytes, "base64");
      if (!b.length || b.toString("base64") !== bytes ||
          (part_index + 1 < part_count && b.length !== sliceBytes))
        C.fail("INVALID_PROJECTION_PART", 422);
      this.parts.push(b);
      this.identity = identity;
      return null;
    }
    if (this.parts.length !== part_count) C.fail("INCOMPLETE_PROJECTION", 422);
    const packed = Buffer.concat(this.parts);
    this.parts = [];
    if (packed.length > M.MENU_BYTES || hash(packed) !== patch_sha256) C.fail("INVALID_PROJECTION_PART", 422);
    const p = JSON.parse(packed.toString("utf8"));
    if (p.digest !== digest || p.previous_digest !== previous_digest || p.revision !== revision)
      C.fail("INVALID_PROJECTION_PART", 422);
    return {type: "projection.patch", data: {...envelope, ...p}};
  }
}
module.exports = {
  frames,
  Assembly
};
