"use strict";

const mysql = require("mysql2/promise");

function configFrom(env) {
  const database = env.MYSQL_DATABASE;
  if (!database || !/^[A-Za-z0-9_]+$/u.test(database)) return null;
  return {
    host: env.MYSQL_HOST || "127.0.0.1",
    port: Number(env.MYSQL_PORT || 3306),
    user: env.MYSQL_USER || "root",
    password: env.MYSQL_PASSWORD || "",
    database,
  };
}

function titleFrom(result) {
  const title = result?.menu_title;
  if (typeof title === "string" && title.trim()) return title.trim().slice(0, 255);
  if (title && typeof title === "object") {
    const text = title.zh || title.text || title.chinese || title.original;
    if (typeof text === "string" && text.trim()) return text.trim().slice(0, 255);
  }
  const dish = result?.items?.[0];
  return (dish?.chinese_name || dish?.original_name || "未命名菜单").slice(0, 255);
}

function createHistory(env = process.env) {
  const config = configFrom(env);
  if (!config) return null;
  let pool;
  async function database() {
    if (pool) return pool;
    const admin = await mysql.createConnection({ host: config.host, port: config.port, user: config.user, password: config.password });
    await admin.query(`CREATE DATABASE IF NOT EXISTS \`${config.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await admin.end();
    pool = mysql.createPool({ ...config, connectionLimit: 4, charset: "utf8mb4" });
    await pool.query(`CREATE TABLE IF NOT EXISTS recognitions (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      mode VARCHAR(16) NOT NULL,
      model_name VARCHAR(32) NOT NULL,
      preset VARCHAR(64) NOT NULL,
      status VARCHAR(16) NOT NULL,
      call_id CHAR(36) NOT NULL,
      title VARCHAR(255) NULL,
      item_count INT NOT NULL,
      fx_json JSON NULL,
      result_json JSON NOT NULL,
      image MEDIUMBLOB NULL,
      image_type VARCHAR(64) NULL
    )`);
    return pool;
  }
  return {
    async save({ mode, model, preset, status, callId, fx, result, image }) {
      const db = await database();
      const [row] = await db.query(
        `INSERT INTO recognitions (mode, model_name, preset, status, call_id, title, item_count, fx_json, result_json, image, image_type)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [mode, model, preset, status, callId, titleFrom(result), result.items?.length ?? 0, JSON.stringify(fx), JSON.stringify(result), image, "image/jpeg"],
      );
      return row.insertId;
    },
    async list(page = 1) {
      const pageSize = 10;
      const current = Number.isInteger(page) && page > 0 ? page : 1;
      const db = await database();
      const [[{ total }]] = await db.query("SELECT COUNT(*) AS total FROM recognitions");
      const [rows] = await db.query(
        `SELECT id, created_at, mode, model_name, status, title, item_count
         FROM recognitions ORDER BY id DESC LIMIT ${pageSize} OFFSET ${(current - 1) * pageSize}`,
      );
      return { records: rows, page: current, pageSize, total: Number(total) };
    },
    async remove(id) {
      const db = await database();
      const [row] = await db.query("DELETE FROM recognitions WHERE id = ?", [id]);
      return row.affectedRows > 0;
    },
    async get(id) {
      const db = await database();
      const [rows] = await db.query(
        `SELECT id, created_at, mode, model_name, preset, status, call_id, title, item_count, fx_json, result_json
         FROM recognitions WHERE id = ?`,
        [id],
      );
      const row = rows[0];
      if (!row) return null;
      return { ...row, fx: row.fx_json, result: row.result_json, fx_json: undefined, result_json: undefined };
    },
    async image(id) {
      const db = await database();
      const [rows] = await db.query(`SELECT image, image_type FROM recognitions WHERE id = ?`, [id]);
      return rows[0] ?? null;
    },
  };
}

module.exports = { createHistory, titleFrom };
