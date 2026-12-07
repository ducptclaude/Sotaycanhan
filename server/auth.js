/* TÀI KHOẢN của Sổ Cá Nhân – NHIỀU TÀI KHOẢN GIA ĐÌNH (bản 1.18): ID / SĐT + mật khẩu, sinh trắc thiết bị (vân tay, Face ID, Windows Hello).
   - Chưa có tài khoản nào: dữ liệu mở bằng SYNC_TOKEN như cũ. Tài khoản ĐẦU TIÊN (chủ – quản trị viên) tạo bằng SYNC_TOKEN.
   - Thành viên khác: đăng ký bằng MÃ MỜI do quản trị viên tạo (dùng 1 lần, có hạn). Mỗi tài khoản một kho dữ liệu RIÊNG
     (server/sync-core.js) – phiên của ai chỉ mở được dữ liệu của người đó.
   - Quên mật khẩu: MÃ KHÔI PHỤC riêng của từng người (cấp khi tạo tài khoản, đổi được); quản trị viên còn dùng được BACKUP_TOKEN / SYNC_TOKEN
     và đặt lại mật khẩu cho thành viên (không xem được nội dung sổ của thành viên).
   - Mật khẩu băm scrypt; chỉ lưu mã băm của phiên & mã khôi phục / mã mời; sai nhiều lần → khoá tạm theo IP và theo tài khoản.
   - ID, SĐT là thông tin riêng: không trả ra ở đường dẫn công khai.
   Lưu trữ: khoá 'auth-v2' = { users: { uid: tài khoản }, invites: { băm mã: lời mời } }. Lần đầu chạy tự chuyển tài khoản chủ cũ ('auth')
   thành quản trị viên, giữ kho dữ liệu 'sync-db' (không di chuyển dữ liệu). Khoá 'auth' cũ được giữ nguyên để quay lại bản cũ nếu cần. */
const crypto = require('crypto');
const WA = require('@simplewebauthn/server');

