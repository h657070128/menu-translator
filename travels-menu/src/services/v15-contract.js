const TIME_ZONE_IDS = new Set(require("../../data/timezones/2026e/iana-identifiers.json").identifiers);
"use strict";
const crypto = require("node:crypto");
const { utcMillisToSql } = require("./v14-business-values");

function fail(code, statusCode = 400, details = undefined) {
  throw Object.assign(new Error(code), {
    error_code: code,
    statusCode,
    details,
  });
}
function object(value, allowed) {
  if (!value || Array.isArray(value) || typeof value !== "object")
    fail("INVALID_PAYLOAD");
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    fail("INVALID_PAYLOAD");
  return value;
}
function string(value, max, nullable = false) {
  if (nullable && value === null) return null;
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    value !== value.trim()
  )
    fail("INVALID_PAYLOAD");
  return value;
}
function uuid(value) {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      value,
    )
  )
    fail("INVALID_ID");
  return value;
}
function operationId(value) {
  if (typeof value !== "string") fail("INVALID_ID");
  return uuid(value.toLowerCase());
}
function version(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value >= 2147483647)
    fail("INVALID_VERSION");
  return value;
}
function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return (
    "{" +
    Object.keys(value)
      .sort()
      .map((key) => JSON.stringify(key) + ":" + canonical(value[key]))
      .join(",") +
    "}"
  );
}
function hash(value) {
  return crypto.createHash("sha256").update(canonical(value)).digest("hex");
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}
function time(value) {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  const normalized = String(value).replace(" ", "T");
  return new Date(
    normalized.endsWith("Z") ? normalized : normalized + "Z",
  ).toISOString();
}
function pair(lat, lng) {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  );
}
const SOURCE_FIELDS = [
  "coordinate_source_media_client_id",
  "coordinate_source_media_server_id",
  "coordinate_source_place_id",
  "coordinate_source_provider",
  "coordinate_source_poi_id",
  "coordinate_source_name",
  "coordinate_source_input_system",
];
const GPS_FIELDS = [
  "latitude",
  "longitude",
  "coordinate_system",
  "coordinate_source",
  "coordinate_normalization_state",
  ...SOURCE_FIELDS,
];
const RECORD_FIELDS = [
  "record_time",
  "local_time_zone",
  "text",
  "tag_ids",
  "city_location_id",
  "city_source",
  ...GPS_FIELDS,
];
const CITY_SOURCES = [
  "none",
  "auto-from-trip-recordTime",
  "auto-from-regeo",
  "explicitly-selected",
  "explicitly-cleared",
];
const COORDINATE_SOURCES = [
  "image",
  "video",
  "creation_location",
  "manual_location",
  "pasted_amap_gcj02",
  "pasted_system_wgs84",
  "selected_place",
  "selected_poi",
];

function cityControl(value) {
  object(value, ["mode", "manual_city_location_id"]);
  if (value.mode === "auto" && value.manual_city_location_id === null)
    return value;
  if (value.mode === "manual") {
    string(value.manual_city_location_id, 36);
    return value;
  }
  fail("INVALID_CITY_ID");
}
function selection(value) {
  if (value?.kind === "none") return object(value, ["kind"]);
  if (value?.kind === "new") {
    object(value, ["kind", "proposed_place_id", "name", "map_fact"]);
    uuid(value.proposed_place_id);
    string(value.name, 200);
  } else if (value?.kind === "existing") {
    object(value, ["kind", "place_id", "fallback_snapshot"]);
    uuid(value.place_id);
    const snapshot = value.fallback_snapshot;
    if (!snapshot) fail("PLACE_SNAPSHOT_REQUIRED");
    object(snapshot, [
      "name",
      "city_mode",
      "manual_city_location_id",
      "city_location_id",
      "map_fact",
      "selected_place_id",
      "version",
    ]);
    string(snapshot.name, 200);
    version(snapshot.version);
    if (snapshot.selected_place_id !== value.place_id)
      fail("PLACE_SNAPSHOT_REQUIRED");
    cityControl({
      mode: snapshot.city_mode,
      manual_city_location_id: snapshot.manual_city_location_id,
    });
    if (snapshot.city_location_id !== null)
      string(snapshot.city_location_id, 36);
    if (!Object.hasOwn(snapshot, "map_fact")) fail("PLACE_SNAPSHOT_REQUIRED");
  } else fail("INVALID_PLACE_SELECTION");
  return value;
}
// The removal arrays are envelope fields, never Record table columns.
function menuRemoval(body) {
  const imageIDs = body.menu_removed_image_ids ?? [];
  const refs = body.removed_media_refs ?? [];
  if ((Object.hasOwn(body, "menu_removed_image_ids") && !Array.isArray(body.menu_removed_image_ids)) ||
      (Object.hasOwn(body, "removed_media_refs") && !Array.isArray(body.removed_media_refs)) ||
      new Set(imageIDs).size !== imageIDs.length) fail("INVALID_PAYLOAD");
  for (const id of imageIDs) uuid(id);
  const clients = new Set(), servers = new Set();
  for (const ref of refs) {
    object(ref, ["media_client_id", "media_server_id"]);
    uuid(ref.media_client_id);
    if (!Object.hasOwn(ref, "media_server_id")) fail("INVALID_PAYLOAD");
    if (ref.media_server_id !== null) string(ref.media_server_id, 64);
    if (clients.has(ref.media_client_id) || (ref.media_server_id !== null && servers.has(ref.media_server_id))) fail("INVALID_PAYLOAD");
    clients.add(ref.media_client_id);
    if (ref.media_server_id !== null) servers.add(ref.media_server_id);
  }
  return { imageIDs: [...imageIDs].sort(), refs: [...refs].sort((a, b) => a.media_client_id.localeCompare(b.media_client_id)) };
}

