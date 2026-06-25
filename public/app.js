// State variables
let previousEvents = new Set();
let previousOutbox = new Map(); // event_id -> status
let activeAnimations = new Set();

// Countdown Timer for Scheduler
let countdownVal = 15;
let countdownTimer = null;

// ─── Dynamic Connection Engine ──────────────────────────────────────────────
// Stores computed SVG path strings keyed by connection ID for packet animation
const storedPaths = {};

// Connection definitions (source → target with styling)
const CONNECTIONS = [
  { id: 'conn-client-mule',  from: 'node-client',         to: 'node-processapi',      color: '#6366f1', label: 'POST /inventory-events' },
  { id: 'conn-mule-sys1',    from: 'node-processapi',     to: 'node-sysapi1',         color: '#818cf8', label: 'Scatter 1' },
  { id: 'conn-mule-sys2',    from: 'node-processapi',     to: 'node-sysapi2',         color: '#a78bfa', label: 'Scatter 2' },
  { id: 'conn-sys1-db1',     from: 'node-sysapi1',        to: 'node-db-events',       color: '#10b981' },
  { id: 'conn-sys2-db2',     from: 'node-sysapi2',        to: 'node-db-outbox',       color: '#f59e0b' },
  { id: 'conn-sched-sys3',   from: 'node-scheduler',      to: 'node-sysapi3',         color: '#f59e0b', label: 'GET /pending' },
  { id: 'conn-sys3-outbox',  from: 'node-sysapi3',        to: 'node-db-outbox',       color: '#f59e0b', dashed: true },
  { id: 'conn-outbox-sys3',  from: 'node-db-outbox',      to: 'node-sysapi3',         color: '#f59e0b', dashed: true },
  { id: 'conn-sys3-sched',   from: 'node-sysapi3',        to: 'node-scheduler',       color: '#f59e0b' },
  { id: 'conn-sched-sys4',   from: 'node-scheduler',      to: 'node-sysapi4',         color: '#f59e0b' },
  { id: 'conn-sys4-amq',     from: 'node-sysapi4',        to: 'node-activemq',        color: '#6366f1' },
  { id: 'conn-amq-wh',       from: 'node-activemq',       to: 'node-wh-consumer',     color: '#6366f1', dashed: true },
  { id: 'conn-amq-ful',      from: 'node-activemq',       to: 'node-fulfil-consumer', color: '#a78bfa', dashed: true, bypass: true },
  { id: 'conn-wh-stock',     from: 'node-wh-consumer',    to: 'node-db-wh-stock',     color: '#10b981' },
  { id: 'conn-ful-stock',    from: 'node-fulfil-consumer',to: 'node-db-fulfil-stock', color: '#10b981' },
];

function getNodeBounds(id, canvasRect) {
  const el = document.getElementById(id);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return {
    l:  r.left   - canvasRect.left,
    t:  r.top    - canvasRect.top,
    r:  r.right  - canvasRect.left,
    b:  r.bottom - canvasRect.top,
    cx: r.left + r.width  / 2 - canvasRect.left,
    cy: r.top  + r.height / 2 - canvasRect.top,
    w:  r.width,
    h:  r.height,
  };
}

