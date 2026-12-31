/**
 * ===================================================================
 *  CÔ BA CAFE & TRÀ SỮA - MÁY CHỦ CHIA SẺ MẠNG LAN CÔNG TY (LOCAL IP)
 * ===================================================================
 *  Chạy trực tiếp bằng Node.js thuần (Không cần cài bất kỳ package nào)
 *  Tự động chia sẻ Menu Đặt Nước qua Wi-Fi / Mạng nội bộ công ty
 *  Cơ chế Deep Merge 2 chiều chống mất dữ liệu + Auto-Backup xoay vòng
 * ===================================================================
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const url = require('url');
const crypto = require('crypto');

const DEFAULT_PORT = 8080;
const IS_WINDOWS = process.platform === 'win32';
const DATA_FILE = path.join(__dirname, 'data_app.json');
const MIRROR_DATA_FILE = (IS_WINDOWS && fs.existsSync('D:\\coba-cafe-app'))
  ? path.join('D:\\coba-cafe-app', 'data_app.json')
  : null;
const CLIENT_HTML_FILE = path.join(__dirname, 'Menu_DatNuoc_NhanVien.html');
const ADMIN_HTML_FILE = path.join(__dirname, 'App_DatNuoc_TinhTien_CongTy.html');
const PUBLIC_VIEWER_HTML_FILE = path.join(__dirname, 'Xem_So_No_Cong_Ty.html');
const QR_IMAGE_FILE = path.join(__dirname, 'qr_tranngocdao.jpg');

// Cấu hình mật khẩu Admin (chỉ kích hoạt khi biến môi trường ADMIN_PASSWORD được thiết lập)
const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || '').trim();
const SESSION_SECRET = ADMIN_PASSWORD
  ? crypto.createHash('sha256').update('coba_cafe_admin_v1_' + ADMIN_PASSWORD).digest('hex')
  : '';
const ADMIN_COOKIE_NAME = 'coba_admin_session';

let dataVersion = Date.now();
let lastBackupTime = 0;

// Chống gửi đơn trùng / double-click phía server (Idempotency 60s & chữ ký giống hệt 5s)
const recentOrderRequests = new Map();
function pruneRecentOrderRequests() {
  const now = Date.now();
  for (const [k, entry] of recentOrderRequests.entries()) {
    if (!entry || (now - entry.ts > 60000)) {
      recentOrderRequests.delete(k);
    }
  }
}

// Tìm địa chỉ IP LAN (Wi-Fi hoặc Cáp mạng) của máy tính này
function getLocalIpAddress() {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        if (!iface.address.startsWith('169.254.')) {
          if (iface.address.startsWith('192.168.')) {
            candidates.unshift(iface.address);
          } else {
            candidates.push(iface.address);
          }
        }
      }
    }
  }

  return candidates.length > 0 ? candidates[0] : 'localhost';
}

// Đọc dữ liệu từ data_app.json
function readDatabase() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const stat = fs.statSync(DATA_FILE);
      const content = fs.readFileSync(DATA_FILE, 'utf8');
      const parsed = JSON.parse(content);
      if (!parsed.deletedItemIds) parsed.deletedItemIds = [];
      if (parsed.members) {
        parsed.members = parsed.members.filter(m => m !== 'K.Ngân');
      }
      if (parsed.ordersData) {
        for (const mKey of Object.keys(parsed.ordersData)) {
          delete parsed.ordersData[mKey]['K.Ngân'];
        }
      }
      if (parsed.dataVersion && parsed.dataVersion > dataVersion) {
        dataVersion = parsed.dataVersion;
      }
      if (stat.mtimeMs && Math.floor(stat.mtimeMs) > dataVersion) {
        dataVersion = Math.floor(stat.mtimeMs);
      }
      if (parsed.menu) {
        const hasOldSoda = parsed.menu.some(m => m.name && m.name.includes('Soda Đào (Việt Quất'));
        if (hasOldSoda) {
          const sodaItems = [
            { id: 'gk_18', name: 'Soda Bạc Hà', category: 'YAOURT', price: 20000 },
            { id: 'gk_18_dao', name: 'Soda Đào', category: 'YAOURT', price: 20000 },
            { id: 'gk_18_vietquat', name: 'Soda Việt Quất', category: 'YAOURT', price: 20000 },
            { id: 'gk_18_blue', name: 'Soda Blue', category: 'YAOURT', price: 20000 }
          ];
          parsed.menu = parsed.menu.filter(m => !m.name.includes('Soda Đào (Việt Quất'));
          sodaItems.forEach(s => {
            if (!parsed.menu.some(m => m.name === s.name)) parsed.menu.push(s);
          });
        }
        const requiredMenuAdditions = [
          { id: 'gk_25', name: 'Vú Sữa Dừa Dầm', category: 'YAOURT', price: 25000 },
          { id: 'tea_21', name: 'Trà Nho', category: 'TEA', price: 25000 },
          { id: 'gk_26', name: 'Sâm Dứa Sữa', category: 'YAOURT', price: 25000 },
          { id: 'tea_22', name: 'Trà Lựu Đỏ', category: 'TEA', price: 25000 },
          { id: 'cf_16', name: 'Cafe Sữa Lon 500ml', category: 'CAFE', price: 22000 },
          { id: 'cf_17', name: 'Cafe Sữa Lon 700ml', category: 'CAFE', price: 28000 }
        ];
        requiredMenuAdditions.forEach(item => {
          if (!parsed.menu.some(m => m.name && m.name.toLowerCase() === item.name.toLowerCase())) {
            parsed.menu.push(item);
          }
        });
        // Tự động sửa 3 tên món / topping bị lỗi font ký tự (U+FFFD) khi đọc DB
        parsed.menu.forEach(m => {
          if (!m || !m.name) return;
          if ((m.id === 'gk_16' || /Mía Mix.*cam,\s*tắc/i.test(m.name)) && m.name.includes('\uFFFD')) {
            m.name = 'Mía Mix (thơm, cam, tắc)';
          }
          if ((m.id === 'gk_24' || /Nước chanh đ/i.test(m.name)) && m.name.includes('\uFFFD')) {
            m.name = 'Nước chanh đường';
          }
        });
      }
      if (parsed.toppings && Array.isArray(parsed.toppings)) {
        parsed.toppings.forEach(t => {
          if (!t || !t.name) return;
          if ((t.id === 'top_11' || /Thốt nốt rim/i.test(t.name)) && t.name.includes('\uFFFD')) {
            t.name = 'Thốt nốt rim đường';
          }
        });
      }
      return parsed;
    }
  } catch (err) {
    console.error('Lỗi khi đọc file data_app.json:', err.message);
  }
  return {
    members: [],
    menu: [],
    toppings: [],
    favorites: {},
    ordersData: {},
    config: {},
    memberAliases: {},
    salaryCyclesPaid: {},
    deletedItemIds: []
  };
}

const BACKUP_DIR = (IS_WINDOWS && fs.existsSync('D:\\'))
  ? 'D:\\backups_coba_cafe'
  : path.join(__dirname, 'backups_coba_cafe');
if (!fs.existsSync(BACKUP_DIR)) {
  try { fs.mkdirSync(BACKUP_DIR, { recursive: true }); } catch (e) {}
}

// Deep Merge ordersData an toàn - Chống ghi đè hủy diệt, hỗ trợ cập nhật món theo updatedAt & tôn trọng deletedItemIds
function mergeOrdersData(baseOrders, incOrders, deletedItemIds = []) {
  if (!baseOrders || typeof baseOrders !== 'object') return incOrders || {};
  if (!incOrders || typeof incOrders !== 'object') return baseOrders || {};

  const merged = JSON.parse(JSON.stringify(baseOrders));
      const deletedSet = new Set((deletedItemIds || []).filter(Boolean));
  deletedSet.add('ord_1793845600009_kngan');

  for (const monthKey of Object.keys(incOrders)) {
    if (!merged[monthKey]) {
      merged[monthKey] = JSON.parse(JSON.stringify(incOrders[monthKey]));
    }
    delete merged[monthKey]['K.Ngân'];
    const incMonth = incOrders[monthKey];
    for (const member of Object.keys(incMonth)) {
      if (member === 'K.Ngân') continue;
      if (!merged[monthKey][member]) {
        merged[monthKey][member] = JSON.parse(JSON.stringify(incMonth[member]));
      }
      const baseM = merged[monthKey][member];
      const incM = incMonth[member];

      if (!baseM.days) baseM.days = {};
      if (!baseM.items) baseM.items = {};

      // Hỗ trợ cập nhật trạng thái paid theo timestamp mới nhất hoặc giữ true
      if (incM.paidUpdatedAt && (!baseM.paidUpdatedAt || incM.paidUpdatedAt >= baseM.paidUpdatedAt)) {
        baseM.paid = !!incM.paid;
        baseM.paidUpdatedAt = incM.paidUpdatedAt;
      } else if (!baseM.paidUpdatedAt && incM.paid !== undefined && incM.paid) {
        baseM.paid = true;
      }

      // Xóa trước các món nằm trong deletedSet khỏi baseM
      for (const day of Object.keys(baseM.items || {})) {
        if (Array.isArray(baseM.items[day])) {
          baseM.items[day] = baseM.items[day].filter(it => !it.id || !deletedSet.has(it.id));
        }
      }

      const incItems = incM.items || {};
      for (const day of Object.keys(incItems)) {
        if (!baseM.items[day]) baseM.items[day] = [];
        const existingMap = new Map();
        baseM.items[day].forEach((it, idx) => {
          if (it.id) existingMap.set(it.id, idx);
        });

        for (const item of incItems[day]) {
          if (!item) continue;
          if (item.id && deletedSet.has(item.id)) continue;
          if (item.id && existingMap.has(item.id)) {
            const existIdx = existingMap.get(item.id);
            const existItem = baseM.items[day][existIdx];
            if ((item.updatedAt || 0) > (existItem.updatedAt || 0)) {
              baseM.items[day][existIdx] = JSON.parse(JSON.stringify(item));
            }
            continue;
          }
          baseM.items[day].push(JSON.parse(JSON.stringify(item)));
          if (item.id) existingMap.set(item.id, baseM.items[day].length - 1);
        }

        let daySum = 0;
        baseM.items[day].forEach(it => daySum += (parseInt(it.total) || 0));
        if (daySum > 0) {
          baseM.days[day] = daySum;
        } else {
          delete baseM.days[day];
          delete baseM.items[day];
        }
      }

      // Đảm bảo mọi ngày có items thì days[day] luôn khớp chính xác tổng tiền của items[day]
      for (const day of Object.keys(baseM.items || {})) {
        if (Array.isArray(baseM.items[day])) {
          baseM.items[day] = baseM.items[day].filter(it => !it.id || !deletedSet.has(it.id));
          let s = 0;
          baseM.items[day].forEach(it => s += (parseInt(it.total) || 0));
          if (s > 0) {
            baseM.days[day] = s;
          } else {
            delete baseM.days[day];
            delete baseM.items[day];
          }
        }
      }
      for (const day of Object.keys(baseM.days || {})) {
        if (!baseM.items || !Array.isArray(baseM.items[day]) || baseM.items[day].length === 0) {
          delete baseM.days[day];
        } else if (baseM.days[day] === 30) {
          baseM.days[day] = 30000;
        }
      }
    }
  }

  // Quét lại toàn bộ merged để dọn dẹp các món đã bị xóa
  for (const mKey of Object.keys(merged)) {
    for (const mem of Object.keys(merged[mKey] || {})) {
      const memObj = merged[mKey][mem];
      if (memObj.items) {
        for (const d of Object.keys(memObj.items)) {
          if (Array.isArray(memObj.items[d])) {
            memObj.items[d] = memObj.items[d].filter(it => !it.id || !deletedSet.has(it.id));
            let s = 0;
            memObj.items[d].forEach(it => s += (parseInt(it.total) || 0));
            if (s > 0) {
              if (!memObj.days) memObj.days = {};
              memObj.days[d] = s;
            } else {
              if (memObj.days) delete memObj.days[d];
              delete memObj.items[d];
            }
          }
        }
      }
      if (memObj.days) {
        for (const d of Object.keys(memObj.days)) {
          if (!memObj.items || !Array.isArray(memObj.items[d]) || memObj.items[d].length === 0) {
            delete memObj.days[d];
          }
        }
      }
    }
  }

  return merged;
}

function formatBackupTimestamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

// Ghi dữ liệu vào data_app.json kèm sao lưu xoay vòng tự động (Non-blocking backup cleanup)
function saveDatabase(data, forceBackup = false) {
  try {
    dataVersion = Date.now();
    data.dataVersion = dataVersion;

    const nowMs = Date.now();
    // Tạo bản backup có timestamp theo đúng chuẩn data_app_backup_YYYYMMDD_HHMMSS.json
    if (fs.existsSync(DATA_FILE) && (forceBackup || (nowMs - lastBackupTime > 10000))) {
      lastBackupTime = nowMs;
      try {
        const ts = formatBackupTimestamp(new Date());
        const backupPath = path.join(BACKUP_DIR, `data_app_backup_${ts}.json`);
        fs.copyFileSync(DATA_FILE, backupPath);

        // Dọn dẹp xoay vòng bất đồng bộ (giữ tối thiểu 55 bản mới nhất) để không làm chậm phản hồi HTTP
        setImmediate(() => {
          try {
            const files = fs.readdirSync(BACKUP_DIR)
              .filter(f => f.startsWith('data_app_') && f.endsWith('.json'))
              .map(f => ({ name: f, time: fs.statSync(path.join(BACKUP_DIR, f)).mtime.getTime() }))
              .sort((a, b) => b.time - a.time);

            if (files.length > 60) {
              for (let i = 60; i < files.length; i++) {
                try { fs.unlinkSync(path.join(BACKUP_DIR, files[i].name)); } catch (e) {}
              }
            }
          } catch (e) {}
        });
      } catch (bkErr) {
        console.warn('[BACKUP WARNING] Không thể tạo backup file:', bkErr.message);
      }
    }

    const jsonString = JSON.stringify(data, null, 2);
    fs.writeFileSync(DATA_FILE, jsonString, 'utf8');

    // Tự động đồng bộ sang thư mục repo git nếu khác đường dẫn (chỉ trên Windows local)
    if (MIRROR_DATA_FILE && path.resolve(DATA_FILE) !== path.resolve(MIRROR_DATA_FILE)) {
      setImmediate(() => {
        try {
          if (fs.existsSync(path.dirname(MIRROR_DATA_FILE))) {
            fs.writeFileSync(MIRROR_DATA_FILE, jsonString, 'utf8');
          }
        } catch (e) {}
      });
    }

    return true;
  } catch (err) {
    console.error('Lỗi khi lưu file data_app.json:', err.message);
    return false;
  }
}

// Helper gửi JSON phản hồi
function sendJson(res, statusCode, obj) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(JSON.stringify(obj));
}

// --- CÁC HÀM XÁC THỰC QUYỀN ADMIN ---
function parseCookies(req) {
  const cookies = {};
  const header = req.headers.cookie;
  if (!header) return cookies;
  header.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx === -1) return;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    try { cookies[key] = decodeURIComponent(val); } catch (e) { cookies[key] = val; }
  });
  return cookies;
}

function createSessionToken() {
  const exp = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(String(exp)).digest('hex');
  return `${exp}.${sig}`;
}

function isAdminAuthenticated(req) {
  if (!ADMIN_PASSWORD) return true;
  const cookies = parseCookies(req);
  const token = cookies[ADMIN_COOKIE_NAME];
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [expStr, sigHex] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= Date.now()) return false;
  const expectedHex = crypto.createHmac('sha256', SESSION_SECRET).update(expStr).digest('hex');
  try {
    const a = Buffer.from(sigHex, 'hex');
    const b = Buffer.from(expectedHex, 'hex');
    if (a.length !== b.length || a.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
  } catch (e) {
    return false;
  }
}

function verifyPassword(input) {
  if (!ADMIN_PASSWORD) return true;
  const a = crypto.createHash('sha256').update(String(input || '')).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

function isHttpsRequest(req) {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return xfProto.includes('https') || !!(req.socket && req.socket.encrypted);
}

function escapeHtmlText(str) {
  return String(str || '').replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

function renderAdminLoginPage(errorMsg = '') {
  const errorBlock = errorMsg
    ? `<div style="background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;padding:12px 14px;border-radius:12px;font-size:13px;font-weight:600;margin-bottom:16px;text-align:center;">${escapeHtmlText(errorMsg)}</div>`
    : '';
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Đăng nhập Admin • Cô Ba Cafe</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: linear-gradient(135deg, #0f172a 0%, #1e293b 50%, #312e81 100%);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      color: #0f172a;
    }
    .card {
      width: 100%;
      max-width: 400px;
      background: #ffffff;
      border-radius: 22px;
      padding: 32px 26px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
    }
    .badge {
      width: 58px;
      height: 58px;
      margin: 0 auto 14px;
      border-radius: 16px;
      background: linear-gradient(135deg, #d97706, #b45309);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 28px;
      box-shadow: 0 10px 24px rgba(180, 83, 9, 0.3);
    }
    h1 {
      margin: 0 0 6px;
      font-size: 22px;
      font-weight: 800;
      text-align: center;
      color: #0f172a;
    }
    .sub {
      margin: 0 0 22px;
      font-size: 13px;
      color: #64748b;
      text-align: center;
      line-height: 1.45;
    }
    label {
      display: block;
      font-size: 12px;
      font-weight: 700;
      color: #334155;
      margin-bottom: 6px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    input[type="password"] {
      width: 100%;
      padding: 13px 14px;
      border: 1.5px solid #cbd5e1;
      border-radius: 12px;
      font-size: 15px;
      outline: none;
      transition: border-color 0.15s, box-shadow 0.15s;
      margin-bottom: 16px;
    }
    input[type="password"]:focus {
      border-color: #4f46e5;
      box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.15);
    }
    button {
      width: 100%;
      padding: 13px;
      border: none;
      border-radius: 12px;
      background: linear-gradient(135deg, #4f46e5, #6366f1);
      color: #ffffff;
      font-size: 15px;
      font-weight: 700;
      cursor: pointer;
      box-shadow: 0 8px 20px rgba(79, 70, 229, 0.3);
    }
    button:hover { opacity: 0.94; }
    .links {
      margin-top: 20px;
      padding-top: 16px;
      border-top: 1px solid #e2e8f0;
      display: flex;
      justify-content: center;
      gap: 18px;
      font-size: 13px;
    }
    .links a {
      color: #4f46e5;
      text-decoration: none;
      font-weight: 600;
    }
    .links a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">☕</div>
    <h1>Quản trị Cô Ba Cafe</h1>
    <p class="sub">Khu vực chỉnh sửa đơn hàng &amp; sổ nợ công ty.<br>Vui lòng nhập mật khẩu Admin để tiếp tục.</p>
    ${errorBlock}
    <form method="POST" action="/admin/login">
      <label for="password">Mật khẩu Admin</label>
      <input id="password" type="password" name="password" placeholder="Nhập mật khẩu..." autofocus required>
      <button type="submit">Đăng nhập</button>
    </form>
    <div class="links">
      <a href="/">← Trang đặt nước</a>
      <a href="/sono">Xem sổ nợ →</a>
    </div>
  </div>
</body>
</html>`;
}

// Tạo HTTP Server
const server = http.createServer((req, res) => {
  const parsedUrl = url.parse(req.url, true);
  const rawPath = parsedUrl.pathname || '/';
  const pathname = (rawPath.length > 1 && rawPath.endsWith('/')) ? rawPath.slice(0, -1) : rawPath;
  const method = req.method;

  // Xử lý CORS preflight
  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    return res.end();
  }

  // --- 0. XÁC THỰC ADMIN (/admin/login & /admin/logout) ---
  if (pathname === '/admin/login' && method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      let pw = '';
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      try {
        if (contentType.includes('application/json')) {
          pw = (JSON.parse(body || '{}').password) || '';
        } else {
          pw = new URLSearchParams(body).get('password') || '';
        }
      } catch (e) {
        pw = '';
      }

      if (verifyPassword(pw)) {
        const cookieParts = [
          `${ADMIN_COOKIE_NAME}=${createSessionToken()}`,
          'Path=/',
          'HttpOnly',
          'SameSite=Lax',
          'Max-Age=2592000'
        ];
        if (isHttpsRequest(req)) cookieParts.push('Secure');
        res.writeHead(302, {
          'Set-Cookie': cookieParts.join('; '),
          'Location': '/admin',
          'Cache-Control': 'no-store'
        });
        return res.end();
      } else {
        res.writeHead(401, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        return res.end(renderAdminLoginPage('Mật khẩu chưa đúng, vui lòng thử lại!'));
      }
    });
    return;
  }

  if (pathname === '/admin/logout' && (method === 'GET' || method === 'POST')) {
    const cookieParts = [
      `${ADMIN_COOKIE_NAME}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0'
    ];
    if (isHttpsRequest(req)) cookieParts.push('Secure');
    res.writeHead(302, {
      'Set-Cookie': cookieParts.join('; '),
      'Location': '/admin',
      'Cache-Control': 'no-store'
    });
    return res.end();
  }

  // --- 1. GIAO DIỆN MENU CHO NHÂN VIÊN ---
  if (pathname === '/' || pathname === '/menu' || pathname === '/Menu_DatNuoc_NhanVien.html') {
    if (fs.existsSync(CLIENT_HTML_FILE)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return fs.createReadStream(CLIENT_HTML_FILE).pipe(res);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Chưa tìm thấy file Menu_DatNuoc_NhanVien.html');
    }
  }

  // --- 2. GIAO DIỆN APP CHÍNH (ADMIN / SỔ NỢ) ---
  if (pathname === '/admin' || pathname === '/app' || pathname === '/App_DatNuoc_TinhTien_CongTy.html') {
    if (!isAdminAuthenticated(req)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(renderAdminLoginPage());
    }
    if (fs.existsSync(ADMIN_HTML_FILE)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return fs.createReadStream(ADMIN_HTML_FILE).pipe(res);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Chưa tìm thấy file App_DatNuoc_TinhTien_CongTy.html');
    }
  }

  // --- 2.2. GIAO DIỆN XEM SỔ NỢ & HÓA ĐƠN CHO MỌI NGƯỜI (/sono) ---
  if (pathname === '/sono' || pathname === '/xem-so-no' || pathname === '/Xem_So_No_Cong_Ty.html') {
    if (fs.existsSync(PUBLIC_VIEWER_HTML_FILE)) {
      try {
        let html = fs.readFileSync(PUBLIC_VIEWER_HTML_FILE, 'utf8');
        const db = readDatabase();
        html = html.replace(/let ordersData = \{.*?\};/s, () => `let ordersData = ${JSON.stringify(db.ordersData || {})};`);
        html = html.replace(/let membersList = \[.*?\];/s, () => `let membersList = ${JSON.stringify(db.members || [])};`);
        html = html.replace(/let memberAliases = \{.*?\};/s, () => `let memberAliases = ${JSON.stringify(db.memberAliases || {})};`);
        html = html.replace(/let salaryCyclesPaid = \{.*?\};/s, () => `let salaryCyclesPaid = ${JSON.stringify(db.salaryCyclesPaid || {})};`);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Access-Control-Allow-Origin': '*'
        });
        return res.end(html);
      } catch (e) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        return fs.createReadStream(PUBLIC_VIEWER_HTML_FILE).pipe(res);
      }
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Chưa tìm thấy file Xem_So_No_Cong_Ty.html');
    }
  }

  // --- 2.4. PHỤC VỤ ẢNH QR CHUYỂN KHOẢN (/qr_tranngocdao.jpg) ---
  if (pathname === '/qr_tranngocdao.jpg') {
    if (fs.existsSync(QR_IMAGE_FILE)) {
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'public, max-age=86400',
        'Access-Control-Allow-Origin': '*'
      });
      return fs.createReadStream(QR_IMAGE_FILE).pipe(res);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('QR image not found');
    }
  }

  // --- 2.5. PHỤC VỤ HÌNH ẢNH MINH HỌA (/img/...) ---
  if (pathname.startsWith('/img/')) {
    const filename = path.basename(pathname);
    const imgPath = path.join(__dirname, 'img', filename);
    if (fs.existsSync(imgPath)) {
      const ext = path.extname(imgPath).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': 'public, max-age=86400',
        'Access-Control-Allow-Origin': '*'
      });
      return fs.createReadStream(imgPath).pipe(res);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Image not found');
    }
  }

  // --- 3. API: LẤY THÔNG TIN KẾT NỐI SERVER ---
  if (pathname === '/api/info' && method === 'GET') {
    const hostHeader = (req.headers.host || '').trim();
    const isLocalHost = !hostHeader || /^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(hostHeader);
    if (!isLocalHost) {
      const proto = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'https';
      const origin = `${proto}://${hostHeader}`;
      return sendJson(res, 200, {
        ip: hostHeader,
        port: '',
        clientUrl: `${origin}/`,
        adminUrl: `${origin}/admin`,
        adminLocalUrl: `${origin}/admin`,
        sonoUrl: `${origin}/sono`,
        isOnline: true
      });
    }
    const ip = getLocalIpAddress();
    const addr = server.address();
    const port = (addr && typeof addr === 'object' && addr.port) ? addr.port : PORT;
    return sendJson(res, 200, {
      ip: ip,
      port: port,
      clientUrl: `http://${ip}:${port}/`,
      adminUrl: `http://${ip}:${port}/admin`,
      adminLocalUrl: `http://localhost:${port}/admin`,
      sonoUrl: `http://${ip}:${port}/sono`,
      isOnline: false
    });
  }

  // --- 4. API: LẤY TOÀN BỘ DỮ LIỆU APP ---
  if (pathname === '/api/data' && method === 'GET') {
    const data = readDatabase();
    data.dataVersion = dataVersion;
    return sendJson(res, 200, data);
  }

  // --- 5. API: POLLING KIỂM TRA ĐỔI MỚI DỮ LIỆU ---
  if (pathname === '/api/poll' && method === 'GET') {
    try {
      if (fs.existsSync(DATA_FILE)) {
        const mtime = Math.floor(fs.statSync(DATA_FILE).mtimeMs);
        if (mtime > dataVersion) dataVersion = mtime;
      }
    } catch (e) {}
    return sendJson(res, 200, { dataVersion });
  }

  // --- 6. API: NHÂN VIÊN GỬI ĐẶT ĐƠN (POST /api/order) ---
  if (pathname === '/api/order' && method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const { member, items, date, saveAsFavorite, clientRequestId } = payload;

        if (!member || !items || !Array.isArray(items) || items.length === 0) {
          return sendJson(res, 400, { success: false, error: 'Thiếu thông tin người đặt hoặc danh sách món!' });
        }

        const orderDate = date || new Date(Date.now() + 7 * 3600 * 1000).toISOString().split('T')[0];

        // Kiểm tra chống gửi trùng (idempotency theo clientRequestId 60s & chống double-click 5s)
        pruneRecentOrderRequests();
        const reqKey = clientRequestId ? ('id:' + String(clientRequestId)) : null;
        const sigItems = items.map(it => [
          it.name || '',
          parseInt(it.qty) || 1,
          (it.note || '').trim(),
          parseInt(it.total) || 0
        ]);
        const sigKey = 'sig:' + member + '|' + orderDate + '|' + JSON.stringify(sigItems);

        const dupById = reqKey && recentOrderRequests.has(reqKey) ? recentOrderRequests.get(reqKey) : null;
        const dupBySig = recentOrderRequests.has(sigKey) && (Date.now() - recentOrderRequests.get(sigKey).ts < 5000)
          ? recentOrderRequests.get(sigKey)
          : null;
        const cachedDup = dupById || dupBySig;
        if (cachedDup) {
          console.log(`[CHỐNG TRÙNG ĐƠN] Bỏ qua yêu cầu gửi trùng cho ${member} (${orderDate})`);
          return sendJson(res, 200, Object.assign({}, cachedDup.response, { deduplicated: true }));
        }

        const [yyyy, mm, ddStr] = orderDate.split('-');
        const monthKey = `${yyyy}-${mm}`;
        const dayNum = parseInt(ddStr);

        const db = readDatabase();
        if (!db.members) db.members = [];
        if (!db.members.includes(member)) {
          db.members.push(member);
          console.log(`[TỰ ĐỘNG THÊM NHÂN VIÊN] Đã tự động thêm thành viên: ${member}`);
        }
        if (!db.ordersData) db.ordersData = {};
        if (!db.ordersData[monthKey]) db.ordersData[monthKey] = {};
        if (!db.ordersData[monthKey][member]) {
          db.ordersData[monthKey][member] = {
            paid: false,
            days: {},
            items: {}
          };
        }

        const mObj = db.ordersData[monthKey][member];
        if (!mObj.days) mObj.days = {};
        if (!mObj.items) mObj.items = {};
        if (!mObj.items[dayNum]) mObj.items[dayNum] = [];

        let totalAdded = 0;
        let countCups = 0;

        items.forEach(it => {
          const qty = parseInt(it.qty) || 1;
          const singlePrice = parseInt(it.singlePrice) || parseInt(it.basePrice) || 0;
          const total = parseInt(it.total) || (singlePrice * qty);

          const itemRecord = {
            id: it.id || ('ord_net_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4)),
            name: it.name,
            basePrice: parseInt(it.basePrice) || singlePrice,
            toppings: it.toppings || [],
            toppingsPrice: parseInt(it.toppingsPrice) || 0,
            singlePrice: singlePrice,
            qty: qty,
            note: it.note || '',
            total: total,
            createdAt: new Date().toISOString(),
            updatedAt: Date.now()
          };

          mObj.items[dayNum].push(itemRecord);
          totalAdded += total;
          countCups += qty;

          // Lưu làm món quen thuộc nếu được yêu cầu
          if (saveAsFavorite || it.saveAsFav) {
            if (!db.favorites) db.favorites = {};
            if (!db.favorites[member]) db.favorites[member] = [];
            const exists = db.favorites[member].some(f => f.name === it.name && (f.note || '') === (it.note || ''));
            if (!exists) {
              db.favorites[member].unshift({
                id: 'fav_' + Date.now(),
                name: it.name,
                price: parseInt(it.basePrice) || singlePrice,
                toppings: it.toppings || [],
                toppingsPrice: parseInt(it.toppingsPrice) || 0,
                note: it.note || ''
              });
            }
          }
        });

        // Tính lại tổng tiền của ngày đó
        let daySum = 0;
        mObj.items[dayNum].forEach(it => daySum += it.total);
        mObj.days[dayNum] = daySum;

        saveDatabase(db, true);

        console.log(`[ĐƠN MỚI] ${member} vừa đặt ${countCups} ly nước (Tổng: ${totalAdded.toLocaleString('vi-VN')} đ) ngày ${orderDate}!`);

        const respObj = {
          success: true,
          message: `Đã ghi nhận ${countCups} ly cho ${member}!`,
          member: member,
          cups: countCups,
          totalAmount: totalAdded,
          dataVersion: dataVersion
        };
        const nowTs = Date.now();
        if (reqKey) recentOrderRequests.set(reqKey, { ts: nowTs, response: respObj });
        recentOrderRequests.set(sigKey, { ts: nowTs, response: respObj });

        return sendJson(res, 200, respObj);

      } catch (err) {
        console.error('Lỗi xử lý đơn hàng:', err);
        return sendJson(res, 500, { success: false, error: 'Lỗi server: ' + err.message });
      }
    });
    return;
  }

  // --- 6.1. API: THÊM NHÂN VIÊN MỚI (POST /api/member/add) ---
  if (pathname === '/api/member/add' && method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const name = (payload.name || '').trim();
        if (!name) return sendJson(res, 400, { success: false, error: 'Thiếu tên nhân viên' });

        const db = readDatabase();
        if (!db.members) db.members = [];
        if (!db.members.includes(name)) {
          db.members.push(name);
          saveDatabase(db, true);
          console.log(`[THÊM NHÂN VIÊN] Đã thêm thành viên: ${name}`);
        }
        return sendJson(res, 200, { success: true, member: name, members: db.members, dataVersion });
      } catch (err) {
        return sendJson(res, 500, { success: false, error: err.message });
      }
    });
    return;
  }

  // --- 6.2. API: XÓA NHÂN VIÊN (POST /api/member/delete) ---
  if (pathname === '/api/member/delete' && method === 'POST') {
    if (!isAdminAuthenticated(req)) {
      return sendJson(res, 401, { success: false, error: 'Chưa đăng nhập quyền Admin. Vui lòng mở /admin để đăng nhập!' });
    }
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const name = (payload.name || '').trim();
        if (!name) return sendJson(res, 400, { success: false, error: 'Thiếu tên nhân viên' });

        const db = readDatabase();
        if (db.members) {
          db.members = db.members.filter(m => m !== name);
        }
        if (db.favorites && db.favorites[name]) {
          delete db.favorites[name];
        }
        saveDatabase(db, true);
        console.log(`[XÓA NHÂN VIÊN] Đã xóa thành viên: ${name}`);
        return sendJson(res, 200, { success: true, member: name, members: db.members, dataVersion });
      } catch (err) {
        return sendJson(res, 500, { success: false, error: err.message });
      }
    });
    return;
  }

  // --- 6.3. API: XÓA 1 MÓN ĐÃ ĐẶT (POST /api/order/delete_item) ---
  if (pathname === '/api/order/delete_item' && method === 'POST') {
    if (!isAdminAuthenticated(req)) {
      return sendJson(res, 401, { success: false, error: 'Chưa đăng nhập quyền Admin. Vui lòng mở /admin để đăng nhập!' });
    }
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const { monthKey, member, dayNum, itemId } = payload;
        if (!monthKey || !member || !dayNum || !itemId) {
          return sendJson(res, 400, { success: false, error: 'Thiếu thông tin món cần xóa' });
        }

        const db = readDatabase();
        if (!db.deletedItemIds) db.deletedItemIds = [];
        if (!db.deletedItemIds.includes(itemId)) {
          db.deletedItemIds.push(itemId);
        }

        if (db.ordersData && db.ordersData[monthKey] && db.ordersData[monthKey][member]) {
          const mObj = db.ordersData[monthKey][member];
          if (mObj.items && mObj.items[dayNum]) {
            mObj.items[dayNum] = mObj.items[dayNum].filter(it => it.id !== itemId);
            let daySum = 0;
            mObj.items[dayNum].forEach(it => daySum += (parseInt(it.total) || 0));
            if (daySum > 0) {
              mObj.days[dayNum] = daySum;
            } else {
              delete mObj.days[dayNum];
              delete mObj.items[dayNum];
            }
          }
        }

        saveDatabase(db, true);
        console.log(`[XÓA MÓN THÀNH CÔNG] Đã xóa món ${itemId} của ${member} ngày ${dayNum}/${monthKey}`);
        return sendJson(res, 200, { success: true, itemId, dataVersion, deletedItemIds: db.deletedItemIds });
      } catch (err) {
        return sendJson(res, 500, { success: false, error: err.message });
      }
    });
    return;
  }

  // --- 6.35. API: CẬP NHẬT / CHUYỂN NGƯỜI 1 MÓN ĐÃ ĐẶT (POST /api/order/update_item) ---
  if (pathname === '/api/order/update_item' && method === 'POST') {
    if (!isAdminAuthenticated(req)) {
      return sendJson(res, 401, { success: false, error: 'Chưa đăng nhập quyền Admin. Vui lòng mở /admin để đăng nhập!' });
    }
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const { monthKey, oldMember, newMember, dayNum, itemId, updatedItem, updatedFields, newItemId } = payload;
        const patchObj = updatedItem || updatedFields;
        if (!monthKey || !oldMember || !dayNum || !itemId || !patchObj) {
          return sendJson(res, 400, { success: false, error: 'Thiếu thông tin cập nhật món' });
        }

        const db = readDatabase();
        if (!db.deletedItemIds) db.deletedItemIds = [];
        const targetMember = newMember || oldMember;

        if (targetMember !== oldMember) {
          // Chuyển món sang người khác: đưa ID cũ vào deletedItemIds để chống hồi sinh
          if (!db.deletedItemIds.includes(itemId)) {
            db.deletedItemIds.push(itemId);
          }
          let origItem = null;
          if (db.ordersData?.[monthKey]?.[oldMember]?.items?.[dayNum]) {
            const oldMObj = db.ordersData[monthKey][oldMember];
            origItem = oldMObj.items[dayNum].find(it => it.id === itemId) || null;
            oldMObj.items[dayNum] = oldMObj.items[dayNum].filter(it => it.id !== itemId);
            let oldSum = 0;
            oldMObj.items[dayNum].forEach(it => oldSum += (parseInt(it.total) || 0));
            if (oldSum > 0) oldMObj.days[dayNum] = oldSum;
            else { delete oldMObj.days[dayNum]; delete oldMObj.items[dayNum]; }
          }

          if (!db.ordersData[monthKey]) db.ordersData[monthKey] = {};
          if (!db.ordersData[monthKey][targetMember]) {
            db.ordersData[monthKey][targetMember] = { paid: false, days: {}, items: {} };
          }
          const newMObj = db.ordersData[monthKey][targetMember];
          if (!newMObj.days) newMObj.days = {};
          if (!newMObj.items) newMObj.items = {};
          if (!newMObj.items[dayNum]) newMObj.items[dayNum] = [];

          const finalNewId = newItemId || (patchObj.id && patchObj.id !== itemId ? patchObj.id : ('ord_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4)));
          const movedRecord = Object.assign({}, origItem || {}, patchObj, {
            id: finalNewId,
            updatedAt: Date.now()
          });
          if (!newMObj.items[dayNum].some(it => it.id === finalNewId)) {
            newMObj.items[dayNum].push(movedRecord);
          }
          let newSum = 0;
          newMObj.items[dayNum].forEach(it => newSum += (parseInt(it.total) || 0));
          newMObj.days[dayNum] = newSum;
        } else {
          // Cập nhật tại chỗ
          const mObj = db.ordersData?.[monthKey]?.[oldMember];
          if (mObj?.items?.[dayNum]) {
            const idx = mObj.items[dayNum].findIndex(it => it.id === itemId);
            if (idx !== -1) {
              mObj.items[dayNum][idx] = Object.assign({}, mObj.items[dayNum][idx], patchObj, {
                id: itemId,
                updatedAt: Date.now()
              });
              let s = 0;
              mObj.items[dayNum].forEach(it => s += (parseInt(it.total) || 0));
              mObj.days[dayNum] = s;
            }
          }
        }

        saveDatabase(db, true);
        return sendJson(res, 200, { success: true, dataVersion, deletedItemIds: db.deletedItemIds });
      } catch (err) {
        return sendJson(res, 500, { success: false, error: err.message });
      }
    });
    return;
  }

  // --- 6.38. API: XÓA TRỐNG 1 Ô NGÀY CỦA 1 NHÂN VIÊN TRÊN SỔ NỢ (POST /api/order/clear_member_day) ---
  if (pathname === '/api/order/clear_member_day' && method === 'POST') {
    if (!isAdminAuthenticated(req)) {
      return sendJson(res, 401, { success: false, error: 'Chưa đăng nhập quyền Admin. Vui lòng mở /admin để đăng nhập!' });
    }
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const { monthKey, member, dayNum } = payload;
        if (!monthKey || !member || !dayNum) {
          return sendJson(res, 400, { success: false, error: 'Thiếu thông tin ô ngày cần xóa' });
        }

        const db = readDatabase();
        if (!db.deletedItemIds) db.deletedItemIds = [];

        const mObj = db.ordersData?.[monthKey]?.[member];
        if (mObj) {
          if (mObj.items && mObj.items[dayNum]) {
            mObj.items[dayNum].forEach(it => {
              if (it.id && !db.deletedItemIds.includes(it.id)) {
                db.deletedItemIds.push(it.id);
              }
            });
            delete mObj.items[dayNum];
          }
          if (mObj.days && mObj.days[dayNum] !== undefined) {
            delete mObj.days[dayNum];
          }
        }

        saveDatabase(db, true);
        return sendJson(res, 200, { success: true, dataVersion, deletedItemIds: db.deletedItemIds });
      } catch (err) {
        return sendJson(res, 500, { success: false, error: err.message });
      }
    });
    return;
  }

  // --- 6.4. API: XÓA TOÀN BỘ ĐƠN CỦA 1 NGÀY (POST /api/order/clear_day) ---
  if (pathname === '/api/order/clear_day' && method === 'POST') {
    if (!isAdminAuthenticated(req)) {
      return sendJson(res, 401, { success: false, error: 'Chưa đăng nhập quyền Admin. Vui lòng mở /admin để đăng nhập!' });
    }
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const { monthKey, dayNum } = payload;
        if (!monthKey || !dayNum) {
          return sendJson(res, 400, { success: false, error: 'Thiếu thông tin ngày cần xóa' });
        }

        const db = readDatabase();
        if (!db.deletedItemIds) db.deletedItemIds = [];

        if (db.ordersData && db.ordersData[monthKey]) {
          Object.keys(db.ordersData[monthKey]).forEach(member => {
            const mObj = db.ordersData[monthKey][member];
            if (mObj.items && mObj.items[dayNum]) {
              mObj.items[dayNum].forEach(it => {
                if (it.id && !db.deletedItemIds.includes(it.id)) {
                  db.deletedItemIds.push(it.id);
                }
              });
              delete mObj.items[dayNum];
            }
            if (mObj.days && mObj.days[dayNum]) {
              delete mObj.days[dayNum];
            }
          });
        }

        saveDatabase(db, true);
        console.log(`[XÓA NGÀY THÀNH CÔNG] Đã xóa tất cả đơn ngày ${dayNum}/${monthKey}`);
        return sendJson(res, 200, { success: true, dayNum, monthKey, dataVersion, deletedItemIds: db.deletedItemIds });
      } catch (err) {
        return sendJson(res, 500, { success: false, error: err.message });
      }
    });
    return;
  }

  // --- 7. API: APP CHÍNH LƯU TOÀN BỘ STATE (POST /api/save_all) ---
  if (pathname === '/api/save_all' && method === 'POST') {
    if (!isAdminAuthenticated(req)) {
      return sendJson(res, 401, { success: false, error: 'Chưa đăng nhập quyền Admin. Vui lòng mở /admin để đăng nhập!' });
    }
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const db = readDatabase();

        if (payload.members) {
          db.members = Array.from(new Set([...(db.members || []), ...payload.members])).filter(m => m !== 'K.Ngân');
        }
        if (payload.memberAliases && typeof payload.memberAliases === 'object') {
          db.memberAliases = Object.assign({}, db.memberAliases || {}, payload.memberAliases);
        }
        if (payload.menu) {
          const cleanMenu = [];
          const sodaItems = [
            { id: 'gk_18', name: 'Soda Bạc Hà', category: 'YAOURT', price: 20000 },
            { id: 'gk_18_dao', name: 'Soda Đào', category: 'YAOURT', price: 20000 },
            { id: 'gk_18_vietquat', name: 'Soda Việt Quất', category: 'YAOURT', price: 20000 },
            { id: 'gk_18_blue', name: 'Soda Blue', category: 'YAOURT', price: 20000 }
          ];
          payload.menu.forEach(m => {
            if (m.name && m.name.includes('Soda Đào (Việt Quất')) {
              sodaItems.forEach(s => cleanMenu.push(s));
            } else {
              cleanMenu.push(m);
            }
          });
          if (!cleanMenu.some(m => m.name === 'Soda Bạc Hà')) {
            sodaItems.forEach(s => {
              if (!cleanMenu.some(m => m.name === s.name)) cleanMenu.push(s);
            });
          }
          const requiredMenuAdditions = [
            { id: 'gk_25', name: 'Vú Sữa Dừa Dầm', category: 'YAOURT', price: 25000 },
            { id: 'tea_21', name: 'Trà Nho', category: 'TEA', price: 25000 },
            { id: 'gk_26', name: 'Sâm Dứa Sữa', category: 'YAOURT', price: 25000 },
            { id: 'tea_22', name: 'Trà Lựu Đỏ', category: 'TEA', price: 25000 },
            { id: 'cf_16', name: 'Cafe Sữa Lon 500ml', category: 'CAFE', price: 22000 },
            { id: 'cf_17', name: 'Cafe Sữa Lon 700ml', category: 'CAFE', price: 28000 }
          ];
          requiredMenuAdditions.forEach(item => {
            if (!cleanMenu.some(m => m.name && m.name.toLowerCase() === item.name.toLowerCase())) {
              cleanMenu.push(item);
            }
          });
          db.menu = cleanMenu;
        }
        if (payload.toppings) db.toppings = payload.toppings;
        if (payload.favorites) db.favorites = Object.assign({}, db.favorites, payload.favorites);
        if (payload.deletedItemIds && Array.isArray(payload.deletedItemIds)) {
          db.deletedItemIds = Array.from(new Set([...(db.deletedItemIds || []), ...payload.deletedItemIds]));
        }
        if (payload.ordersData) {
          // SAFE DEEP MERGE - Chống ghi đè mất ngày cũ nhưng tôn trọng các món đã chọn xóa và cập nhật món
          db.ordersData = mergeOrdersData(db.ordersData, payload.ordersData, db.deletedItemIds);
        }
        if (payload.config) db.config = payload.config;
        if (payload.salaryCyclesPaid) db.salaryCyclesPaid = Object.assign({}, db.salaryCyclesPaid, payload.salaryCyclesPaid);

        saveDatabase(db);
        return sendJson(res, 200, { success: true, dataVersion, deletedItemIds: db.deletedItemIds });
      } catch (err) {
        return sendJson(res, 500, { success: false, error: err.message });
      }
    });
    return;
  }

  // --- 8. API: ĐÁNH DẤU ĐÃ CHUYỂN KHOẢN / ĐÃ THANH TOÁN (POST /api/mark_paid) ---
  if (pathname === '/api/mark_paid' && method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const member = (payload.member || '').trim();
        const paid = payload.paid !== undefined ? !!payload.paid : true;
        const cycleKey = payload.cycleKey || '2026-12';
        if (!member) {
          return sendJson(res, 400, { success: false, error: 'Thiếu tên thành viên' });
        }

        const db = readDatabase();
        if (!db.salaryCyclesPaid) db.salaryCyclesPaid = {};
        if (!db.salaryCyclesPaid[cycleKey]) db.salaryCyclesPaid[cycleKey] = {};
        db.salaryCyclesPaid[cycleKey][member] = paid;

        saveDatabase(db, true);
        console.log(`[THANH TOÁN] ${member} -> ${paid ? 'ĐÃ CHUYỂN KHOẢN' : 'CHƯA THANH TOÁN'} (Kỳ ${cycleKey})`);
        return sendJson(res, 200, {
          success: true,
          member,
          paid,
          cycleKey,
          salaryCyclesPaid: db.salaryCyclesPaid,
          dataVersion
        });
      } catch (err) {
        return sendJson(res, 500, { success: false, error: err.message });
      }
    });
    return;
  }

  // --- 9. API: WEBHOOK TỰ ĐỘNG GẠCH NỢ KHI NHẬN CHUYỂN KHOẢN (POST /api/bank_webhook) ---
  if (pathname === '/api/bank_webhook' && method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const db = readDatabase();
        if (!db.salaryCyclesPaid) db.salaryCyclesPaid = {};
        if (!db.salaryCyclesPaid['2026-12']) db.salaryCyclesPaid['2026-12'] = {};

        const norm = (s) => String(s || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/đ/g, 'd')
          .replace(/Đ/g, 'd')
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

        // Hỗ trợ cả mảng giao dịch (Casso) hoặc 1 giao dịch (SePay / SMS text)
        const txList = Array.isArray(payload.data)
          ? payload.data
          : [payload];

        const matchedMembers = [];
        const members = db.members || [];
        const aliases = db.memberAliases || {};

        // Sort members by name length descending so "Ngân Mập", "Ngân Nui", "Ngân GD", "Trúc xink" match before shorter names
        const sortedMembers = [...members].sort((a, b) => b.length - a.length);

        txList.forEach(tx => {
          const rawText = [
            tx.content,
            tx.description,
            tx.transferContent,
            tx.addInfo,
            tx.text
          ].filter(Boolean).join(' ');
          const textNorm = norm(rawText);
          const textCompact = textNorm.replace(/\s+/g, '');
          if (!textNorm) return;

          for (const m of sortedMembers) {
            const mNorm = norm(m);
            const mCompact = mNorm.replace(/\s+/g, '');
            const mAliases = (aliases[m] || []).map(a => norm(a));
            const matchedByName = (mNorm && (textNorm.includes('coba ' + mNorm) || textNorm.includes('tien nuoc ' + mNorm) || textCompact.includes('coba' + mCompact) || textCompact.includes('tiennuoc' + mCompact) || textNorm.includes(mNorm)));
            const matchedByAlias = mAliases.some(a => a && a.length >= 2 && (textNorm.includes('coba ' + a) || textNorm.includes('tien nuoc ' + a)));

            if (matchedByName || matchedByAlias) {
              db.salaryCyclesPaid['2026-12'][m] = true;
              if (!matchedMembers.includes(m)) matchedMembers.push(m);
            }
          }
        });

        if (matchedMembers.length > 0) {
          saveDatabase(db, true);
          console.log(`[AUTO BANK WEBHOOK] Tự động gạch nợ thành công cho: ${matchedMembers.join(', ')}`);
        }

        return sendJson(res, 200, {
          success: true,
          matchedMembers,
          salaryCyclesPaid: db.salaryCyclesPaid,
          dataVersion
        });
      } catch (err) {
        return sendJson(res, 500, { success: false, error: err.message });
      }
    });
    return;
  }

  // 404 cho các route khác
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Không tìm thấy trang yêu cầu (404 Not Found)');
});

// Khởi chạy server (hỗ trợ cả LAN nội bộ Windows và cPanel Passenger/LiteSpeed)
const PORT = process.env.PORT || DEFAULT_PORT;
const isPassenger = typeof PhusionPassenger !== 'undefined' || !!process.env.PASSENGER_APP_ENV || !!process.env.LSNODE_SOCKET;

function onServerReady() {
  const localIp = getLocalIpAddress();
  console.log('\n================================================================');
  console.log('       CÔ BA CAFE & TRÀ SỮA - HỆ THỐNG ĐẶT NƯỚC CÔNG TY        ');
  console.log('================================================================');
  console.log(`[+] MÁY CHỦ ĐANG CHẠY TẠI CỔNG     : ${PORT}`);
  console.log(`[+] CHẾ ĐỘ BẢO VỆ /ADMIN           : ${ADMIN_PASSWORD ? 'BẬT (Mật khẩu)' : 'TẮT (LAN nội bộ)'}`);
  console.log('');
  console.log(`👉 [1] LINK CHO MỌI NGƯỜI ĐẶT NƯỚC (Gửi qua Zalo công ty):`);
  console.log(`       http://${localIp}:${PORT}/`);
  console.log(`       (Bất kỳ ai kết nối chung Wi-Fi đều mở được trên ĐT/Máy tính)`);
  console.log('');
  console.log(`👉 [2] LINK APP CHÍNH CỦA BẠN (Gom Đơn & Sổ Nợ Cuối Tháng):`);
  console.log(`       http://localhost:${PORT}/admin`);
  console.log(`       hoặc: http://${localIp}:${PORT}/admin`);
  console.log('================================================================\n');
}

if (isPassenger) {
  server.listen(PORT, onServerReady);
} else {
  server.listen(PORT, '0.0.0.0', onServerReady);
}

// Xử lý khi lỗi cổng bị chiếm
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && !isPassenger && !process.env.PORT) {
    console.warn(`Cổng ${PORT} đang bận, thử chạy với cổng ${Number(PORT) + 1}...`);
    server.listen(Number(PORT) + 1, '0.0.0.0');
  } else {
    console.error('Lỗi khởi động máy chủ:', err);
  }
});
