# App 1 – Sổ Tài Chính (iOS): TestFlight & App Store ẩn

App iOS đóng gói **phần Tài chính** của Sổ Cá Nhân (Báo cáo · Thu chi · Lịch sử · Ngân sách · Vay nợ · Tiết kiệm · Tài sản · Ví & ngân hàng · Tài khoản).
Web trên Railway **giữ nguyên đầy đủ** các mục như cũ.

| Thành phần | Vị trí | Vai trò |
|---|---|---|
| Mã giao diện chung | `index.html` (gốc) | Một bộ mã cho web + app. Chế độ app chọn bằng `window.SCN_APP` (`fin` = App 1) |
| Đóng gói app | `ios-app/scripts/build-www.js` | Chép giao diện + bộ đọc ảnh vào `ios-app/www`, gắn chế độ `fin` |
| Project iOS | `ios-app/ios/App` | Project Xcode (Capacitor 8), Face ID gốc qua plugin `@aparajita/capacitor-biometric-auth` |
| Build tự động | `.github/workflows/ios-testflight.yml` | Build trên máy Mac của GitHub → tải lên TestFlight |
| Chính sách quyền riêng tư | `chinh-sach-rieng-tu.html` | `https://sotaycanhan-production.up.railway.app/chinh-sach-rieng-tu.html` |

**Khác biệt của app iOS so với web**
- Face ID / Touch ID **gốc của iOS** (không dùng passkey): tự hỏi khi mở app, chạy cả khi mất mạng, khuôn mặt không rời iPhone.
- Dữ liệu lưu trên máy trước; **đồng bộ là tuỳ chọn** (Tài khoản → Kết nối máy chủ → địa chỉ Railway đã điền sẵn).
- Đọc ảnh biên lai chạy **ngay trên máy** (bộ đọc ảnh đóng gói sẵn trong app).
- Chưa có: thông báo đẩy (web-push không chạy trong app iOS – cần làm riêng bằng APNs ở bản sau).

---

## 1. Tạo Bundle ID (một lần)
1. Vào **developer.apple.com/account** → **Certificates, Identifiers & Profiles** → **Identifiers** → **+**.
2. Chọn **App IDs** → **App** → Continue.
3. Description: `So Tai Chinh` · Bundle ID: **Explicit** = `com.sotaycanhan.taichinh` → Continue → Register.
   (Không cần bật capability nào – Face ID không cần.)
   > Nếu muốn Bundle ID khác: đặt biến **IOS_BUNDLE_ID** ở bước 3 cho khớp.

## 2. Tạo app trên App Store Connect (một lần)
1. Vào **appstoreconnect.apple.com** → **Apps** → **+** → **New App**.
2. Platform: **iOS** · Name: `Sổ Tài Chính` (nếu trùng tên, thêm chữ, VD `Sổ Tài Chính Cá Nhân`) · Primary language: **Vietnamese** · Bundle ID: `com.sotaycanhan.taichinh` · SKU: `so-tai-chinh` · User Access: Full Access → **Create**.

## 3. Khoá API + Secrets trên GitHub (một lần)
**Lấy 4 thông tin:**
| Thông tin | Lấy ở đâu |
|---|---|
| **Team ID** | developer.apple.com/account → **Membership details** → Team ID (10 ký tự) |
| **Issuer ID** | App Store Connect → **Users and Access** → **Integrations** → **App Store Connect API** → **Team Keys** (dòng Issuer ID phía trên) |
| **Key ID** + tệp **.p8** | Cùng trang → **Generate API Key** (+) → Name: `GitHub TestFlight` · Access: **Admin** → Generate → **Download** tệp `AuthKey_XXXX.p8` (*chỉ tải được 1 lần – cất kỹ*) |

> Quyền **Admin** cần để GitHub tự tạo chứng chỉ ký app & hồ sơ cấp phép (không phải làm tay trên Mac).

**Nhập vào GitHub:** repo → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**:
| Tên secret | Giá trị |
|---|---|
| `APPLE_TEAM_ID` | Team ID |
| `ASC_ISSUER_ID` | Issuer ID |
| `ASC_KEY_ID` | Key ID |
| `ASC_KEY_P8` | Mở tệp `.p8` bằng Notepad / TextEdit → chép **toàn bộ** (kể cả dòng `-----BEGIN PRIVATE KEY-----` và `-----END PRIVATE KEY-----`) |

Tuỳ chọn – tab **Variables**: `IOS_BUNDLE_ID` (nếu khác mặc định), `SCN_SERVER` (địa chỉ máy chủ gợi ý, mặc định Railway hiện tại).

## 4. Build & đưa lên TestFlight
1. GitHub → tab **Actions** → **iOS – TestFlight (App 1 Tài chính)** → **Run workflow** → nhánh `main` → Run.
2. Chờ ~10–20 phút (dấu ✓ xanh). Lỗi đỏ: mở bước bị lỗi, chụp màn hình gửi Claude.
3. Sau 5–15 phút, bản build hiện trong App Store Connect → app → **TestFlight**.
4. **Thêm người thử nội bộ:** TestFlight → **Internal Testing** → **+** → tạo nhóm → thêm email (phải là thành viên trong **Users and Access**, tối đa 100 người) → bật **Automatic Distribution** để bản mới tự đến máy.
5. Trên iPhone: cài app **TestFlight** từ App Store → mở thư mời trong email → **Install**.

**Câu hỏi mã hoá (Export Compliance)** đã khai sẵn trong app (`ITSAppUsesNonExemptEncryption = NO` – chỉ dùng HTTPS chuẩn) nên không bị hỏi lại.