const SESSION_DAYS = 180, MAX_SESSIONS = 30;
// AAGUID (mã loại bộ xác thực, nằm trong dữ liệu đăng ký WebAuthn) → nhận diện nơi giữ khoá.
// synced: trình quản lý passkey ĐỒNG BỘ đám mây → chặn thêm một lớp (ngoài cờ sao lưu BE/BS).
const AAGUID = {
  '08987058-cadc-4b81-b6e1-30de50dcbe96': { name: 'Windows Hello', synced: false }, '9ddd1817-af5a-4672-a2b9-3e3dd95000a9': { name: 'Windows Hello', synced: false },
  '6028b017-b1d4-4c02-b4b3-afcdafc96bb2': { name: 'Windows Hello', synced: false }, 'adce0002-35bc-c60a-648b-0b25f1f05503': { name: 'Chrome trên Mac (Touch ID)', synced: false },
  'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4': { name: 'Google Password Manager', synced: true }, 'fbfc3007-154e-4ecc-8c0b-6e020557d7bd': { name: 'iCloud Keychain', synced: true },
  'dd4ec289-e01d-41c9-bb89-70fa845d4bf2': { name: 'iCloud Keychain (quản lý)', synced: true }, 'bada5566-a7aa-401f-bd96-45619a55120d': { name: '1Password', synced: true },
  'd548826e-79b4-db40-a3d8-11116f7e8349': { name: 'Bitwarden', synced: true }, '531126d6-e717-415c-9320-3d9aa6981239': { name: 'Dashlane', synced: true },
};
const aaguidInfo = g => AAGUID[String(g || '').toLowerCase()] || null;
// Xác thực lại cho thao tác nhạy cảm (như app ngân hàng yêu cầu sinh trắc khi chuyển khoản lớn): hiệu lực STEPUP_SEC giây (mặc định 5 phút)
const STEP_MS = Number(process.env.STEPUP_SEC || 300) * 1000;
const b64u = b => Buffer.from(b).toString('base64url');
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const scrypt = (pw, salt) => new Promise((res, rej) => crypto.scrypt(String(pw).normalize('NFKC'), salt, 64, { N: 32768, r: 8, p: 1, maxmem: 96 * 1024 * 1024 }, (e, k) => e ? rej(e) : res(k)));
const normId = s => String(s || '').trim().toLowerCase();
function normPhone(s) {
  let p = String(s || '').replace(/[^\d+]/g, '');
  if (p.startsWith('+84')) p = '0' + p.slice(3); else if (p.startsWith('84') && p.length === 11) p = '0' + p.slice(2);
  return p.replace(/\D/g, '');
}
const validId = id => /^[a-z0-9][a-z0-9._-]{2,31}$/.test(id);
const validPhone = p => /^0\d{9,10}$/.test(p);
const normName = v => String(v || '').replace(/[<>"`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40); // Họ tên hiển thị (câu chào màn đăng nhập)

// Mã khôi phục / mã mời: chữ in hoa + số, bỏ ký tự dễ nhầm (0/O, 1/I/L)
const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const randCode = n => { const b = crypto.randomBytes(n); let o = ''; for (let i = 0; i < n; i++) o += ABC[b[i] % ABC.length]; return o; };
const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const groups = (c, k) => c.match(new RegExp('.{1,' + k + '}', 'g')).join('-');
const recHash = c => sha('scn-rec:' + normCode(c));
const invHash = c => sha('scn-inv:' + normCode(c).replace(/^MOI/, '')); // mã phát ra có tiền tố "MOI-" (bảng chữ không có O nên không nhầm với mã gốc)

function createAuth({ store, bio, challenges, syncToken = process.env.SYNC_TOKEN || '', recoveryToken = process.env.BACKUP_TOKEN || '', rpName = process.env.RP_NAME || 'Sổ Cá Nhân' }) {
  // Quên mật khẩu của QUẢN TRỊ VIÊN: có BACKUP_TOKEN → CHỈ nhận mã này; chưa đặt → dùng SYNC_TOKEN như cũ (ngoài mã khôi phục riêng)
  const resetSecret = recoveryToken || syncToken, resetVar = recoveryToken ? 'BACKUP_TOKEN' : 'SYNC_TOKEN';
  // Chính sách sinh trắc (bản 1.12): chấp nhận khoá đồng bộ nhưng BẮT BUỘC GẮN MÁY (mã gắn máy bí mật, máy chủ giữ SHA-256).
  const ALLOW_SYNCED = process.env.BIO_DEVICE_ONLY !== '1';
  const bindH = v => crypto.createHash('sha256').update(String(v || '')).digest('base64url');
  const validBind = v => /^[A-Za-z0-9_-]{43}$/.test(String(v || ''));
  const BIND = process.env.BIO_BIND !== '0';
  const bindOk = (pk, v) => !BIND ? true : pk.bindHash ? validBind(v) && eq(bindH(v), pk.bindHash) : !(pk.deviceType === 'multiDevice' || pk.backedUp);

  // ===== CSDL TÀI KHOẢN =====
  let A = null; try { A = JSON.parse(store.get('auth-v2')); } catch (e) { }
  const saveA = () => store.set('auth-v2', JSON.stringify(A));
  if (!A || typeof A !== 'object' || !A.users) {
    A = { users: {}, invites: {} };
    let old = null; try { old = JSON.parse(store.get('auth')); } catch (e) { }
    if (old && old.id) { // chuyển tài khoản chủ (bản ≤ 1.17) → quản trị viên, giữ kho 'sync-db'
      if ((old.passkeys || []).length) old.passkeys.forEach(p => bio.put({ ...p, device: p.device || '', deviceType: 'unknown', backedUp: false }));
      delete old.passkeys;
      const uid = old.uid || b64u(crypto.randomBytes(16));
      A.users[uid] = { ...old, uid, role: 'admin', dataKey: 'sync-db', locked: false };
      console.log('Tài khoản: đã chuyển tài khoản chủ "' + old.id + '" thành quản trị viên (nhiều tài khoản).');
    }
    saveA();
  }
  A.invites = A.invites || {};
  for (const u of Object.values(A.users)) { u.sessions = u.sessions || {}; if (!u.dataKey) u.dataKey = u.role === 'admin' ? 'sync-db' : 'sync-db:' + u.uid; }
  const ownerUid = () => { const ad = Object.values(A.users).filter(u => u.role === 'admin').sort((a, b) => (a.created || 0) - (b.created || 0)); return ad.length ? ad[0].uid : ''; };
  // Khoá sinh trắc cũ chưa gắn tài khoản (user handle trống) → thuộc quản trị viên
  if (ownerUid()) for (const p of bio.all()) if (!p.userHandle) bio.update(p.id, { userHandle: ownerUid() });
  const hasUsers = () => Object.keys(A.users).length > 0;
  const findLogin = l => { const s = String(l || '').trim(), id = normId(s), ph = normPhone(s); return Object.values(A.users).find(u => u.id === id || (u.phone && ph && u.phone === ph)) || null; };
  const idTaken = (id, except) => Object.values(A.users).some(u => u.uid !== except && u.id === id);
  const phoneTaken = (ph, except) => !!ph && Object.values(A.users).some(u => u.uid !== except && u.phone === ph);
  const myBio = uid => bio.all().filter(p => p.userHandle === uid);
  const pwOk = async (u, pw) => eq((await scrypt(pw || '', Buffer.from(u.pw.salt, 'base64'))).toString('base64'), u.pw.hash);
  const newPw = async pw => { const salt = crypto.randomBytes(16); return { salt: salt.toString('base64'), hash: (await scrypt(pw, salt)).toString('base64') }; };
  const DUMMY = { pw: { salt: crypto.randomBytes(16).toString('base64'), hash: '' } }; // băm giả khi không thấy tài khoản: không lộ ID đúng/sai qua thời gian
  const newRecovery = u => { const c = randCode(24); u.recovery = recHash(c); u.recoveryAt = Date.now(); return groups(c, 4); };

  let onRevoke = () => { };
  let hooks = { usage: () => ({}), onDeleteUser: () => { } };

  // ---- Chống dò mật khẩu: theo IP, theo tài khoản, toàn hệ thống ----
  const fails = new Map(); // ip → { n, until }
  const acctF = new Map(); // uid → { t: [thời điểm sai], until, locks }
  let globalFails = [];
  const ipOf = req => { const x = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean); return x.length ? x[x.length - 1] : String(req.socket.remoteAddress || ''); };
  function blocked(req) {
    const f = fails.get(ipOf(req)), now = Date.now(); globalFails = globalFails.filter(t => now - t < 3600e3);
    if (f && f.until > now) return Math.ceil((f.until - now) / 60000);
    if (globalFails.length > 100) return 10;
    return 0;
  }
  const acctBlocked = uid => { const a = acctF.get(uid); return a && a.until > Date.now() ? Math.ceil((a.until - Date.now()) / 60000) : 0; };
  function failed(req, uid) {
    const ip = ipOf(req), f = fails.get(ip) || { n: 0, until: 0 }; f.n++; globalFails.push(Date.now());
    if (f.n >= 5) f.until = Date.now() + 15 * 60000 * Math.pow(2, Math.min(f.n - 5, 4)); // 15, 30, 60… phút
    fails.set(ip, f);
    if (uid) { const a = acctF.get(uid) || { t: [], until: 0, locks: 0 }; a.t = a.t.filter(x => Date.now() - x < 15 * 60000); a.t.push(Date.now());
      if (a.t.length >= 10) { a.locks++; a.until = Date.now() + 15 * 60000 * Math.pow(2, Math.min(a.locks - 1, 4)); a.t = []; } acctF.set(uid, a); } // 10 lần sai / 15 phút (mọi IP) → khoá mật khẩu tài khoản đó
  }
  const succeeded = (req, uid) => { fails.delete(ipOf(req)); if (uid) { const a = acctF.get(uid); if (a) a.t = []; } };

  // ---- Phiên đăng nhập (chỉ lưu mã băm) ----
  const SIDX = new Map(); // băm mã phiên → uid
  const reindex = () => { SIDX.clear(); for (const u of Object.values(A.users)) for (const k of Object.keys(u.sessions || {})) SIDX.set(k, u.uid); };
  reindex();
  function newSession(req, q, via, u) {
    const token = b64u(crypto.randomBytes(32)), sid = b64u(crypto.randomBytes(6)), now = Date.now(), k = sha(token);
    u.sessions[k] = { sid, device: String(q.device || '').slice(0, 64), name: String(q.name || '').slice(0, 40), via, created: now, seen: now, stepUp: now };
    SIDX.set(k, u.uid);
    Object.entries(u.sessions).sort((a, b) => b[1].seen - a[1].seen).slice(MAX_SESSIONS).forEach(([x]) => { delete u.sessions[x]; SIDX.delete(x); });
    saveA(); return token;
  }
  function sessionOf(header) {
    if (!/^Bearer /.test(header || '')) return null;
    const k = sha(String(header).slice(7)), uid = SIDX.get(k), u = uid && A.users[uid], s = u && u.sessions[k];
    if (!s) return null;
    if (u.locked) return null;
    if (Date.now() - s.seen > SESSION_DAYS * 864e5) { delete u.sessions[k]; SIDX.delete(k); saveA(); return null; }
    if (Date.now() - s.seen > 600e3) { s.seen = Date.now(); saveA(); }
    return { key: k, uid, ...s };
  }
  const dropSessions = (u, keepKey) => { for (const k of Object.keys(u.sessions)) if (k !== keepKey) { delete u.sessions[k]; SIDX.delete(k); } };
  // Dùng cho mọi đường dẫn dữ liệu (/sync, /events, /push, /admin…): trả uid của tài khoản (hoặc '_' = chưa có tài khoản, mở bằng SYNC_TOKEN)
  function check(header) {
    if (!hasUsers()) return !!syncToken && eq(String(header || ''), 'Bearer ' + syncToken) ? '_' : null;
    const s = sessionOf(header); return s ? s.uid : null;
  }
  const info = () => ({ setup: hasUsers(), passkeys: hasUsers() ? bio.count() : 0, reset: resetVar, register: hasUsers(), multi: true });
  const markStep = s => { const u = s && A.users[s.uid]; if (u && u.sessions[s.key]) { u.sessions[s.key].stepUp = Date.now(); saveA(); } };
  const stepFresh = s => { const u = s && A.users[s.uid]; return !!(u && u.sessions[s.key] && Date.now() - (u.sessions[s.key].stepUp || 0) < STEP_MS); };
  function stepUpOk(header) { if (!hasUsers()) return true; return stepFresh(sessionOf(header)); }

  // ---- WebAuthn ----
  function rp(req) {
    const pub = process.env.RAILWAY_PUBLIC_DOMAIN || '';
    if (process.env.RP_ID || pub) { const id = process.env.RP_ID || pub; return { rpID: id, origin: process.env.RP_ORIGIN || process.env.ORIGIN || 'https://' + id }; }
    const host = String(req.headers.host || 'localhost').trim(), local = /^(localhost|127\.)/.test(host);
    return { rpID: host.replace(/:\d+$/, ''), origin: (local ? 'http' : 'https') + '://' + host };
  }
  const chal = challenges || (() => { const m = new Map(); return { put: async (id, r) => { m.set(id, { ...r, exp: Date.now() + 300000 }); }, take: async id => { const v = m.get(id); m.delete(id); return v || null; } }; })();
  async function newFlow(type, challenge, sid) { const id = b64u(crypto.randomBytes(16)); await chal.put(id, { type, challenge, sid: sid || '' }); return id; }
  async function takeFlow(id, type, sid) { const f = await chal.take(String(id || '')); return f && f.type === type && f.exp > Date.now() && (f.sid || '') === (sid || '') ? f : null; }
  const me = s => { const u = A.users[s.uid]; return { uid: u.uid, id: u.id, phone: u.phone || '', fullName: u.fullName || '', avatar: u.avatar || '', created: u.created, role: u.role || 'member', recovery: !!u.recovery, recoveryAt: u.recoveryAt || 0,
    passkeys: myBio(u.uid).map(p => ({ id: p.id.slice(0, 10), cid: p.id, name: p.name, created: p.created, used: p.used || 0, deviceType: p.deviceType, bound: !!p.bindHash, mine: !!(s && p.device === s.device), provider: (aaguidInfo(p.aaguid) || {}).name || '' })),
    stepUpLeft: u.sessions[s.key] ? Math.max(0, Math.round((STEP_MS - (Date.now() - (u.sessions[s.key].stepUp || 0))) / 1000)) : 0,
    bioDb: bio.kind, bioPolicy: ALLOW_SYNCED ? (BIND ? 'synced-bound' : 'synced') : 'device-only',
    sessions: Object.values(u.sessions).sort((a, b) => b.seen - a.seen).map(x => ({ sid: x.sid, name: x.name, via: x.via, created: x.created, seen: x.seen, current: x.sid === s.sid, device: x.device })) }; };
  // Trang quản trị: chỉ thông tin tài khoản & dung lượng – KHÔNG có nội dung sổ
  const memberRow = u => ({ uid: u.uid, id: u.id, fullName: u.fullName || '', phone: u.phone || '', role: u.role || 'member', locked: !!u.locked, created: u.created || 0,
    seen: Math.max(0, ...Object.values(u.sessions || {}).map(x => x.seen || 0)), devices: Object.keys(u.sessions || {}).length, passkeys: myBio(u.uid).length, recovery: !!u.recovery, ...(hooks.usage(u.uid) || {}) });
  const inviteRows = () => { const now = Date.now(); for (const [k, v] of Object.entries(A.invites)) if (v.exp < now) delete A.invites[k]; return Object.values(A.invites).map(v => ({ id: v.id, note: v.note, created: v.created, exp: v.exp, hint: v.hint })); };
  function removeUser(u) {
    dropSessions(u); bio.removeWhere(p => p.userHandle === u.uid); delete A.users[u.uid]; saveA();
    onRevoke('user', '', u.uid, true); try { hooks.onDeleteUser(u.uid); } catch (e) { console.error('xoá tài khoản:', e.message); }
  }

  function handle(req, res, sync) {
    const url = req.url.split('?')[0].replace('/auth/passkey/', '/auth/bio/');
    if (!url.startsWith('/auth/')) return false;
    const send = (c, o) => sync.send(res, c, o);
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return true; }
    if (url === '/auth/status' && req.method === 'GET') { send(200, info()); return true; }
    if (req.method !== 'POST' && url !== '/auth/me' && url !== '/auth/bio/credentials') { send(405, { error: 'method not allowed' }); return true; }
    const needSession = url.startsWith('/auth/admin/') || ['/auth/stepup', '/auth/me', '/auth/bio/credentials', '/auth/bio/rename', '/auth/bio/register-options', '/auth/bio/register', '/auth/bio/delete', '/auth/profile', '/auth/avatar', '/auth/password', '/auth/logout', '/auth/revoke', '/auth/recovery', '/auth/account/delete'].includes(url);
    const s = needSession || url.startsWith('/auth/bio/unlock') ? sessionOf(req.headers.authorization) : null;
    if (needSession && !s) { send(401, { error: hasUsers() ? 'Phiên đăng nhập đã hết hạn – hãy đăng nhập lại' : 'Chưa tạo tài khoản' }); return true; }
    const u = s ? A.users[s.uid] : null;
    if (url === '/auth/me') { send(200, me(s)); return true; }
    if (url === '/auth/bio/credentials') { send(200, { passkeys: me(s).passkeys }); return true; }
    if (url.startsWith('/auth/admin/') && u.role !== 'admin') { send(403, { error: 'Chỉ quản trị viên được dùng chức năng này' }); return true; }
    const isLogin = ['/auth/login', '/auth/reset', '/auth/setup', '/auth/register', '/auth/bio/login', '/auth/bio/unlock', '/auth/password', '/auth/profile', '/auth/stepup', '/auth/account/delete'].includes(url);
    // Thao tác nhạy cảm → phải vừa xác thực lại (sinh trắc hoặc mật khẩu) trong STEPUP_SEC
    if (['/auth/bio/register-options', '/auth/bio/delete', '/auth/revoke', '/auth/recovery', '/auth/admin/reset-password', '/auth/admin/delete'].includes(url) && !stepFresh(s)) { send(403, { error: 'Cần xác thực lại bằng vân tay / Face ID hoặc mật khẩu', code: 'stepup' }); return true; }
    if (isLogin) { const m = blocked(req); if (m) { send(429, { error: `Sai quá nhiều lần – thử lại sau ${m} phút` }); return true; } }

    sync.readJson(req, res, async q => {
      try {
        // ===== TẠO TÀI KHOẢN =====
        if (url === '/auth/setup' || url === '/auth/register') {
          const first = url === '/auth/setup';
          let inv = null;
          if (first) {
            if (hasUsers()) return send(409, { error: 'Tài khoản chủ đã được tạo' });
            if (!syncToken) return send(503, { error: 'Máy chủ chưa đặt SYNC_TOKEN' });
            if (!eq(q.syncToken || '', syncToken)) { failed(req); return send(403, { error: 'Mã SYNC_TOKEN không đúng' }); }
          } else {
            if (!hasUsers()) return send(409, { error: 'Hệ thống chưa có tài khoản chủ' });
            inv = A.invites[invHash(q.invite)];
            if (!inv || inv.exp < Date.now()) { failed(req); return send(403, { error: 'Mã mời không đúng hoặc đã hết hạn – xin mã mới từ quản trị viên' }); }
          }
          const id = normId(q.id), phone = normPhone(q.phone);
          if (!validId(id)) return send(400, { error: 'ID 3–32 ký tự: chữ thường không dấu, số, dấu . _ -' });
          if (q.phone && !validPhone(phone)) return send(400, { error: 'Số điện thoại không hợp lệ (VD 0912345678)' });
          if (idTaken(id)) return send(409, { error: 'ID này đã có người dùng – chọn ID khác' });
          if (phoneTaken(phone)) return send(409, { error: 'Số điện thoại này đã gắn với tài khoản khác' });
          if (String(q.password || '').length < 8) return send(400, { error: 'Mật khẩu tối thiểu 8 ký tự' });
          const uid = b64u(crypto.randomBytes(16));
          const nu = { uid, id, phone, fullName: normName(q.fullName), pw: await newPw(q.password), sessions: {}, created: Date.now(), role: first ? 'admin' : 'member', dataKey: first ? 'sync-db' : 'sync-db:' + uid, locked: false, invitedBy: inv ? inv.by : '' };
          const recovery = newRecovery(nu);
          A.users[uid] = nu; if (inv) delete A.invites[invHash(q.invite)];
          succeeded(req); const token = newSession(req, q, first ? 'setup' : 'register', nu); if (first) onRevoke('all');
          console.log('Tài khoản: tạo ' + (first ? 'quản trị viên' : 'thành viên') + ' "' + id + '"');
          return send(200, { ok: true, token, recovery, account: me(sessionOf('Bearer ' + token)) });
        }
        if (url === '/auth/login' || url === '/auth/reset') {
          if (!hasUsers()) return send(404, { error: 'Chưa tạo tài khoản' });
          if (url === '/auth/reset') {
            const code = String(q.recovery != null ? q.recovery : q.syncToken || '').trim();
            const t = q.login != null && String(q.login).trim() ? findLogin(q.login) : A.users[ownerUid()]; // bản cũ không gửi ID → tài khoản chủ
            const ok = !!t && ((t.recovery && eq(recHash(code), t.recovery)) || (t.role === 'admin' && !!resetSecret && eq(code, resetSecret)));
            if (!ok) { failed(req, t && t.uid); return send(403, { error: 'Mã khôi phục không đúng' }); }
            if (t.locked) return send(403, { error: 'Tài khoản đang bị khoá – liên hệ quản trị viên' });
            if (String(q.password || '').length < 8) return send(400, { error: 'Mật khẩu tối thiểu 8 ký tự' });
            t.pw = await newPw(q.password); dropSessions(t); onRevoke('others', String(q.device || ''), t.uid);
            const recovery = t.recovery && eq(recHash(code), t.recovery) ? newRecovery(t) : undefined; // mã khôi phục dùng 1 lần → cấp mã mới
            succeeded(req, t.uid); const token = newSession(req, q, 'reset', t); saveA();
            return send(200, { ok: true, token, recovery, account: me(sessionOf('Bearer ' + token)) });
          }
          const t = findLogin(q.login);
          if (t) { const m = acctBlocked(t.uid); if (m) return send(429, { error: `Sai quá nhiều lần – thử lại sau ${m} phút` }); }
          const ok = await pwOk(t || DUMMY, q.password) && !!t; // luôn băm – không lộ ID đúng/sai qua thời gian
          if (!ok) { failed(req, t && t.uid); return send(401, { error: 'Sai ID/SĐT hoặc mật khẩu' }); }
          if (t.locked) return send(403, { error: 'Tài khoản đang bị khoá – liên hệ quản trị viên' });
          succeeded(req, t.uid); const token = newSession(req, q, 'password', t);
          return send(200, { ok: true, token, account: me(sessionOf('Bearer ' + token)) });
        }
        // ===== SINH TRẮC THIẾT BỊ =====
        if (url === '/auth/bio/login-options' || url === '/auth/bio/unlock-options') {
          const unlock = url === '/auth/bio/unlock-options';
          if (unlock && !s) return send(401, { error: 'Chưa đăng nhập' });
          const list = unlock ? myBio(s.uid).filter(p => p.device === s.device) : bio.all(); // mở khoá: chỉ khoá của CHÍNH thiết bị & tài khoản này
          if (!hasUsers() || !list.length) return send(404, { error: unlock ? 'Máy này chưa bật vân tay / Face ID' : 'Chưa có thiết bị nào bật vân tay / Face ID' });
          const { rpID } = rp(req);
          const discoverable = !unlock && q.discoverable === true;
          const options = await WA.generateAuthenticationOptions({ rpID, userVerification: 'required', timeout: 60000, allowCredentials: discoverable ? [] : list.map(p => ({ id: p.id, transports: p.transports })) });
          return send(200, { flow: await newFlow(unlock ? 'unlock' : 'login', options.challenge, unlock ? s.sid : ''), options });
        }
        if (url === '/auth/bio/login' || url === '/auth/bio/unlock') {
          const unlock = url === '/auth/bio/unlock';
          if (unlock && !s) return send(401, { error: 'Chưa đăng nhập' });
          const f = await takeFlow(q.flow, unlock ? 'unlock' : 'login', unlock ? s.sid : ''), r = q.response || {}, pk = bio.get(r.id);
          const owner = pk && A.users[pk.userHandle];
          if (!f || !pk || !owner || (unlock && (pk.device !== s.device || pk.userHandle !== s.uid))) { failed(req); return send(400, { error: 'Xác thực không hợp lệ, đã hết hạn hoặc vân tay đã bị xoá khỏi tài khoản' }); }
          const uh = (r.response || {}).userHandle;
          if (uh && uh !== pk.userHandle) { failed(req, owner.uid); return send(400, { error: 'Passkey không thuộc tài khoản này' }); }
          if (!bindOk(pk, q.bind)) { failed(req, owner.uid); return send(403, { error: 'Khoá sinh trắc này được bật trên máy khác (khoá đồng bộ iCloud / Google) – chỉ dùng được trên đúng máy đã bật. Hãy đăng nhập bằng mật khẩu rồi bật vân tay / Face ID cho máy này.', code: 'bind' }); }
          const { rpID, origin } = rp(req);
          const v = await WA.verifyAuthenticationResponse({ response: r, expectedChallenge: f.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
            credential: { id: pk.id, publicKey: Buffer.from(pk.publicKey, 'base64url'), counter: pk.counter || 0, transports: pk.transports } }).catch(e => ({ verified: false, err: e.message }));
          if (!v.verified) { failed(req, owner.uid); return send(401, { error: /counter/i.test(v.err || '') ? 'Phát hiện khoá sinh trắc bị sao chép – đã chặn' : 'Xác thực vân tay / Face ID không thành công' }); }
          const ai = v.authenticationInfo;
          if (!ALLOW_SYNCED && (ai.credentialDeviceType === 'multiDevice' || ai.credentialBackedUp)) {
            bio.update(pk.id, { deviceType: ai.credentialDeviceType, backedUp: ai.credentialBackedUp });
            failed(req, owner.uid); return send(403, { error: 'Khoá sinh trắc của thiết bị này đã bị đồng bộ lên đám mây – theo chính sách an toàn không chấp nhận. Hãy dùng mật khẩu, rồi xoá & bật lại vân tay.' });
          }
          if (owner.locked) return send(403, { error: 'Tài khoản đang bị khoá – liên hệ quản trị viên' });
          bio.update(pk.id, { counter: ai.newCounter, used: Date.now() });
          succeeded(req, owner.uid);
          if (unlock) { markStep(s); return send(200, { ok: true, stepUpSec: STEP_MS / 1000 }); }
          const token = newSession(req, q, 'bio', owner);
          return send(200, { ok: true, token, account: me(sessionOf('Bearer ' + token)) });
        }
        // ---- Các thao tác cần đã đăng nhập (u = tài khoản của phiên) ----
        if (url === '/auth/bio/register-options') {
          const { rpID } = rp(req);
          const options = await WA.generateRegistrationOptions({ rpName, rpID,
            userName: 'so-ca-nhan', userDisplayName: 'Sổ Cá Nhân', userID: Buffer.from(u.uid, 'base64url'), // user handle = uid ngẫu nhiên của tài khoản; KHÔNG cá nhân hoá
            attestationType: 'none', timeout: 60000, preferredAuthenticatorType: 'localDevice', extensions: { credProps: true },
            supportedAlgorithmIDs: [-7, -257, -8],
            excludeCredentials: myBio(u.uid).filter(p => p.device === s.device).map(p => ({ id: p.id, transports: p.transports })),
            authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', requireResidentKey: true, userVerification: 'required' } });
          return send(200, { flow: await newFlow('register', options.challenge, s.sid), options, policy: ALLOW_SYNCED ? (BIND ? 'synced-bound' : 'synced') : 'device-only' });
        }
        if (url === '/auth/bio/register') {
          const f = await takeFlow(q.flow, 'register', s.sid); if (!f) return send(400, { error: 'Yêu cầu đã hết hạn, thử lại' });
          const { rpID, origin } = rp(req);
          const v = await WA.verifyRegistrationResponse({ response: q.response, expectedChallenge: f.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true }).catch(e => ({ verified: false, err: e.message }));
          if (!v.verified) return send(400, { error: 'Không đăng ký được: ' + (v.err || 'xác thực thất bại') });
          const ri = v.registrationInfo, c = ri.credential;
          const prov = aaguidInfo(ri.aaguid);
          if (ALLOW_SYNCED && BIND && !validBind(q.bind)) return send(400, { error: 'Thiếu mã gắn máy – hãy tải lại app (bản mới) rồi bật lại' });
          if (!ALLOW_SYNCED && prov && prov.synced) return send(422, { error: `Khoá được tạo trong ${prov.name} (trình quản lý passkey đồng bộ đám mây) – theo chính sách an toàn không chấp nhận. Máy này hãy mở bằng mật khẩu.`, code: 'synced' });
          if (!ALLOW_SYNCED && (ri.credentialDeviceType === 'multiDevice' || ri.credentialBackedUp))
            return send(422, { error: 'Thiết bị / trình duyệt này chỉ tạo được khoá ĐỒNG BỘ đám mây (passkey iCloud / Google) – theo chính sách an toàn không chấp nhận. Máy này hãy mở bằng mật khẩu.', code: 'synced' });
          const ex = bio.get(c.id); if (ex && ex.userHandle !== u.uid) return send(409, { error: 'Khoá này đã thuộc tài khoản khác' });
          await bio.put({ id: c.id, publicKey: b64u(c.publicKey), counter: c.counter, transports: c.transports || (q.response.response || {}).transports || [], device: s.device, name: String(q.name || 'Thiết bị').slice(0, 40),
            deviceType: ri.credentialDeviceType, backedUp: ri.credentialBackedUp, aaguid: ri.aaguid || '', created: Date.now(), used: 0, bindHash: validBind(q.bind) ? bindH(q.bind) : '', userHandle: u.uid });
          return send(200, { ok: true, deviceType: ri.credentialDeviceType, provider: prov ? prov.name : '', account: me(s) });
        }
        if (url === '/auth/bio/rename') { const id = String(q.id || ''), nm = String(q.name || '').replace(/[<>"`]/g, '').trim().slice(0, 40); const pk = bio.get(id); if (!pk || pk.userHandle !== u.uid || !nm) return send(400, { error: 'Không tìm thấy passkey hoặc tên trống' }); await bio.update(id, { name: nm }); return send(200, { ok: true, account: me(s) }); }
        if (url === '/auth/bio/delete') { const pre = String(q.id || '-'); bio.removeWhere(p => p.userHandle === u.uid && p.id.startsWith(pre)); return send(200, { ok: true, account: me(s) }); }
        if (url === '/auth/avatar') {
          const avatar = q?.avatar;
          if (typeof avatar !== 'string' || avatar.length > 100000 || (avatar && !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(avatar))) return send(400, { error: 'Ảnh đại diện không hợp lệ.' });
          u.avatar = avatar; saveA(); return send(200, { avatar });
        }
        if (url === '/auth/password' || url === '/auth/profile') {
          if (!(await pwOk(u, q.current))) { failed(req, u.uid); return send(401, { error: 'Mật khẩu hiện tại không đúng' }); }
          succeeded(req, u.uid);
          if (url === '/auth/password') {
            if (String(q.password || '').length < 8) return send(400, { error: 'Mật khẩu mới tối thiểu 8 ký tự' });
            u.pw = await newPw(q.password);
            if (q.logoutOthers) { dropSessions(u, s.key); onRevoke('others', s.device, u.uid); }
          } else {
            const id = q.id != null ? normId(q.id) : u.id, phone = q.phone != null ? normPhone(q.phone) : u.phone;
            if (!validId(id)) return send(400, { error: 'ID 3–32 ký tự: chữ thường không dấu, số, dấu . _ -' });
            if (phone && !validPhone(phone)) return send(400, { error: 'Số điện thoại không hợp lệ (VD 0912345678)' });
            if (idTaken(id, u.uid)) return send(409, { error: 'ID này đã có người dùng – chọn ID khác' });
            if (phoneTaken(phone, u.uid)) return send(409, { error: 'Số điện thoại này đã gắn với tài khoản khác' });
            u.id = id; u.phone = phone; if (q.fullName != null) u.fullName = normName(q.fullName);
          }
          markStep(s); saveA(); return send(200, { ok: true, account: me(s) });
        }
        if (url === '/auth/stepup') {
          if (!(await pwOk(u, q.password))) { failed(req, u.uid); return send(401, { error: 'Mật khẩu không đúng' }); }
          succeeded(req, u.uid); markStep(s); return send(200, { ok: true, stepUpSec: STEP_MS / 1000 });
        }
        if (url === '/auth/recovery') { const code = newRecovery(u); saveA(); return send(200, { ok: true, recovery: code, account: me(s) }); }
        if (url === '/auth/logout') { delete u.sessions[s.key]; SIDX.delete(s.key); saveA(); onRevoke('logout', s.device, u.uid); return send(200, { ok: true }); }
        if (url === '/auth/revoke') {
          let n = 0; Object.entries(u.sessions).forEach(([k, x]) => { if ((q.all && k !== s.key) || x.sid === q.sid) { delete u.sessions[k]; SIDX.delete(k); n++; onRevoke('device', x.device, u.uid); } });
          saveA(); return send(200, { ok: true, revoked: n, account: me(s) });
        }
        if (url === '/auth/account/delete') { // thành viên tự xoá tài khoản + toàn bộ dữ liệu trên máy chủ
          if (u.role === 'admin') return send(400, { error: 'Quản trị viên không tự xoá được tài khoản (tài khoản giữ hệ thống). Có thể xoá dữ liệu tài chính trong ⚙️.' });
          if (!(await pwOk(u, q.password))) { failed(req, u.uid); return send(401, { error: 'Mật khẩu không đúng' }); }
          removeUser(u); console.log('Tài khoản: thành viên "' + u.id + '" đã tự xoá tài khoản');
          return send(200, { ok: true });
        }
        // ===== QUẢN TRỊ (chỉ quản trị viên) =====
        if (url === '/auth/admin/users') return send(200, { members: Object.values(A.users).sort((a, b) => (a.created || 0) - (b.created || 0)).map(memberRow), invites: inviteRows(), me: u.uid });
        if (url === '/auth/admin/invite') {
          if (inviteRows().length >= 20) return send(400, { error: 'Đã có 20 mã mời chưa dùng – thu hồi bớt trước' });
          const days = Math.min(30, Math.max(1, Number(q.days) || 7)), code = randCode(10);
          A.invites[invHash(code)] = { id: b64u(crypto.randomBytes(6)), note: normName(q.note), created: Date.now(), exp: Date.now() + days * 864e5, by: u.uid, hint: code.slice(-3) };
          saveA(); return send(200, { ok: true, code: 'MOI-' + groups(code, 5), days, invites: inviteRows() });
        }
        if (url === '/auth/admin/invite-revoke') { for (const [k, v] of Object.entries(A.invites)) if (v.id === q.id) delete A.invites[k]; saveA(); return send(200, { ok: true, invites: inviteRows() }); }
        const t = A.users[String(q.uid || '')];
        if (['/auth/admin/lock', '/auth/admin/reset-password', '/auth/admin/delete'].includes(url)) {
          if (!t) return send(404, { error: 'Không tìm thấy thành viên' });
          if (t.uid === u.uid) return send(400, { error: 'Không thao tác lên chính tài khoản quản trị của mình ở đây' });
        }
        if (url === '/auth/admin/lock') {
          t.locked = !!q.locked; if (t.locked) { dropSessions(t); onRevoke('lock', '', t.uid); } saveA();
          return send(200, { ok: true, member: memberRow(t) });
        }
        if (url === '/auth/admin/reset-password') {
          if (String(q.password || '').length < 8) return send(400, { error: 'Mật khẩu mới tối thiểu 8 ký tự' });
          t.pw = await newPw(q.password); dropSessions(t); onRevoke('user', '', t.uid); saveA();
          return send(200, { ok: true, member: memberRow(t) });
        }
        if (url === '/auth/admin/delete') { removeUser(t); console.log('Tài khoản: quản trị viên đã xoá thành viên "' + t.id + '"'); return send(200, { ok: true }); }
        send(404, { error: 'not found' });
      } catch (e) { console.error('auth:', e); send(500, { error: 'Lỗi máy chủ' }); }
    });
    return true;
  }
  return {
    handle, check, info, stepUpOk, ownerUid, uids: () => Object.keys(A.users),
    roleOf: uid => (A.users[uid] || {}).role || '',
    // Danh bạ kho dữ liệu → người (ghi kèm bản sao lưu để biết kho nào của ai; KHÔNG có mật khẩu / phiên)
    people: () => Object.fromEntries(Object.values(A.users).map(u => [u.dataKey, { id: u.id, fullName: u.fullName || '', role: u.role || 'member' }])),
    dataKeyOf: uid => (A.users[uid] || {}).dataKey || (uid && uid !== '_' ? 'sync-db:' + uid : 'sync-db'),
    setHooks: h => { hooks = { ...hooks, ...h }; },
    // mode: all · device · others · logout · user (mọi thiết bị của 1 tài khoản) · lock (như user nhưng GIỮ khoá sinh trắc)
    setOnRevoke: fn => { onRevoke = (mode, device, uid, deleted) => {
      if (mode === 'device' && device) bio.removeWhere(p => p.device === device && (!uid || p.userHandle === uid));
      else if (mode === 'others') bio.removeWhere(p => p.device !== device && (!uid || p.userHandle === uid));
      else if (mode === 'user' && !deleted) bio.removeWhere(p => p.userHandle === uid);
      fn(mode === 'logout' ? 'device' : mode === 'lock' ? 'user' : mode, device, uid);
    }; }
  };
}
module.exports = { createAuth, normPhone, aaguidInfo, normCode }; // aaguidInfo: dùng cho kiểm thử