function recordPayload(body, method) {
  object(body, [
    "operation_id",
    ...(method === "POST" ? ["client_id", "trip_id"] : ["version"]),
    ...RECORD_FIELDS,
    "place_selection",
    "menu_snapshot",
    "menu_checkpoint",
    "menu_removed_image_ids",
    "removed_media_refs",
  ]);
  if (Object.hasOwn(body, "menu_removed_image_ids") || Object.hasOwn(body, "removed_media_refs")) {
    if (body.menu_snapshot?.schema_version !== "menu-v5") fail("INVALID_PAYLOAD");
    menuRemoval(body);
  }
  uuid(body.operation_id);
  if (method === "POST") {
    string(body.client_id, 128);
    string(body.trip_id, 64);
    if (
      [...RECORD_FIELDS, "place_selection"].some(
        (key) => !Object.hasOwn(body, key),
      )
    )
      fail("INCOMPLETE_RECORD");
  } else version(body.version);
  const result = {};
  if (Object.hasOwn(body, "menu_snapshot")) {
    result.menu_snapshot = body.menu_snapshot === null ? null : require("./menu-contract").validate(body.menu_snapshot);
  }
  for (const key of RECORD_FIELDS)
    if (Object.hasOwn(body, key)) result[key] = body[key];
  if ("record_time" in result) {
    result.record_time = utcMillisToSql(result.record_time);
    if (!result.record_time) fail("INVALID_RECORD_TIME");
  }
  if ("local_time_zone" in result && result.local_time_zone !== null) {
    string(result.local_time_zone, 64);
    if (!TIME_ZONE_IDS.has(result.local_time_zone)) fail("INVALID_TIME_ZONE");
  }
  if (
    "text" in result &&
    result.text !== null &&
    (typeof result.text !== "string" || Buffer.byteLength(result.text) > 65535)
  )
    fail("INVALID_TEXT");
  if (
    "tag_ids" in result &&
    (!Array.isArray(result.tag_ids) ||
      result.tag_ids.some(
        (v) => typeof v !== "string" || !v || v.length > 64,
      ) ||
      new Set(result.tag_ids).size !== result.tag_ids.length)
  )
    fail("INVALID_TAG_IDS");
  if ("city_location_id" in result || "city_source" in result) {
    if (
      !("city_location_id" in result) ||
      !CITY_SOURCES.includes(result.city_source)
    )
      fail("INVALID_CITY_ID");
    if (result.city_location_id === null) {
      if (!["none", "explicitly-cleared"].includes(result.city_source))
        fail("INVALID_CITY_ID");
    } else {
      string(result.city_location_id, 36);
      if (["none", "explicitly-cleared"].includes(result.city_source))
        fail("INVALID_CITY_ID");
    }
  }
  if (GPS_FIELDS.some((key) => key in result)) {
    if (GPS_FIELDS.some((key) => !(key in result)))
      fail("INCOMPLETE_COORDINATE_GROUP");
    if (result.latitude === null && result.longitude === null) {
      if (
        result.coordinate_normalization_state !== "none" ||
        ["coordinate_system", "coordinate_source", ...SOURCE_FIELDS].some(
          (key) => result[key] !== null,
        )
      )
        fail("INVALID_COORDINATE_SYSTEM");
    } else {
      if (
        !pair(result.latitude, result.longitude) ||
        result.coordinate_system !== "WGS84" ||
        result.coordinate_normalization_state !== "canonical"
      )
        fail("INVALID_COORDINATE_SYSTEM");
      if (!COORDINATE_SOURCES.includes(result.coordinate_source))
        fail("INVALID_COORDINATE_SOURCE");
      const limits = [128, 64, 64, 16, 128, 200, 16];
      SOURCE_FIELDS.forEach((key, i) => string(result[key], limits[i], true));
      const source = result.coordinate_source;
      const media = source === "image" || source === "video";
      if (
        media &&
        !result.coordinate_source_media_client_id &&
        !result.coordinate_source_media_server_id
      )
        fail("INVALID_COORDINATE_SOURCE");
      if (
        !media &&
        (result.coordinate_source_media_client_id !== null ||
          result.coordinate_source_media_server_id !== null)
      )
        fail("INVALID_COORDINATE_SOURCE");
      if (
        (source === "selected_place") !==
        (result.coordinate_source_place_id !== null)
      )
        fail("INVALID_COORDINATE_SOURCE");
      if (
        source === "selected_poi"
          ? !result.coordinate_source_provider ||
            !result.coordinate_source_poi_id
          : result.coordinate_source_provider !== null ||
            result.coordinate_source_poi_id !== null
      )
        fail("INVALID_COORDINATE_SOURCE");
      const inputSystem =
        source === "pasted_amap_gcj02"
          ? "GCJ02"
          : source === "pasted_system_wgs84"
            ? "WGS84"
            : null;
      if (result.coordinate_source_input_system !== inputSystem)
        fail("INVALID_COORDINATE_SYSTEM");
    }
  }
  if ("place_selection" in body) selection(body.place_selection);
  return result;
}
module.exports = {
  fail,
  object,
  string,
  uuid,
  operationId,
  version,
  canonical,
  hash,
  json,
  time,
  pair,
  cityControl,
  selection,
  recordPayload,
  menuRemoval,
  SOURCE_FIELDS,
  GPS_FIELDS,
  RECORD_FIELDS,
};