function computeSVGPath(from, to, conn) {
  const dx = to.cx - from.cx;
  const dy = to.cy - from.cy;
  let sx, sy, ex, ey, cp1x, cp1y, cp2x, cp2y;

  // Special: ActiveMQ → Fulfil Consumer — bypass WH Consumer by routing left
  if (conn.bypass) {
    sx = from.l; sy = from.cy;
    ex = to.l;   ey = to.cy;
    const leftX = Math.min(sx, ex) - 28;
    cp1x = leftX; cp1y = sy;
    cp2x = leftX; cp2y = ey;
    return `M ${f(sx)} ${f(sy)} C ${f(cp1x)} ${f(cp1y)}, ${f(cp2x)} ${f(cp2y)}, ${f(ex)} ${f(ey)}`;
  }

  const rowAligned  = Math.abs(dy) < 20; // same row
  const colAligned  = Math.abs(dx) < 20; // same column

  if (rowAligned) {
    // Purely horizontal
    if (dx > 0) { sx = from.r; sy = from.cy; ex = to.l; ey = to.cy; }
    else        { sx = from.l; sy = from.cy; ex = to.r; ey = to.cy; }
    const t = Math.min(Math.abs(dx) * 0.45, 55);
    cp1x = sx + t * Math.sign(dx); cp1y = sy;
    cp2x = ex - t * Math.sign(dx); cp2y = ey;
  } else if (colAligned) {
    // Purely vertical (same column)
    sx = from.cx; sy = from.b;
    ex = to.cx;   ey = to.t;
    const t = Math.min(Math.abs(dy) * 0.4, 50);
    cp1x = sx; cp1y = sy + t;
    cp2x = ex; cp2y = ey - t;
  } else if (dy > 0 && dx > 0) {
    // Down-right: exit right, enter left
    sx = from.r; sy = from.cy;
    ex = to.l;   ey = to.cy;
    cp1x = sx + 40; cp1y = sy;
    cp2x = ex - 40; cp2y = ey;
  } else {
    // Down-left (e.g. ERP2 Outbox → Scheduler): exit bottom, enter top
    sx = from.cx; sy = from.b;
    ex = to.cx;   ey = to.t;
    const tx = Math.abs(dx) * 0.4;
    const ty = Math.abs(dy) * 0.45;
    cp1x = sx; cp1y = sy + ty;
    cp2x = ex; cp2y = ey - ty;
  }
  return `M ${f(sx)} ${f(sy)} C ${f(cp1x)} ${f(cp1y)}, ${f(cp2x)} ${f(cp2y)}, ${f(ex)} ${f(ey)}`;
}

function f(n) { return n.toFixed(1); }

function markerIdForColor(color) {
  if (color === '#10b981') return 'mk-green';
  if (color === '#f59e0b') return 'mk-amber';
  if (color === '#a78bfa') return 'mk-violet';
  return 'mk-indigo';
}

function drawConnections() {
  const canvas = document.getElementById('flow-canvas');
  const svg    = document.getElementById('connections-svg');
  if (!canvas || !svg) return;

  const canvasRect = canvas.getBoundingClientRect();

  // Clear only drawn paths (keep <defs>)
  svg.querySelectorAll('path.conn-line, text.conn-label').forEach(el => el.remove());

  for (const conn of CONNECTIONS) {
    const from = getNodeBounds(conn.from, canvasRect);
    const to   = getNodeBounds(conn.to,   canvasRect);
    if (!from || !to) continue;

    const d = computeSVGPath(from, to, conn);
    storedPaths[conn.id] = d;

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('class', 'conn-line');
    path.setAttribute('id', `svgpath-${conn.id}`);
    path.setAttribute('d', d);
    path.setAttribute('stroke', conn.color || '#6366f1');
    path.setAttribute('stroke-width', '1.8');
    path.setAttribute('fill', 'none');
    path.setAttribute('opacity', '0.55');
    if (conn.dashed) path.setAttribute('stroke-dasharray', '5 5');
    path.setAttribute('marker-end', `url(#${markerIdForColor(conn.color)})`);
    svg.appendChild(path);

    // Optional label at midpoint
    if (conn.label) {
      const mid = getPathMidpoint(d);
      const txt = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      txt.setAttribute('class', 'conn-label');
      txt.setAttribute('x', f(mid.x));
      txt.setAttribute('y', f(mid.y - 5));
      txt.setAttribute('fill', conn.color || '#6366f1');
      txt.setAttribute('font-size', '8');
      txt.setAttribute('font-family', 'Inter, sans-serif');
      txt.setAttribute('text-anchor', 'middle');
      txt.setAttribute('opacity', '0.8');
      txt.textContent = conn.label;
      svg.appendChild(txt);
    }
  }
}

function getPathMidpoint(d) {
  // Approximate midpoint of a cubic bezier by extracting control points
  const nums = d.match(/[-\d.]+/g).map(Number);
  if (nums.length < 8) return { x: nums[1], y: nums[2] };
  // Cubic bezier at t=0.5
  const [, x0, y0, x1, y1, x2, y2, x3, y3] = nums;
  const t = 0.5;
  const mt = 1 - t;
  return {
    x: mt*mt*mt*x0 + 3*mt*mt*t*x1 + 3*mt*t*t*x2 + t*t*t*x3,
    y: mt*mt*mt*y0 + 3*mt*mt*t*y1 + 3*mt*t*t*y2 + t*t*t*y3
  };
}

// ─────────────────────────────────────────────────────────────────────────────

