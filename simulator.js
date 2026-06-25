const db = require('./database');

// In-memory queues for visualization
let warehouseQueue = [];
let fulfilmentQueue = [];
let simulatorLogs = [];

function log(message, type = 'info') {
  const timestamp = new Date().toLocaleTimeString();
  const logEntry = { timestamp, message, type };
  simulatorLogs.push(logEntry);
  // Keep only last 100 logs
  if (simulatorLogs.length > 100) {
    simulatorLogs.shift();
  }
  console.log(`[MuleSoft Simulator] [${type.toUpperCase()}] ${message}`);
}

function getStatus() {
  return {
    warehouseQueueLength: warehouseQueue.length,
    warehouseQueue,
    fulfilmentQueueLength: fulfilmentQueue.length,
    fulfilmentQueue,
    logs: simulatorLogs
  };
}

// 1. Scatter-Gather Simulation (Triggered by POST /api/inventory-events)
async function triggerScatterGather(event) {
  log(`[Scatter-Gather Triggered] Event ID: ${event.event_id} | Source: ${event.source_system} | Item: ${event.item_id} | Qty: ${event.quantity_delta > 0 ? '+' : ''}${event.quantity_delta} | Warehouse: ${event.warehouse_id}`, 'info');
  log(`Route Scatter-Gather: Dispatching writes in parallel...`, 'info');

  try {
    // Run both routes in parallel using Promise.all
    await Promise.all([
      // Route 1: ERP 1 System API (sysapi1) -> inserts directly into inventory_events
      (async () => {
        log(`Route 1: Call System API 1 to write directly to inventory_events...`, 'info');
        // Simulate DataWeave: (event_timestamp replace "T" with " ") replace "Z" with ""
        const dbTimestamp = event.event_timestamp.replace('T', ' ').replace('Z', '');
        await db.run(
          `INSERT INTO inventory_events (event_id, source_system, item_id, quantity_delta, warehouse_id, event_timestamp)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [event.event_id, event.source_system, event.item_id, event.quantity_delta, event.warehouse_id, dbTimestamp]
        );
        log(`Route 1: System API 1 write success for ${event.event_id}`, 'success');
      })(),

      // Route 2: ERP 2 System API (sysapi2) -> inserts into outbox as PENDING
      (async () => {
        log(`Route 2: Call System API 2 to write event to outbox table...`, 'info');
        const payloadStr = JSON.stringify(event);
        await db.run(
          `INSERT INTO inventory_outbox (event_id, payload, status, created_at)
           VALUES (?, ?, 'PENDING', CURRENT_TIMESTAMP)`,
          [event.event_id, payloadStr]
        );
        log(`Route 2: System API 2 write success for ${event.event_id} (Status: PENDING)`, 'success');
      })()
    ]);

    log(`Scatter-Gather completed successfully for ${event.event_id}`, 'success');
    return { status: 'accepted', event_id: event.event_id };
  } catch (error) {
    log(`Scatter-Gather failed for ${event.event_id}: ${error.message}`, 'error');
    throw error;
  }
}

// 2. Outbox Scheduler Simulation (Polls pending and publishes to queues)
async function runOutboxScheduler() {
  try {
    // Call System API 3 (sysapi3) -> Fetch PENDING rows
    const pendingRows = await db.query(
      `SELECT event_id, payload FROM inventory_outbox 
       WHERE status = 'PENDING' 
       ORDER BY created_at ASC LIMIT 50`
    );

    if (pendingRows.length === 0) {
      // Print silent server log, keeping the frontend console clean
      console.log(`[MuleSoft Simulator] [INFO] Outbox Scheduler: 0 pending events.`);
      return 0;
    }

    log(`Outbox Scheduler triggered. Polling for PENDING outbox records...`, 'info');
    log(`Found ${pendingRows.length} pending event(s) in outbox. Publishing to JMS...`, 'info');

    // Call System API 4 (sysapi4) -> Publish to queues & update status
    for (const row of pendingRows) {
      const payload = JSON.parse(row.payload);
      log(`[Scheduler] Processing pending Outbox Event: ${row.event_id} | Item: ${payload.item_id} | Qty: ${payload.quantity_delta > 0 ? '+' : ''}${payload.quantity_delta} | Warehouse: ${payload.warehouse_id}`, 'info');

      // Publish to ActiveMQ simulated queues in-memory
      warehouseQueue.push({ event_id: row.event_id, payload });
      fulfilmentQueue.push({ event_id: row.event_id, payload });
      log(`[ActiveMQ] Published Event ${row.event_id} (Item: ${payload.item_id}) to warehouse & fulfilment queues`, 'info');

      // Update database status to PUBLISHED
      await db.run(
        `UPDATE inventory_outbox 
         SET status = 'PUBLISHED', published_at = CURRENT_TIMESTAMP 
         WHERE event_id = ?`,
        [row.event_id]
      );
      log(`[Sys API 4] Updated outbox event status to PUBLISHED for Event ID: ${row.event_id}`, 'success');

      // Trigger consumer processing (simulates asynchronous JMS execution after animation reaches consumers)
      setTimeout(() => processJmsConsumers(), 6000);
    }

    return pendingRows.length;
  } catch (error) {
    log(`Outbox Scheduler error: ${error.message}`, 'error');
    return 0;
  }
}

// 3. JMS Consumers (Consume messages and update inventory/ATP stocks)
async function processJmsConsumers() {
  // Process Warehouse Queue
  while (warehouseQueue.length > 0) {
    const msg = warehouseQueue.shift();
    const event = msg.payload;
    log(`[Warehouse Consumer] Processing Event: ${event.event_id} | Item: ${event.item_id} | Qty: ${event.quantity_delta > 0 ? '+' : ''}${event.quantity_delta} | Warehouse: ${event.warehouse_id}`, 'info');

    try {
      // Check deduplication
      const dupCheck = await db.query(
        `SELECT COUNT(*) as cnt FROM warehouse_processed_events WHERE event_id = ?`,
        [event.event_id]
      );
      const cnt = dupCheck[0].cnt || dupCheck[0].CNT || 0;

      if (cnt > 0) {
        log(`[Warehouse Consumer] Duplicate event detected — skipping: ${event.event_id}`, 'warning');
        continue;
      }

      // Check if item warehouse record exists
      const itemCheck = await db.query(
        `SELECT quantity FROM warehouse_stock WHERE item_id = ? AND warehouse_id = ?`,
        [event.item_id, event.warehouse_id]
      );

      if (itemCheck.length === 0) {
        // Insert new product if it doesn't exist
        log(`[Warehouse Consumer] New item/warehouse combination. Creating stock record...`, 'info');
        await db.run(
          `INSERT INTO warehouse_stock (item_id, warehouse_id, quantity, last_updated) 
           VALUES (?, ?, ?, CURRENT_TIMESTAMP)`,
          [event.item_id, event.warehouse_id, Math.max(0, event.quantity_delta)]
        );
      } else {
        // Update existing stock
        await db.run(
          `UPDATE warehouse_stock 
           SET quantity = quantity + ?, last_updated = CURRENT_TIMESTAMP 
           WHERE item_id = ? AND warehouse_id = ?`,
          [event.quantity_delta, event.item_id, event.warehouse_id]
        );
      }

      // Mark event as processed
      await db.run(`INSERT INTO warehouse_processed_events (event_id) VALUES (?)`, [event.event_id]);
      log(`[Warehouse Consumer] Warehouse stock updated — Item: ${event.item_id}, Warehouse: ${event.warehouse_id}, Delta: ${event.quantity_delta}`, 'success');
    } catch (error) {
      log(`[Warehouse Consumer] Error processing event ${event.event_id}: ${error.message}`, 'error');
    }
  }

  // Process Fulfilment Queue
  while (fulfilmentQueue.length > 0) {
    const msg = fulfilmentQueue.shift();
    const event = msg.payload;
    log(`[Fulfilment Consumer] Processing Event: ${event.event_id} | Item: ${event.item_id} | Qty: ${event.quantity_delta > 0 ? '+' : ''}${event.quantity_delta}`, 'info');

    try {
      // Check deduplication
      const dupCheck = await db.query(
        `SELECT COUNT(*) as cnt FROM fulfilment_processed_events WHERE event_id = ?`,
        [event.event_id]
      );
      const cnt = dupCheck[0].cnt || dupCheck[0].CNT || 0;

      if (cnt > 0) {
        log(`[Fulfilment Consumer] Duplicate event detected — skipping: ${event.event_id}`, 'warning');
        continue;
      }

      // Check if item ATP record exists
      const itemCheck = await db.query(
        `SELECT available_qty FROM fulfilment_atp_stock WHERE item_id = ?`,
        [event.item_id]
      );

      if (itemCheck.length === 0) {
        // Insert new ATP record
        log(`[Fulfilment Consumer] New item. Creating ATP stock record...`, 'info');
        await db.run(
          `INSERT INTO fulfilment_atp_stock (item_id, available_qty, last_synced) 
           VALUES (?, ?, CURRENT_TIMESTAMP)`,
          [event.item_id, Math.max(0, event.quantity_delta)]
        );
      } else {
        // Update ATP stock
        await db.run(
          `UPDATE fulfilment_atp_stock 
           SET available_qty = available_qty + ?, last_synced = CURRENT_TIMESTAMP 
           WHERE item_id = ?`,
          [event.quantity_delta, event.item_id]
        );
      }

      // Mark event as processed
      await db.run(`INSERT INTO fulfilment_processed_events (event_id) VALUES (?)`, [event.event_id]);
      log(`[Fulfilment Consumer] Fulfilment ATP updated — Item: ${event.item_id}, Delta: ${event.quantity_delta}`, 'success');
    } catch (error) {
      log(`[Fulfilment Consumer] Error processing event ${event.event_id}: ${error.message}`, 'error');
    }
  }
}

module.exports = {
  triggerScatterGather,
  runOutboxScheduler,
  processJmsConsumers,
  getStatus
};
