/* Lõi đồng bộ dùng chung cho server.js (gộp app + đồng bộ) và server/sync-server.js (chỉ đồng bộ).
   NHIỀU TÀI KHOẢN (bản 1.18): mỗi tài khoản một kho dữ liệu RIÊNG (khoá lưu trữ 'sync-db' của chủ cũ, 'sync-db:<uid>' của thành viên).
   Mọi yêu cầu được xác định tài khoản từ phiên đăng nhập (check → uid) và CHỈ đọc / ghi kho của tài khoản đó.
   Giao thức (mọi đường dẫn cần Authorization: Bearer <mã phiên> – hoặc SYNC_TOKEN khi chưa tạo tài khoản):
     POST /sync     body: { device, since, epoch, ops: [{ op:'put'|'del', col, id, data, ts }] }
                    trả:  { now, epoch, changes: [{ col, id, data, del, ts }] }  – các bản ghi thay đổi sau "since"
                          hoặc { reset: true, now, epoch } khi dữ liệu máy chủ đã bị xoá/tạo mới
                          → thiết bị đặt since = 0 và gửi lại toàn bộ dữ liệu trên máy.
     GET  /events   luồng SSE: "hello" khi kết nối, "change" ngay khi có dữ liệu mới (chỉ của CHÍNH tài khoản)
     GET  /admin/export   tải toàn bộ dữ liệu của CHÍNH tài khoản
   Xung đột: bản có thời điểm sửa (ts) mới hơn sẽ thắng (last-write-wins). */
const path = require('path'), crypto = require('crypto');
const { createFileStore } = require('./store');

const LEGACY = '_'; // tài khoản ngầm định khi chưa bật tài khoản (mở bằng SYNC_TOKEN) = kho 'sync-db'