// Initialize
document.addEventListener('DOMContentLoaded', () => {
  setupEventForm();
  setupControlButtons();
  startPolling();
  startCountdown();
  // Draw connections after layout is painted
  requestAnimationFrame(() => {
    drawConnections();
    // Redraw on resize
    const ro = new ResizeObserver(() => drawConnections());
    const canvas = document.getElementById('flow-canvas');
    if (canvas) ro.observe(canvas);
  });
});


// Setup Form Submission
function setupEventForm() {
  const form = document.getElementById('event-form');
  const itemSelect = document.getElementById('item_id');
  const customItemGroup = document.getElementById('custom-item-group');
  const customItemInput = document.getElementById('custom_item_id');

  // Show/Hide custom item input
  itemSelect.addEventListener('change', () => {
    if (itemSelect.value === 'ITEM-NEW') {
      customItemGroup.classList.remove('hidden');
      customItemInput.required = true;
    } else {
      customItemGroup.classList.add('hidden');
      customItemInput.required = false;
      customItemInput.value = '';
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    
    const submitBtn = document.getElementById('submit-btn');
    submitBtn.disabled = true;
    submitBtn.querySelector('.btn-text').innerText = 'Processing...';

    const itemId = itemSelect.value === 'ITEM-NEW' ? customItemInput.value.trim() : itemSelect.value;
    const warehouseId = document.getElementById('warehouse_id').value;
    const quantityDelta = parseInt(document.getElementById('quantity_delta').value);
    const sourceSystem = document.getElementById('source_system').value;

    try {
      const response = await fetch('/api/inventory-events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          item_id: itemId,
          warehouse_id: warehouseId,
          quantity_delta: quantityDelta,
          source_system: sourceSystem
        })
      });

      if (!response.ok) {
        throw new Error('API submission failed');
      }

      const result = await response.json();
      appendLocalConsoleLog('SUCCESS', `Scatter-Gather accepted Event ${result.event_id}. Propagating...`);
      
      // Instantly trigger polling refresh
      await refreshData();
      
    } catch (error) {
      appendLocalConsoleLog('ERROR', `Failed to publish event: ${error.message}`);
    } finally {
      submitBtn.disabled = false;
      submitBtn.querySelector('.btn-text').innerText = 'Publish Event';
      if (itemSelect.value === 'ITEM-NEW') {
        itemSelect.value = 'ITEM-001';
        customItemGroup.classList.add('hidden');
        customItemInput.required = false;
        customItemInput.value = '';
      }
    }
  });
}

// Setup Control Buttons (Scheduler, Reset)
function setupControlButtons() {
  // Sync Scheduler Now
  document.getElementById('trigger-scheduler-btn').addEventListener('click', async () => {
    const btn = document.getElementById('trigger-scheduler-btn');
    btn.disabled = true;
    try {
      appendLocalConsoleLog('SYSTEM', 'Manually triggering Outbox Scheduler...');
      const response = await fetch('/api/scheduler/trigger', { method: 'POST' });
      const result = await response.json();
      appendLocalConsoleLog('SUCCESS', `Scheduler sync complete. Processed ${result.processedCount} event(s).`);
      countdownVal = 15; // Reset countdown
      await refreshData();
    } catch (error) {
      appendLocalConsoleLog('ERROR', `Scheduler execution failed: ${error.message}`);
    } finally {
      btn.disabled = false;
    }
  });

  // Reset Database
  document.getElementById('reset-db-btn').addEventListener('click', async () => {
    if (!confirm('Are you sure you want to drop and reset all database tables? This will clear all events and restore default stock counts.')) {
      return;
    }
    const btn = document.getElementById('reset-db-btn');
    btn.disabled = true;
    try {
      const response = await fetch('/api/db/reset', { method: 'POST' });
      const result = await response.json();
      
      // Clear tracking state
      previousEvents.clear();
      previousOutbox.clear();
      
      appendLocalConsoleLog('SYSTEM', 'Databases successfully reset and re-seeded with demo data.');
      await refreshData();
    } catch (error) {
      appendLocalConsoleLog('ERROR', `Reset database failed: ${error.message}`);
    } finally {
      btn.disabled = false;
    }
  });

  // Clear Logs
  document.getElementById('clear-logs-btn').addEventListener('click', () => {
    const consoleLogs = document.getElementById('console-logs');
    consoleLogs.innerHTML = '';
    appendLocalConsoleLog('SYSTEM', 'Console logs cleared.');
  });

  // Clear Stocks & ATP Button
  document.getElementById('clear-stocks-btn').addEventListener('click', async () => {
    if (!confirm('Are you sure you want to clear all Warehouse Stock and Fulfilment ATP data? This will truncate these stock tables.')) {
      return;
    }
    const btn = document.getElementById('clear-stocks-btn');
    btn.disabled = true;
    try {
      const response = await fetch('/api/db/clear-stocks', { method: 'POST' });
      const result = await response.json();
      
      appendLocalConsoleLog('SYSTEM', 'Warehouse Stock and Fulfilment ATP tables cleared.');
      await refreshData();
    } catch (error) {
      appendLocalConsoleLog('ERROR', `Clear stocks failed: ${error.message}`);
    } finally {
      btn.disabled = false;
    }
  });
}

