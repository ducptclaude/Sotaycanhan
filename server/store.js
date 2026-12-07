/* Kho lưu trữ khoá → chuỗi cho máy chủ Sổ Cá Nhân.
   - Có DATABASE_URL (VD Postgres trên Railway): lưu vào bảng scn_store – bền vững qua mọi lần triển khai lại.
   - Không có: lưu tệp trong thư mục dữ liệu (Volume nếu có; nếu không có Volume thì mất khi triển khai lại).
   Đọc: đồng bộ từ bộ nhớ (đã nạp sẵn khi khởi động). Ghi: gom lại rồi ghi nền; flush() chờ ghi xong. */
const fs = require('fs'), path = require('path'), crypto = require('crypto');

// ---- Mã hoá dữ liệu khi lưu (tuỳ chọn): đặt DATA_KEY (≥ 16 ký tự) → mọi giá trị ghi xuống Postgres / tệp được mã hoá AES-256-GCM.
// Lộ CSDL hoặc tệp dữ liệu cũng không đọc được nội dung. MẤT DATA_KEY = MẤT DỮ LIỆU → cất giữ cẩn thận. Dữ liệu cũ (chưa mã hoá) vẫn đọc được
// và tự được mã hoá ở lần ghi tiếp theo.
const ENC = 'enc1:';
function makeCipher(secret = process.env.DATA_KEY || '') {
  if (!secret) return { on: false, enc: v => v, dec: v => v };
  if (secret.length < 16) throw new Error('DATA_KEY quá ngắn (tối thiểu 16 ký tự)');
  const key = crypto.scryptSync(secret, 'so-ca-nhan:data-key:v1', 32, { N: 16384, r: 8, p: 1 });
  return {
    on: true,
    enc(v) { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv), ct = Buffer.concat([c.update(String(v), 'utf8'), c.final()]); return ENC + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64'); },
    dec(v) {
      if (typeof v !== 'string' || !v.startsWith(ENC)) return v; // dữ liệu cũ chưa mã hoá
      const b = Buffer.from(v.slice(ENC.length), 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); // sai khoá → lỗi (KHÔNG ghi đè dữ liệu)
    }
  };
}

