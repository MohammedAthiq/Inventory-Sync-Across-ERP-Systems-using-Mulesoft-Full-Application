# MuleSoft Inventory Sync - Dashboard & Simulator

**Live Application:** [https://inventory-sync-across-erp-systems-using.onrender.com/](https://inventory-sync-across-erp-systems-using.onrender.com/)

This is a premium web dashboard and architecture simulator designed to accompany the **Inventory Sync Across Multiple ERP Systems** MuleSoft integration project.

Since running a full MuleSoft runtime, local MySQL database, and ActiveMQ broker is resource-heavy and requires setup, this project provides a dual-mode server:
1. **Simulation Mode (SQLite)**: Run the entire architecture out-of-the-box in 5 seconds. The Node.js server simulates the MuleSoft ESB flows, the transactional outbox database polling scheduler, the JMS queues, and the deduplicating consumers.
2. **Live Database Mode (MySQL)**: Connect the dashboard to your live MySQL database and active tables to monitor the synchronization state in real-time.

---

## 🛠️ Architecture Visualization

The dashboard includes a live, SVG-animated ESB canvas depicting:
* **Client / UI**: Publishes inventory events (`POST /api/inventory-events`)
* **Process API**: Performs **Scatter-Gather** to write to two different system databases in parallel
* **System API 1**: Inserts raw logs into ERP 1 (`inventory_events` table)
* **System API 2**: Inserts transactional outbox records into ERP 2 (`inventory_outbox` table) with a `PENDING` state
* **Outbox Scheduler**: Polls the outbox for pending events periodically (e.g. 15s) via **System API 3**
* **System API 4**: Publishes events to ActiveMQ queues and marks outbox items as `PUBLISHED`
* **JMS Consumers**: Asynchronously consume events from ActiveMQ queues (`warehouse.inventory.events` and `fulfilment.inventory.events`)
* **Deduplication Checkers**: Filters out duplicate event IDs before updating stock levels to guarantee **Idempotency**
* **Target ERPs**: Updates warehouse quantities (`warehouse_stock` table) and Fulfilment available-to-promise stocks (`fulfilment_atp_stock` table)

When you trigger an event, data packets are visualised flowing through these nodes in real-time.

---

## 🚀 Quick Start (Simulation Mode)

We have already initialized the directory and run `npm install` for you.

1. Start the server:
   ```bash
   npm start
   ```
2. Open your browser and navigate to:
   ```
   http://localhost:3000
   ```
3. Use the **Control Center** to submit an inventory change. You will see:
   * Data packets flying along Route 1 (Legacy log) and Route 2 (Outbox pending).
   * A new record added in ERP 1 and ERP 2 databases (highlighted in blue).
4. Watch the countdown timer or click **Sync Outbox Now** to trigger the scheduler:
   * Outbox status transitions from `PENDING` to `PUBLISHED`.
   * Packets fly from Outbox -> Scheduler -> ActiveMQ -> Consumers -> Stock tables.
   * Total stocks update dynamically!

---

## 🔌 Connecting to your Live MySQL Database

If you want to connect this dashboard to your local MySQL database, create a `.env` file in the root of this project directory:

```env
DB_TYPE=mysql
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=your_root_password
DB_NAME=finalproject
PORT=3000
SCHEDULER_INTERVAL=15000
```

1. Make sure your MySQL server is running.
2. Restart the dashboard server:
   ```bash
   npm start
   ```
3. The server will automatically connect to your MySQL database, verify the schema tables (`inventory_events`, `inventory_outbox`, `warehouse_stock`, `fulfilment_atp_stock`), and load your live data.