// Scheduler countdown timer simulation
function startCountdown() {
  const timerVal = document.getElementById('timer-val');
  countdownTimer = setInterval(() => {
    countdownVal--;
    if (countdownVal <= 0) {
      countdownVal = 15;
      // Scheduler triggers in background on the server, we just reset the timer
    }
    timerVal.innerText = `${countdownVal}s`;
  }, 1000);
}

// Polling Loop
function startPolling() {
  refreshData();
  // Poll every 1.5 seconds for instant reactive UI updates
  setInterval(refreshData, 1500);
}

// Refresh all UI elements with latest DB & system status
async function refreshData() {
  try {
    const [events, outbox, whStock, fulfilStock, status] = await Promise.all([
      fetch('/api/db/inventory-events').then(res => res.json()),
      fetch('/api/db/outbox').then(res => res.json()),
      fetch('/api/db/warehouse-stock').then(res => res.json()),
      fetch('/api/db/fulfilment-stock').then(res => res.json()),
      fetch('/api/system/status').then(res => res.json())
    ]);

    updateSystemBadges(status);
    updateConsoleLogs(status.logs);
    updateJmsQueues(status);
    
    // Render tables and check for new updates to animate
    renderEventsTable(events);
    renderOutboxTable(outbox);
    renderWarehouseStockTable(whStock);
    renderFulfilmentStockTable(fulfilStock);

    // Detect state changes to trigger flow animations
    detectStateChanges(events, outbox);

  } catch (error) {
    console.error('Error polling sync status:', error);
  }
}

// Update DB Badge (SQLite/MySQL)
function updateSystemBadges(status) {
  const dbBadge = document.getElementById('db-badge');
  if (status.dbType === 'mysql') {
    dbBadge.innerText = 'MySQL Live Mode';
    dbBadge.className = 'badge badge-mysql';
  } else {
    dbBadge.innerText = 'SQLite Simulator Mode';
    dbBadge.className = 'badge badge-sqlite';
  }
}

// Update ActiveMQ queues visualizers
function updateJmsQueues(status) {
  const whCount = status.warehouseQueueLength;
  const fulCount = status.fulfilmentQueueLength;

  document.getElementById('q-warehouse-count').innerText = whCount;
  document.getElementById('q-fulfilment-count').innerText = fulCount;

  // Render queue items as progress bars
  const whVisual = document.getElementById('q-warehouse-visual');
  const fulVisual = document.getElementById('q-fulfilment-visual');

  // Max visual items 5
  const whPct = Math.min(100, (whCount / 5) * 100);
  const fulPct = Math.min(100, (fulCount / 5) * 100);

  whVisual.innerHTML = `<div class="queue-bar" style="width: ${whPct}%"></div>`;
  fulVisual.innerHTML = `<div class="queue-bar" style="width: ${fulPct}%"></div>`;
}

// Update logs in lower console
let lastRenderedLogsCount = 0;
function updateConsoleLogs(logs) {
  if (!logs || logs.length === lastRenderedLogsCount) return;
  
  const consoleLogs = document.getElementById('console-logs');
  consoleLogs.innerHTML = '';
  
  logs.forEach(log => {
    const line = document.createElement('div');
    line.className = `log-line tag-${log.type}`;
    line.innerHTML = `
      <span class="log-time">[${log.timestamp}]</span>
      <span class="log-tag tag-${log.type}">${log.type}</span>
      <span class="log-msg">${log.message}</span>
    `;
    consoleLogs.appendChild(line);
  });
  
  consoleLogs.scrollTop = consoleLogs.scrollHeight;
  lastRenderedLogsCount = logs.length;
}