function createSync({ file, store, token, allowOrigin = '*', allowNoToken = false, maxBody = 20e6, onChange = null, check = null, dataKeyOf = null }) {
  if (!store) store = createFileStore({ dir: path.dirname(file), files: { 'sync-db': file } });
  const keyOf = uid => (dataKeyOf && uid !== LEGACY && dataKeyOf(uid)) || (uid === LEGACY || !uid ? 'sync-db' : 'sync-db:' + uid);

  // ---- Kho dữ liệu theo tài khoản (nạp khi cần, giữ trong bộ nhớ) ----
  const dbs = new Map(); // khoá lưu trữ → { db, t }
  function open(key) {
    let h = dbs.get(key); if (h) return h;
    let db = null; try { db = JSON.parse(store.get(key)); } catch (e) { }
    if (!db || typeof db !== 'object' || !db.docs) db = { seq: 0, docs: {} };
    let fresh = false; if (!db.epoch) { db.epoch = crypto.randomBytes(8).toString('hex'); fresh = true; } // mã phiên dữ liệu: đổi khi dữ liệu máy chủ được tạo mới
    h = { key, db, t: null }; dbs.set(key, h);
    if (fresh) flushOne(h);
    return h;
  }
  function flushOne(h) { clearTimeout(h.t); h.t = null; if (dbs.get(h.key) === h) store.set(h.key, JSON.stringify(h.db)); }
  const save = h => { clearTimeout(h.t); h.t = setTimeout(() => flushOne(h), 200); };
  const flush = () => { for (const h of dbs.values()) if (h.t) flushOne(h); };
  const dbOf = uid => open(keyOf(uid)).db;
  open(keyOf(LEGACY)); // kho của chủ cũ: luôn có (giữ mã phiên như trước)

  const cors = !allowOrigin ? {} : { 'Access-Control-Allow-Origin': allowOrigin, 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Max-Age': '86400', 'Vary': 'Origin' };
  const send = (res, code, obj, extra) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors, ...(extra || {}) }); res.end(JSON.stringify(obj)); };
  // Trả uid của tài khoản (chuỗi, luôn "truthy") hoặc null
  const uidOf = h => {
    if (check) { const u = check(h); return u ? String(u) : null; } // có tài khoản: phiên đăng nhập (server/auth.js) → uid
    if (!token) return allowNoToken ? LEGACY : null;
    const a = Buffer.from(String(h || '')), b = Buffer.from('Bearer ' + token);
    return a.length === b.length && crypto.timingSafeEqual(a, b) ? LEGACY : null;
  };
  // Kiểm tra quyền chung cho mọi đường dẫn cần mã. Trả uid nếu được phép; nếu không thì đã trả lỗi và trả null.
  function auth(req, res) {
    if (!check && !token && !allowNoToken) { send(res, 503, { error: 'Máy chủ chưa đặt SYNC_TOKEN' }); return null; }
    const uid = uidOf(req.headers.authorization);
    if (!uid) { send(res, 401, { error: check ? 'Chưa đăng nhập hoặc phiên đã hết hạn' : 'unauthorized' }); return null; }
    return uid;
  }
  function readJson(req, res, cb) {
    let body = '', big = false;
    req.on('data', c => { if (big) return; body += c; if (body.length > maxBody) { big = true; send(res, 413, { error: 'Dữ liệu gửi lên quá lớn' }); req.destroy(); } });
    req.on('end', () => { if (big) return; let q; try { q = JSON.parse(body || '{}'); } catch (e) { return send(res, 400, { error: 'bad json' }); } cb(q); });
  }

  // ---- Đồng bộ tức thời: luồng sự kiện (SSE) – mỗi luồng gắn với 1 tài khoản ----
  const streams = new Set();
  const sse = (res, ev, data) => { try { res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); } catch (e) { } };
  function broadcast(ev, data, uid) { for (const s of streams) if (uid == null || s.uid === uid) sse(s.res, ev, data); }
  setInterval(() => { for (const s of streams) { try { s.res.write(': ping\n\n'); } catch (e) { } } }, 25000).unref(); // giữ kết nối qua proxy
  const liveOf = uid => [...streams].filter(s => s.uid === uid).length;

  function handle(req, res) {
    const url = req.url.split('?')[0];
    if (url === '/health' && req.method === 'GET') { const i = info(); send(res, 200, { ok: true, seq: i.seq, docs: i.docs, sync: !!token || allowNoToken || !!check, live: i.live }); return true; }
    if (url !== '/sync' && url !== '/events' && url !== '/admin/export') return false;
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return true; }

    if (url === '/events') {
      if (req.method !== 'GET') { send(res, 405, { error: 'method not allowed' }); return true; }
      const uid = auth(req, res); if (!uid) return true;
      const db = dbOf(uid);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no', ...cors });
      res.write('retry: 3000\n\n');
      const s = { res, uid, device: String((req.headers['x-device'] || '')).slice(0, 64) };
      streams.add(s); sse(res, 'hello', { seq: db.seq, epoch: db.epoch, live: liveOf(uid) });
      const bye = () => streams.delete(s); req.on('close', bye); res.on('error', bye);
      return true;
    }
    if (url === '/admin/export') {
      if (req.method !== 'GET') { send(res, 405, { error: 'method not allowed' }); return true; }
      const uid = auth(req, res); if (!uid) return true;
      flush();
      const name = 'so-ca-nhan-may-chu-' + new Date().toISOString().slice(0, 10) + '.json';
      send(res, 200, snapshot(uid), { 'Content-Disposition': `attachment; filename="${name}"` });
      return true;
    }
    // POST /sync
    if (req.method !== 'POST') { send(res, 405, { error: 'method not allowed' }); return true; }
    const uid = auth(req, res); if (!uid) return true;
    readJson(req, res, q => {
      const h = open(keyOf(uid)), db = h.db;
      const since = Number(q.since) || 0, device = String(q.device || '').slice(0, 64);
      // Thiết bị đang ở phiên dữ liệu khác, hoặc mốc vượt quá máy chủ → máy chủ đã bị xoá/tạo mới
      if ((q.epoch && q.epoch !== db.epoch) || since > db.seq) return send(res, 200, { reset: true, now: 0, epoch: db.epoch });
      const applied = [];
      for (const o of (Array.isArray(q.ops) ? q.ops : [])) {
        if (!o || !o.col || o.id == null) continue;
        const k = o.col + '/' + o.id, cur = db.docs[k], ts = Number(o.ts) || Date.now();
        if (cur && cur.ts > ts) continue; // bản trên máy chủ mới hơn
        if (cur && cur.ts === ts && !!cur.del === (o.op === 'del') && JSON.stringify(cur.data) === JSON.stringify(o.data)) continue; // gửi lại y hệt: bỏ qua
        db.seq++; db.docs[k] = o.op === 'del' ? { col: o.col, id: o.id, del: true, ts, seq: db.seq } : { col: o.col, id: o.id, data: o.data, ts, seq: db.seq };
        applied.push({ op: o.op === 'del' ? 'del' : 'put', col: o.col, id: o.id, ts, isNew: !cur || !!cur.del, data: o.op === 'del' ? null : o.data });
      }
      const changes = Object.values(db.docs).filter(d => d.seq > since).map(({ seq, ...d }) => d);
      if (applied.length) {
        save(h);
        broadcast('change', { seq: db.seq, device, n: applied.length }, uid); // báo các thiết bị CÙNG TÀI KHOẢN đang mở kéo về ngay
        if (onChange) { try { onChange({ uid, device, applied }); } catch (e) { console.error('onChange:', e.message); } }
      }
      send(res, 200, { now: db.seq, epoch: db.epoch, changes });
    });
    return true;
  }
  function snapOf(db) {
    const data = {}; let n = 0;
    for (const d of Object.values(db.docs)) { if (d.del) continue; (data[d.col] = data[d.col] || {})[d.id] = d.data; n++; }
    return { app: 'so-ca-nhan', source: 'server', exportedAt: new Date().toISOString(), epoch: db.epoch, seq: db.seq, count: n, data };
  }
  const snapshot = (uid = LEGACY) => snapOf(dbOf(uid));
  // Sao lưu: TOÀN BỘ các kho (mỗi tài khoản một mục, khoá = khoá lưu trữ). uids: danh sách tài khoản hiện có
  function snapshotAll(uids) {
    const keys = new Set([keyOf(LEGACY), ...(uids || []).map(keyOf), ...(store.keys ? store.keys('sync-db:') : [])]);
    const users = {}; let count = 0, seq = 0;
    for (const k of keys) { const sn = snapOf(open(k).db); users[k] = sn; count += sn.count; seq += sn.seq; }
    return { app: 'so-ca-nhan', source: 'server', multi: true, exportedAt: new Date().toISOString(), count, seq, users };
  }
  // Toàn bộ bản ghi (chưa xoá) của 1 nhóm trong kho của 1 tài khoản – dùng để tính số dư / luỹ kế cho thông báo
  const all = (uid, col) => { const o = {}; for (const d of Object.values(dbOf(uid).docs)) if (d.col === col && !d.del) o[d.id] = d.data; return o; };
  const isLive = d => !!d && [...streams].some(s => s.device === d);
  // Ngắt kênh tức thời (thiết bị bị thu hồi / đăng xuất / đổi mật khẩu / khoá / xoá tài khoản) – thiết bị phải xác thực lại
  // mode: 'all' (mọi luồng) · 'user' (mọi luồng của uid) · 'others' (của uid trừ device) · 'device'
  const dropStreams = (mode, device, uid) => {
    for (const s of [...streams]) {
      const mine = uid == null || s.uid === uid;
      if (mode === 'all' || (mine && (mode === 'user' || (mode === 'device' && s.device === device) || (mode === 'others' && s.device !== device)))) { try { s.res.end(); } catch (e) { } streams.delete(s); }
    }
  };
  // Xoá hẳn kho của 1 tài khoản (xoá tài khoản)
  function removeUser(uid) { const k = keyOf(uid); dropStreams('user', '', uid); const h = dbs.get(k); if (h) clearTimeout(h.t); dbs.delete(k); if (store.del) store.del(k); else store.set(k, ''); }
  // Dung lượng của 1 tài khoản (trang quản trị: KHÔNG trả nội dung)
  function usage(uid) { const db = dbOf(uid); let docs = 0; for (const d of Object.values(db.docs)) if (!d.del) docs++; return { docs, bytes: Buffer.byteLength(JSON.stringify(db.docs)), live: liveOf(uid) }; }
  function info() { let seq = 0, docs = 0; for (const h of dbs.values()) { seq += h.db.seq; docs += Object.keys(h.db.docs).length; } const l = dbs.get(keyOf(LEGACY)); return { seq, docs, epoch: l ? l.db.epoch : '', live: streams.size, stores: dbs.size }; }
  return { all, dropStreams, handle, flush, close: async () => { flush(); await store.flush(); }, store, auth, readJson, send, broadcast, snapshot, snapshotAll, isLive, removeUser, usage, info, LEGACY };
}
module.exports = { createSync, LEGACY };
