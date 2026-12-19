'use strict';

// DATETIME(3) stores UTC wall-clock fields. Never pass a JavaScript Date to
// mysql2 for these business columns: its process timezone is not the contract.
function utcMillisToSql(value) {
    if (typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) return null;
    return value.slice(0, 10) + ' ' + value.slice(11, 23);
}

function sqlUtcMillisToWire(value) {
    if (typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/.test(value)) return null;
    const wire = value.slice(0, 10) + 'T' + value.slice(11) + 'Z';
    return utcMillisToSql(wire) ? wire : null;
}

function coordinatePair(latitude, longitude) {
    if (latitude == null && longitude == null) return { valid: true, latitude: null, longitude: null };
    if (typeof latitude !== 'number' || typeof longitude !== 'number' ||
        !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        return { valid: false };
    }
    // The existing SQL coordinate columns are DECIMAL(10,7). Compare and
    // replay using their persisted precision, including exact zero values.
    return { valid: true, latitude: Number(latitude.toFixed(7)),
        longitude: Number(longitude.toFixed(7)) };
}

// DATE is a calendar value; never interpret it through a process timezone.
function tripDateKey(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const year = Number(value.slice(0, 4));
    if (year < 1000 || year > 9999) return null;
    const date = new Date(value + 'T00:00:00.000Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}
function tripDateToWire(value) {
    if (value === null) return null;
    const key = tripDateKey(value);
    if (!key) throw new TypeError('Invalid Trip DATE projection');
    return key + 'T00:00:00.000Z';
}
function tripSnapshotToWire(row) {
    if (!row) return null;
    return { ...row, start_date: tripDateToWire(row.start_date), end_date: tripDateToWire(row.end_date), menu_recognition_enabled: !!Number(row.menu_recognition_enabled ?? 0) };
}
const TRIP_ROW_COLUMNS = "id, family_space_id, client_id, name, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date, cover_media_id, created_by, version, is_deleted, deleted_at, created_at, updated_at, menu_recognition_enabled";

module.exports = { utcMillisToSql, sqlUtcMillisToWire, coordinatePair, tripDateKey, tripDateToWire, tripSnapshotToWire, TRIP_ROW_COLUMNS };