// Append client UI logs to console instantly
function appendLocalConsoleLog(type, message) {
  const consoleLogs = document.getElementById('console-logs');
  const line = document.createElement('div');
  const timestamp = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true });
  line.className = `log-line tag-${type.toLowerCase()}`;
  line.innerHTML = `
    <span class="log-time">[${timestamp}]</span>
    <span class="log-tag tag-${type.toLowerCase()}">${type}</span>
    <span class="log-msg">${message}</span>
  `;
  consoleLogs.appendChild(line);
  consoleLogs.scrollTop = consoleLogs.scrollHeight;
}

// State Change Detector to Trigger Animations
let initialLoadDone = false;

function detectStateChanges(events, outbox) {
  // ── Flow A: New Event created (Client → Process API → Sys1/Sys2 → DBs) ──
  if (!initialLoadDone) {
    // First poll: silently seed all existing events so we don't animate on load
    events.forEach(evt => previousEvents.add(evt.event_id));
    outbox.forEach(item => previousOutbox.set(item.event_id, item.status));
    initialLoadDone = true;
    return; // Nothing to animate on first load
  }

  events.forEach(evt => {
    if (!previousEvents.has(evt.event_id)) {
      previousEvents.add(evt.event_id);
      triggerFlowA(evt); // New event → animate the Scatter-Gather write path
    }
  });

  // ── Flow B: Outbox record transitions PENDING → PUBLISHED (Scheduler fired) ──
  outbox.forEach(item => {
    const prevStatus = previousOutbox.get(item.event_id);
    if (prevStatus === 'PENDING' && item.status === 'PUBLISHED') {
      triggerFlowB(item); // Scheduler picked it up → animate the queue path
    }
    previousOutbox.set(item.event_id, item.status);
  });
}


// Render Events Table (ERP 1)
function renderEventsTable(data) {
  const tbody = document.querySelector('#table-erp1 tbody');
  if (data.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No records inserted</td></tr>';
    return;
  }
  
  // Save scroll position
  tbody.innerHTML = data.map(row => {
    const isNew = isRowRecentlyAdded(row.event_id) ? 'class="new-row-active"' : '';
    return `
      <tr ${isNew}>
        <td>${row.event_id}</td>
        <td>${row.item_id}</td>
        <td>${row.quantity_delta > 0 ? '+' : ''}${row.quantity_delta}</td>
        <td>${row.warehouse_id}</td>
        <td>${formatDate(row.event_timestamp)}</td>
      </tr>
    `;
  }).join('');
}

// Render Outbox Table (ERP 2)
function renderOutboxTable(data) {
  const tbody = document.querySelector('#table-erp2 tbody');
  if (data.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty-state">No records pending/published</td></tr>';
    return;
  }
  
  tbody.innerHTML = data.map(row => {
    const isNew = isRowRecentlyAdded(row.event_id) ? 'class="new-row-active"' : '';
    const badgeClass = row.status === 'PUBLISHED' ? 'status-published' : 'status-pending';
    return `
      <tr ${isNew}>
        <td>${row.event_id}</td>
        <td><span class="status-badge ${badgeClass}">${row.status}</span></td>
        <td>${formatDate(row.created_at)}</td>
        <td>${row.published_at ? formatDate(row.published_at) : '—'}</td>
      </tr>
    `;
  }).join('');
}

// Render Warehouse Stock Table
function renderWarehouseStockTable(data) {
  const tbody = document.querySelector('#table-warehouse tbody');
  if (data.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty-state">No stock records found</td></tr>';
    return;
  }
  
  tbody.innerHTML = data.map(row => `
    <tr>
      <td>${row.item_id}</td>
      <td>${row.warehouse_id}</td>
      <td style="font-weight: 600; color: #60a5fa">${row.quantity}</td>
      <td>${formatDate(row.last_updated)}</td>
    </tr>
  `).join('');
}

// Render Fulfilment ATP Stock Table
function renderFulfilmentStockTable(data) {
  const tbody = document.querySelector('#table-fulfilment tbody');
  if (data.length === 0) {
    tbody.innerHTML = '<tr><td colspan="3" class="empty-state">No ATP stock records found</td></tr>';
    return;
  }
  
  tbody.innerHTML = data.map(row => `
    <tr>
      <td>${row.item_id}</td>
      <td style="font-weight: 600; color: #a78bfa">${row.available_qty}</td>
      <td>${formatDate(row.last_synced)}</td>
    </tr>
  `).join('');
}

