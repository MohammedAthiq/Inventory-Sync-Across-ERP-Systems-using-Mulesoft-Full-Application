const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const db = require('./database');
const simulator = require('./simulator');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// Serve static frontend files from 'public' directory
app.use(express.static(path.join(__dirname, 'public')));

// API Routes

// 1. Get ERP 1 Inventory Events Log
app.get('/api/db/inventory-events', async (req, res) => {
  try {
    const data = await db.query('SELECT * FROM inventory_events ORDER BY ingested_at DESC LIMIT 100');
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 2. Get ERP 2 Outbox Logs
app.get('/api/db/outbox', async (req, res) => {
  try {
    const data = await db.query('SELECT * FROM inventory_outbox ORDER BY created_at DESC LIMIT 100');
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 3. Get Warehouse Stock (ERP 3)
app.get('/api/db/warehouse-stock', async (req, res) => {
  try {
    const data = await db.query('SELECT * FROM warehouse_stock ORDER BY item_id ASC, warehouse_id ASC');
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 4. Get Fulfilment ATP Stock (ERP 4)
app.get('/api/db/fulfilment-stock', async (req, res) => {
  try {
    const data = await db.query('SELECT * FROM fulfilment_atp_stock ORDER BY item_id ASC');
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 5. Trigger Scatter-Gather Sync Event (POST /api/inventory-events)
app.post('/api/inventory-events', async (req, res) => {
  const { event_id, source_system, item_id, quantity_delta, warehouse_id } = req.body;
  
  if (!item_id || quantity_delta === undefined || !warehouse_id) {
    return res.status(400).json({ error: 'Missing required parameters: item_id, quantity_delta, warehouse_id' });
  }

  const generatedEventId = event_id || crypto.randomUUID();
  // Format as YYYY-MM-DDTHH:MM:SSZ
  const eventTimestamp = new Date().toISOString().split('.')[0] + 'Z';

  const event = {
    event_id: generatedEventId,
    source_system: source_system || 'FRONTEND_DASHBOARD',
    item_id,
    quantity_delta: parseInt(quantity_delta),
    warehouse_id,
    event_timestamp: eventTimestamp
  };

  try {
    const result = await simulator.triggerScatterGather(event);
    res.status(202).json(result);
  } catch (error) {
    res.status(500).json({ error: 'Failed to process event', details: error.message });
  }
});

// 6. Manually Trigger Outbox Scheduler Sync
app.post('/api/scheduler/trigger', async (req, res) => {
  try {
    const processedCount = await simulator.runOutboxScheduler();
    res.json({ success: true, processedCount });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 7. Reset and re-seed the databases
app.post('/api/db/reset', async (req, res) => {
  try {
    await db.resetDb();
    res.json({ success: true, message: 'Database reset and re-seeded with demo data.' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 7.5. Clear stock and ATP databases
app.post('/api/db/clear-stocks', async (req, res) => {
  try {
    await db.run('DELETE FROM warehouse_stock');
    await db.run('DELETE FROM fulfilment_atp_stock');
    await db.run('DELETE FROM warehouse_processed_events');
    await db.run('DELETE FROM fulfilment_processed_events');
    res.json({ success: true, message: 'Fulfillment and Warehouse stock tables cleared.' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 8. Get Live System Status (Logs, queues, DB mode)
app.get('/api/system/status', (req, res) => {
  const status = simulator.getStatus();
  res.json({
    dbType: db.DB_TYPE,
    ...status
  });
});

// Fallback index.html route
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Start Server and Database initialization
async function startServer() {
  try {
    // Initialize Database first
    await db.initDb();
    
    // Start Express listener
    app.listen(PORT, () => {
      console.log(`=======================================================`);
      console.log(`MuleSoft Inventory Sync Dashboard Server is running!`);
      console.log(`Local Access URL: http://localhost:${PORT}`);
      console.log(`Database Type: ${db.DB_TYPE.toUpperCase()}`);
      console.log(`=======================================================`);
    });

    // Run background outbox scheduler every 15 seconds
    const intervalMs = process.env.SCHEDULER_INTERVAL || 15000;
    setInterval(async () => {
      await simulator.runOutboxScheduler();
    }, intervalMs);

  } catch (error) {
    console.error('Server failed to start:', error);
    process.exit(1);
  }
}

startServer();