## 5. Dùng lâu dài (bản TestFlight hết hạn sau 90 ngày)
- Workflow **tự build lại ngày 1 các tháng 1, 3, 5, 7, 9, 11** (≤ 62 ngày/lần) → bản mới luôn có trước khi bản cũ hết hạn. Cập nhật trong app TestFlight; **dữ liệu trên máy giữ nguyên**.
- GitHub **tự tắt lịch chạy** nếu repo không có hoạt động 60 ngày. Sao lưu hằng tuần lên GitHub (`GITHUB_TOKEN` trên Railway) tạo hoạt động đều đặn nên thường không bị tắt. Nếu thấy dòng *"This scheduled workflow is disabled"* → bấm **Enable workflow**.
- Muốn cập nhật ngay sau khi sửa code: **Run workflow** bằng tay.

## 6. Kết nối dữ liệu thật trong app
1. Mở app → **Khác** → **Tài khoản** → **⚙️ Kết nối máy chủ** (địa chỉ Railway đã điền sẵn) → **Lưu**.
2. **Đăng nhập** bằng ID/SĐT + mật khẩu như trên web.
3. App hỏi **Bật Face ID** → đồng ý. Lần sau mở app chỉ cần nhìn vào máy.

## 7. Xin App Store ẩn (Unlisted) – chạy song song
App ẩn = app thật trên App Store, **không hết hạn**, nhưng **không ai tìm thấy**; chỉ ai có link mới cài được. Vẫn phải qua kiểm duyệt như app thường.

**7.1. Điền thông tin app** (App Store Connect → app → **Distribution**):
| Mục | Nội dung gợi ý |
|---|---|
| Ảnh chụp màn hình | iPhone 6.9" (1320 × 2868): 3–5 ảnh (Báo cáo, Thu chi, Ngân sách, Vay nợ, màn Face ID). Chụp trên iPhone đời mới bằng bản TestFlight |
| Mô tả | Sổ tài chính cá nhân: ghi thu chi, ngân sách, vay nợ, tiết kiệm, tài sản; đọc ảnh biên lai ngay trên máy; khoá bằng Face ID; dùng được khi mất mạng; đồng bộ nhiều thiết bị qua máy chủ riêng |
| Từ khoá | thu chi,tài chính,ngân sách,sổ tay,chi tiêu,tiết kiệm,vay nợ |
| Support URL | `https://github.com/ducptclaude/Sotaycanhan/issues` |
| Privacy Policy URL | `https://sotaycanhan-production.up.railway.app/chinh-sach-rieng-tu.html` |
| Danh mục | Finance |
| Giá | Free · Availability: Vietnam (hoặc theo ý) |
| Age Rating | Trả lời "None" cho mọi câu → 4+ |

**7.2. App Privacy** (mục **App Privacy** → Get Started): khai trung thực vì app có đồng bộ về máy chủ:
- **Financial Info** → Other Financial Info · **Contact Info** → Name, Phone Number · **User Content** → Photos (ảnh đại diện) · **Identifiers** → User ID.
- Mỗi loại: *Linked to user* = **Yes** · *Used for tracking* = **No** · Mục đích: **App Functionality**.

**7.3. Gửi duyệt:** chọn bản build từ TestFlight → **App Review Information**:
- *Sign-in required*: **bỏ chọn** (app dùng đầy đủ không cần đăng nhập).
- *Notes* (dán nguyên văn):
  > The app is a personal finance ledger that works fully offline without an account: create a wallet under "Ví & ngân hàng", then add income/expense transactions with the "+" button. Receipt photos are read on-device (OCR). Optional sync connects to the owner's own private server; when the owner signs in, Face ID (LocalAuthentication) is used to unlock the app. No third-party login, no ads, no tracking.
- **Add for Review** → **Submit**.

**7.4. Xin chế độ ẩn:** vào **developer.apple.com/contact/request/unlisted-app** → điền tên app, Apple ID của app (App Store Connect → App Information → Apple ID), lý do: *"Personal finance app for private use by the owner and family; not intended for the general public."* → Submit.
Apple duyệt xong sẽ gửi email kèm **link riêng** để cài app.

> **Lưu ý duyệt (4.2 – Minimum Functionality):** Apple có thể từ chối app "chỉ là trang web đóng gói". App đã có: chạy hoàn toàn ngoại tuyến từ dữ liệu trong máy, Face ID gốc, đọc ảnh trên máy. Nếu vẫn bị từ chối, bổ sung ở bản sau: thông báo đẩy APNs (nhắc trả nợ / đáo hạn tiết kiệm), widget số dư.

## 8. Cần kiểm tra trên iPhone thật (bản TestFlight đầu tiên)
- [ ] Mở app, tạo ví, thêm giao dịch, xem báo cáo
- [ ] Kết nối máy chủ + đăng nhập + đồng bộ dữ liệu từ web về
- [ ] Bật Face ID, khoá app (Tài khoản → Khoá ngay), mở bằng Face ID; tắt mạng rồi mở lại
- [ ] Chụp / chọn ảnh biên lai → đọc số tiền
- [ ] Tải tệp sao lưu (⚙️ → Sao lưu) – WebView iOS có thể chặn tải tệp; nếu lỗi, báo Claude để chuyển sang hộp Chia sẻ của iOS

## 9. App 2 (Học tập) & App 3 (Đời sống)
Dùng chung cơ chế: thêm chế độ `learn` / `life` vào `APP_MODES` (index.html) và `APPS` (build-www.js), tạo Bundle ID + app riêng trên App Store Connect, thêm workflow tương ứng. Triển khai ở PR riêng sau khi App 1 ổn định.