// Utility: Row recent highlight flag
const recentlyAddedRows = new Set();
function isRowRecentlyAdded(eventId) {
  if (recentlyAddedRows.has(eventId)) {
    return true;
  }
  return false;
}

function flagRowAsNew(eventId) {
  recentlyAddedRows.add(eventId);
  setTimeout(() => {
    recentlyAddedRows.delete(eventId);
  }, 3000);
}

// Helper formatting functions
const IST_OPTIONS = { timeZone: 'Asia/Kolkata', hour12: true };

function formatDate(dateStr) {
  if (!dateStr) return '';
  
  let formattedStr = dateStr;
  // If it's a string, does not contain 'Z' or timezone offset, and matches database datetime format,
  // we replace space with T and append Z to force JavaScript to parse it as UTC.
  if (typeof formattedStr === 'string') {
    formattedStr = formattedStr.trim();
    if (formattedStr.includes(' ') && !formattedStr.includes('T')) {
      formattedStr = formattedStr.replace(' ', 'T');
    }
    if (!formattedStr.endsWith('Z') && !formattedStr.includes('+') && !/-\d{2}:\d{2}$/.test(formattedStr)) {
      formattedStr += 'Z';
    }
  }

  const d = new Date(formattedStr);
  if (isNaN(d)) return dateStr;
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: true
  });
}

// ==========================================
// Packet Animation Engine (SVG Offset Travel)
// ==========================================

function createPacket(connId, color, duration = 1.8) {
  // Look up the dynamically computed path string
  const d = storedPaths[connId];
  if (!d) {
    // Also accept legacy SVG path ID for backwards compat
    const pathEl = document.getElementById(connId);
    if (!pathEl) return;
  }

  const packetContainer = document.getElementById('packet-container');
  const pathString = d || document.getElementById(connId)?.getAttribute('d');
  if (!pathString) return;

  const packet = document.createElement('div');
  packet.className = 'packet';
  packet.style.setProperty('--path', `path('${pathString}')`);
  packet.style.setProperty('--color', color);
  packet.style.setProperty('--duration', `${duration}s`);

  packetContainer.appendChild(packet);

  // Glow the SVG connection line during travel
  const svgPath = document.getElementById(`svgpath-${connId}`);
  if (svgPath) {
    svgPath.style.opacity = '0.9';
    svgPath.style.strokeWidth = '2.5';
    svgPath.style.filter = `drop-shadow(0 0 5px ${color})`;
    setTimeout(() => {
      svgPath.style.opacity = '';
      svgPath.style.strokeWidth = '';
      svgPath.style.filter = '';
    }, duration * 1000);
  }

  setTimeout(() => packet.remove(), duration * 1000 + 100);
}

// Highlight ESB node briefly
function highlightNode(nodeId, activeClass = 'node-active', duration = 800) {
  const node = document.getElementById(nodeId);
  if (!node) return;
  
  node.classList.add(activeClass);
  setTimeout(() => {
    node.classList.remove(activeClass);
  }, duration);
}

/**
 * Flow A: Create Sync Event (Scatter-Gather)
 * Client -> MuleSoft -> Route 1 -> Sys API 1 -> ERP1 DB
 *                   -> Route 2 -> Sys API 2 -> Outbox PENDING
 */
function triggerFlowA(event) {
  flagRowAsNew(event.event_id);

  // 1. Client pulse
  highlightNode('node-client', 'node-active', 2000);

  // Packet: Client → Process API (1.8s)
  createPacket('conn-client-mule', '#6366f1', 1.8);

  // 2. Reaches Process API (at 1800ms)
  setTimeout(() => {
    highlightNode('node-processapi', 'node-active', 2500);

    // Packet Route 1: Process → Sys 1 (1.6s)
    createPacket('conn-mule-sys1', '#818cf8', 1.6);
    // Packet Route 2: Process → Sys 2 (1.6s, staggered 300ms)
    setTimeout(() => createPacket('conn-mule-sys2', '#a78bfa', 1.6), 300);

    // 3. Reaches Sys APIs (at 1800 + 1600 = 3400ms)
    setTimeout(() => {
      highlightNode('node-sysapi1', 'node-active', 1500);
      setTimeout(() => highlightNode('node-sysapi2', 'node-active-yellow', 1500), 300);

      // Packet Route 1: Sys 1 → ERP 1 DB (1.4s)
      createPacket('conn-sys1-db1', '#10b981', 1.4);
      // Packet Route 2: Sys 2 → Outbox DB (1.4s)
      setTimeout(() => createPacket('conn-sys2-db2', '#f59e0b', 1.4), 300);

      // 4. Reaches DBs (at 3400 + 1400 = 4800ms)
      setTimeout(() => {
        highlightNode('node-db-events', 'node-active-green', 2000);
        setTimeout(() => highlightNode('node-db-outbox', 'node-active-yellow', 2000), 300);
      }, 1400);

    }, 1600);

  }, 1800);
}

