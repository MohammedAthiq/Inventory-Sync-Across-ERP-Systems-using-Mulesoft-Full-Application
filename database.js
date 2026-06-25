const sqlite3 = require('sqlite3').verbose();
const mysql = require('mysql2/promise');
const path = require('path');
const fs = require('fs');
require('dotenv').config();

const DB_TYPE = process.env.DB_TYPE || 'sqlite'; // 'sqlite' or 'mysql'

let dbConn = null;
let mysqlPool = null;

// Initialize connection
async function connect() {
  if (DB_TYPE === 'mysql') {
    if (!mysqlPool) {
      mysqlPool = mysql.createPool({
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '3306'),
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || 'root',
        database: process.env.DB_NAME || 'finalproject',
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0
      });
      console.log('Connected to MySQL pool');
    }
    return mysqlPool;
  } else {
    if (!dbConn) {
      const dbPath = path.join(__dirname, 'inventory_sync.db');
      dbConn = new sqlite3.Database(dbPath);
      console.log(`Connected to SQLite database at: ${dbPath}`);
    }
    return dbConn;
  }
}

// Wrapper for executing queries
async function query(sql, params = []) {
  const conn = await connect();
  
  if (DB_TYPE === 'mysql') {
    const [rows] = await conn.execute(sql, params);
    return rows;
  } else {
    return new Promise((resolve, reject) => {
      conn.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });
  }
}

// Wrapper for run (insert/update/delete)
async function run(sql, params = []) {
  const conn = await connect();
  
  if (DB_TYPE === 'mysql') {
    const [result] = await conn.execute(sql, params);
    return { id: result.insertId, changes: result.affectedRows };
  } else {
    return new Promise((resolve, reject) => {
      conn.run(sql, params, function(err) {
        if (err) reject(err);
        else resolve({ id: this.lastID, changes: this.changes });
      });
    });
  }
}

// Initialize tables and seed data
async function initDb() {
  console.log(`Initializing database schema (Mode: ${DB_TYPE})...`);
  
  if (DB_TYPE === 'mysql') {
    // For MySQL, we need to ensure the database finalproject exists
    const adminConn = await mysql.createConnection({
      host: process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.DB_PORT || '3306'),
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || 'root'
    });
    const dbName = process.env.DB_NAME || 'finalproject';
    await adminConn.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\``);
    await adminConn.end();
  }

  // Create tables
  // 1. inventory_events (ERP 1)
  await run(`
    CREATE TABLE IF NOT EXISTS inventory_events (
      event_id CHAR(36) PRIMARY KEY,
      source_system VARCHAR(100) NOT NULL,
      item_id VARCHAR(100) NOT NULL,
      quantity_delta INT NOT NULL,
      warehouse_id VARCHAR(100) NOT NULL,
      event_timestamp DATETIME NOT NULL,
      ingested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // 2. inventory_outbox (ERP 2)
  if (DB_TYPE === 'mysql') {
    await run(`
      CREATE TABLE IF NOT EXISTS inventory_outbox (
        event_id VARCHAR(36) PRIMARY KEY,
        payload JSON NOT NULL,
        status ENUM('PENDING', 'PUBLISHED', 'FAILED') NOT NULL DEFAULT 'PENDING',
        retry_count INT NOT NULL DEFAULT 0,
        max_retries INT NOT NULL DEFAULT 5,
        last_error TEXT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        published_at DATETIME NULL,
        last_attempted_at DATETIME NULL
      )
    `);
  } else {
    await run(`
      CREATE TABLE IF NOT EXISTS inventory_outbox (
        event_id VARCHAR(36) PRIMARY KEY,
        payload TEXT NOT NULL,
        status TEXT CHECK( status IN ('PENDING', 'PUBLISHED', 'FAILED') ) NOT NULL DEFAULT 'PENDING',
        retry_count INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 5,
        last_error TEXT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        published_at DATETIME NULL,
        last_attempted_at DATETIME NULL
      )
    `);
  }

  // 3. warehouse_stock
  await run(`
    CREATE TABLE IF NOT EXISTS warehouse_stock (
      item_id VARCHAR(100) NOT NULL,
      warehouse_id VARCHAR(100) NOT NULL,
      quantity INT NOT NULL DEFAULT 0,
      last_updated DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (item_id, warehouse_id)
    )
  `);

  // 4. warehouse_processed_events
  await run(`
    CREATE TABLE IF NOT EXISTS warehouse_processed_events (
      event_id VARCHAR(36) PRIMARY KEY,
      processed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // 5. fulfilment_atp_stock
  await run(`
    CREATE TABLE IF NOT EXISTS fulfilment_atp_stock (
      item_id VARCHAR(100) NOT NULL PRIMARY KEY,
      available_qty INT NOT NULL DEFAULT 0,
      last_synced DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // 6. fulfilment_processed_events
  await run(`
    CREATE TABLE IF NOT EXISTS fulfilment_processed_events (
      event_id VARCHAR(36) PRIMARY KEY,
      processed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Check if warehouse_stock has records. If not, seed default items
  const stockCheck = await query('SELECT COUNT(*) as count FROM warehouse_stock');
  const count = stockCheck[0].count || stockCheck[0].COUNT || 0;
  
  if (count === 0) {
    console.log('Seeding initial stock data...');
    // Seed Warehouse Stock
    await run("INSERT INTO warehouse_stock (item_id, warehouse_id, quantity, last_updated) VALUES ('ITEM-001', 'WH-EAST', 150, CURRENT_TIMESTAMP)");
    await run("INSERT INTO warehouse_stock (item_id, warehouse_id, quantity, last_updated) VALUES ('ITEM-001', 'WH-WEST', 85, CURRENT_TIMESTAMP)");
    await run("INSERT INTO warehouse_stock (item_id, warehouse_id, quantity, last_updated) VALUES ('ITEM-002', 'WH-EAST', 200, CURRENT_TIMESTAMP)");
    await run("INSERT INTO warehouse_stock (item_id, warehouse_id, quantity, last_updated) VALUES ('ITEM-003', 'WH-NORTH', 50, CURRENT_TIMESTAMP)");

    // Seed Fulfilment ATP Stock
    await run("INSERT INTO fulfilment_atp_stock (item_id, available_qty, last_synced) VALUES ('ITEM-001', 235, CURRENT_TIMESTAMP)");
    await run("INSERT INTO fulfilment_atp_stock (item_id, available_qty, last_synced) VALUES ('ITEM-002', 200, CURRENT_TIMESTAMP)");
    await run("INSERT INTO fulfilment_atp_stock (item_id, available_qty, last_synced) VALUES ('ITEM-003', 50, CURRENT_TIMESTAMP)");
  }
  
  console.log('Database initialized successfully.');
}

// Reset Database to clean state
async function resetDb() {
  console.log('Resetting database...');
  await run('DROP TABLE IF EXISTS inventory_events');
  await run('DROP TABLE IF EXISTS inventory_outbox');
  await run('DROP TABLE IF EXISTS warehouse_stock');
  await run('DROP TABLE IF EXISTS warehouse_processed_events');
  await run('DROP TABLE IF EXISTS fulfilment_atp_stock');
  await run('DROP TABLE IF EXISTS fulfilment_processed_events');
  await initDb();
}

module.exports = {
  query,
  run,
  initDb,
  resetDb,
  DB_TYPE
};
