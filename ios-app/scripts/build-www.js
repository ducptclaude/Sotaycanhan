/* Đóng gói giao diện cho app iOS (Capacitor) từ mã web ở thư mục gốc.
   - Chép index.html, assets/, icons/ vào ios-app/www/
   - Gắn chế độ app (SCN_APP) + địa chỉ máy chủ gợi ý (SCN_SERVER) + tên app vào <head>
   - Chép bộ đọc ảnh biên lai (Tesseract.js + dữ liệu tiếng Việt) để đọc ảnh NGAY TRÊN MÁY, không cần mạng
   Chạy: node scripts/build-www.js [fin]   (biến môi trường: SCN_APP, SCN_SERVER)
   Cần chạy "npm ci" ở thư mục gốc trước (để có node_modules/tesseract.js). */
const fs = require('fs'), path = require('path');

const APPS = { fin: { name: 'Sổ Tài Chính' }, learn: { name: 'Sổ Học Tập' }, life: { name: 'Sổ Sức Khỏe & Đời Sống' } }; // App 2 = learn, App 3 = life
const app = process.argv[2] || process.env.SCN_APP || 'fin';
if (!APPS[app]) { console.error('Chế độ app không hợp lệ: ' + app + ' (hỗ trợ: ' + Object.keys(APPS).join(', ') + ')'); process.exit(1); }
const server = process.env.SCN_SERVER || 'https://sotaycanhan-production.up.railway.app';
if (!/^https:\/\/[^\s"'<>]+$/.test(server)) { console.error('SCN_SERVER phải là địa chỉ https:// hợp lệ'); process.exit(1); }

const ROOT = path.resolve(__dirname, '..', '..'), OUT = path.resolve(__dirname, '..', 'www');
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });

// 1. Trang chính: gắn cấu hình app ngay đầu <head> (chạy trước mọi mã khác)
let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const head = '<head>\n<script>window.SCN_APP=' + JSON.stringify(app) + ';window.SCN_SERVER=' + JSON.stringify(server) + ';</script>';
if (html.split('<head>').length !== 2) throw new Error('index.html phải có đúng một thẻ <head>');
html = html.replace('<head>', head).replace(/<title>[^<]*<\/title>/, '<title>' + APPS[app].name + '</title>');
html = html.replace(/<link rel="manifest"[^>]*>\n?/, ''); // app gốc không dùng manifest PWA
fs.writeFileSync(path.join(OUT, 'index.html'), html);

// 2. Tài nguyên tĩnh
for (const d of ['assets', 'icons']) fs.cpSync(path.join(ROOT, d), path.join(OUT, d), { recursive: true });

// 3. Bộ đọc ảnh (OCR) – cùng đường dẫn như server.js phục vụ: vendor/ocr-<phiên bản>/
const nm = p => path.join(ROOT, 'node_modules', p);
let ver = '';
try { ver = require(nm('tesseract.js/package.json')).version; } catch (e) { }
if (!ver) { console.warn('⚠ Chưa có node_modules/tesseract.js ở thư mục gốc (chạy "npm ci" ở gốc) → app sẽ thiếu chức năng đọc ảnh biên lai.'); }
else {
  const want = (html.match(/vendor\/ocr-([\d.]+)\//) || [])[1];
  if (want && want !== ver) console.warn('⚠ index.html dùng OCR ' + want + ' nhưng node_modules có ' + ver);
  const V = path.join(OUT, 'vendor', 'ocr-' + (want || ver));
  const map = { 'tesseract.min.js': nm('tesseract.js/dist/tesseract.min.js'), 'worker.min.js': nm('tesseract.js/dist/worker.min.js'), 'lang/vie.traineddata.gz': nm('@tesseract.js-data/vie/4.0.0_best_int/vie.traineddata.gz') };
  for (const v of ['', 'simd-', 'relaxedsimd-']) for (const e of ['.wasm.js', '.js', '.wasm']) map['core/tesseract-core-' + v + 'lstm' + e] = nm('tesseract.js-core/tesseract-core-' + v + 'lstm' + e);
  let n = 0;
  for (const [rel, src] of Object.entries(map)) { if (!fs.existsSync(src)) continue; const dst = path.join(V, rel); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); n++; }
  console.log('OCR: ' + n + ' tệp');
}
console.log('✓ Đã đóng gói "' + APPS[app].name + '" (' + app + ') → ' + OUT + ' · máy chủ gợi ý: ' + server);