const RAW = ['sinh-trac.json']; // tệp do mô-đun khác tự đọc/ghi (server/bio-db.js) – không thuộc kho này, không mã hoá
function createFileStore({ dir, files = {}, cipher = makeCipher() }) {
  const fileOf = k => files[k] || path.join(dir, encodeURIComponent(k) + '.json');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { }
  if (cipher.on) { // kiểm khoá + mã hoá ngay các tệp cũ còn dạng thường (sai khoá → DỪNG, không coi là trống rồi ghi đè)
    const all = new Set([...Object.values(files), ...(() => { try { return fs.readdirSync(dir).filter(f => f.endsWith('.json') && !RAW.includes(f)).map(f => path.join(dir, f)); } catch (e) { return []; } })()]);
    for (const f of all) {
      let v; try { v = fs.readFileSync(f, 'utf8'); } catch (e) { continue; }
      try { cipher.dec(v); } catch (e) { throw new Error('Không giải mã được tệp "' + path.basename(f) + '" – DATA_KEY sai hoặc đã đổi. Dừng để không ghi đè dữ liệu.'); }
      if (v && !v.startsWith(ENC)) { try { fs.writeFileSync(f + '.tmp', cipher.enc(v)); fs.renameSync(f + '.tmp', f); } catch (e) { console.error('Không mã hoá được', f, e.message); } }
    }
  }
  return {
    kind: 'file', dir,
    encrypted: cipher.on,
    get(k) { let v; try { v = fs.readFileSync(fileOf(k), 'utf8'); } catch (e) { return null; } return cipher.dec(v); },
    set(k, v) { const f = fileOf(k); try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', cipher.enc(v)); fs.renameSync(f + '.tmp', f); } catch (e) { console.error('Không ghi được', f, e.message); } },
    del(k) { try { fs.unlinkSync(fileOf(k)); } catch (e) { } },
    keys(prefix = '') { try { return fs.readdirSync(dir).filter(f => f.endsWith('.json') && !RAW.includes(f)).map(f => decodeURIComponent(f.slice(0, -5))).filter(k => k.startsWith(prefix)); } catch (e) { return []; } },
    async flush() { }, async close() { }
  };
}

async function createPgStore({ url, importFrom = null, cipher = makeCipher() }) {
  const { Pool } = require('pg');
  const ssl = /sslmode=(require|verify)/.test(url) || process.env.PGSSL === '1' ? { rejectUnauthorized: false } : false;
  const pool = new Pool({ connectionString: url, ssl, max: 3, idleTimeoutMillis: 30000 });
  pool.on('error', e => console.error('Postgres:', e.message));
  // Postgres có thể khởi động chậm hơn app (VD Railway triển khai lại cùng lúc) → thử lại ~40 giây
  for (let i = 1; ; i++) {
    try { await pool.query('CREATE TABLE IF NOT EXISTS scn_store (k text PRIMARY KEY, v text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())'); break; }
    catch (e) { if (i >= 12) throw e; console.warn(`Chưa kết nối được Postgres (lần ${i}): ${e.message} – thử lại…`); await new Promise(r => setTimeout(r, Math.min(1000 * i, 5000))); }
  }
  const cache = new Map(), plain = [];
  for (const r of (await pool.query('SELECT k, v FROM scn_store')).rows) {
    try { cache.set(r.k, cipher.dec(r.v)); } catch (e) { throw new Error('Không giải mã được dữ liệu "' + r.k + '" – DATA_KEY sai hoặc đã đổi. Dừng để không ghi đè dữ liệu.'); }
    if (cipher.on && !String(r.v).startsWith(ENC)) plain.push(r.k);
  }
  // Chuyển dữ liệu tệp cũ (nếu có) sang Postgres lần đầu
  if (importFrom) for (const k of Object.keys(importFrom.files || {})) {
    if (cache.has(k)) continue; const v = importFrom.get(k);
    if (v) { await pool.query('INSERT INTO scn_store (k, v) VALUES ($1, $2) ON CONFLICT (k) DO NOTHING', [k, cipher.enc(v)]); cache.set(k, v); console.log('Đã chuyển', k, 'từ tệp sang Postgres'); }
  }
  const dirty = new Set(); let timer = null, chain = Promise.resolve();
  const write = () => {
    timer = null; const keys = [...dirty]; dirty.clear(); if (!keys.length) return chain;
    chain = chain.then(async () => {
      for (const k of keys) {
        try {
          if (!cache.has(k)) await pool.query('DELETE FROM scn_store WHERE k = $1', [k]); // đã xoá (VD xoá tài khoản)
          else await pool.query('INSERT INTO scn_store (k, v, updated_at) VALUES ($1, $2, now()) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = now()', [k, cipher.enc(cache.get(k))]);
        }
        catch (e) { console.error('Ghi Postgres lỗi (' + k + '):', e.message); dirty.add(k); if (!timer) timer = setTimeout(write, 3000); } // thử lại sau
      }
    });
    return chain;
  };
  if (plain.length) { plain.forEach(k => dirty.add(k)); await write(); console.log('DATA_KEY: đã mã hoá', plain.length, 'mục dữ liệu cũ'); }
  return {
    kind: 'postgres', pool, encrypted: cipher.on,
    get(k) { return cache.has(k) ? cache.get(k) : null; },
    set(k, v) { cache.set(k, v); dirty.add(k); if (!timer) timer = setTimeout(write, 150); },
    del(k) { cache.delete(k); dirty.add(k); if (!timer) timer = setTimeout(write, 150); },
    keys(prefix = '') { return [...cache.keys()].filter(k => k.startsWith(prefix)); },
    async flush() { clearTimeout(timer); await write(); await chain; },
    async close() { await this.flush(); await pool.end(); }
  };
}

async function openStore({ dir, files = {} }) {
  const fileStore = createFileStore({ dir, files });
  if (process.env.DATABASE_URL) return createPgStore({ url: process.env.DATABASE_URL, importFrom: { files: { 'sync-db': 1, vapid: 1, 'push-subs': 1, 'backup-state': 1 }, get: k => fileStore.get(k) } });
  return fileStore;
}
module.exports = { openStore, createFileStore, createPgStore, makeCipher };