/**
 * Flow B: Scheduler Polling & Queue sync
 * Scheduler -> Sys API 3 -> Outbox DB -> Sys API 3 -> Scheduler -> Sys API 4 -> ActiveMQ -> Consumers -> stocks
 */
function triggerFlowB(event) {
  flagRowAsNew(event.event_id);

  // 1. Scheduler triggers first
  highlightNode('node-scheduler', 'node-active-yellow', 2500);

  // Packet: Scheduler → Sys API 3 (1.0s)
  createPacket('conn-sched-sys3', '#f59e0b', 1.0);

  // 2. Reaches Sys API 3 (at 1000ms)
  setTimeout(() => {
    highlightNode('node-sysapi3', 'node-active-yellow', 2500);

    // Packet: Sys API 3 → Outbox DB (1.0s)
    createPacket('conn-sys3-outbox', '#f59e0b', 1.0);

    // 3. Reaches Outbox DB (at 2000ms)
    setTimeout(() => {
      highlightNode('node-db-outbox', 'node-active-yellow', 2500);

      // Packet: Outbox DB → Sys API 3 (1.0s)
      createPacket('conn-outbox-sys3', '#f59e0b', 1.0);

      // 4. Reaches Sys API 3 again (at 3000ms)
      setTimeout(() => {
        highlightNode('node-sysapi3', 'node-active-yellow', 2500);

        // Packet: Sys API 3 → Scheduler (1.0s)
        createPacket('conn-sys3-sched', '#f59e0b', 1.0);

        // 5. Reaches Scheduler again (at 4000ms)
        setTimeout(() => {
          highlightNode('node-scheduler', 'node-active-yellow', 2500);

          // Packet: Scheduler → Sys API 4 (1.2s)
          createPacket('conn-sched-sys4', '#f59e0b', 1.2);

          // 6. Reaches Sys API 4 (at 5200ms)
          setTimeout(() => {
            highlightNode('node-sysapi4', 'node-active', 1500);

            // Packet: Sys API 4 → ActiveMQ (1.2s)
            createPacket('conn-sys4-amq', '#6366f1', 1.2);

            // 7. Reaches ActiveMQ (at 6400ms)
            setTimeout(() => {
              highlightNode('node-activemq', 'node-active', 2500);

              // Packet: ActiveMQ → WH Consumer (1.4s)
              createPacket('conn-amq-wh', '#6366f1', 1.4);
              // Packet: ActiveMQ → Ful Consumer (1.4s, staggered 400ms)
              setTimeout(() => createPacket('conn-amq-ful', '#a78bfa', 1.4), 400);

              // 8. Reaches Consumers (at 7800ms / 8200ms)
              setTimeout(() => {
                highlightNode('node-wh-consumer', 'node-active', 2000);
                setTimeout(() => highlightNode('node-fulfil-consumer', 'node-active', 2000), 400);

                // Packet: WH Consumer → WH Stock (1.2s)
                createPacket('conn-wh-stock', '#10b981', 1.2);
                // Packet: Ful Consumer → Ful Stock (1.2s)
                setTimeout(() => createPacket('conn-ful-stock', '#10b981', 1.2), 400);

                // 9. Reaches Stock DBs (at 9000ms / 9400ms)
                setTimeout(() => {
                  highlightNode('node-db-wh-stock', 'node-active-green', 2500);
                  setTimeout(() => highlightNode('node-db-fulfil-stock', 'node-active-green', 2500), 400);
                }, 1200);

              }, 1400);

            }, 1200);

          }, 1200);

        }, 1200);

      }, 1000);

    }, 1000);

  }, 1000);
}




