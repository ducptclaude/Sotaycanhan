# HappyLucky — Brand & App Icon Assets

## 1. Nhận diện chính thức
- Tên hiển thị: **HappyLucky** (không thêm chữ Finance).
- Happy: mặt trời vàng; Lucky: cỏ bốn lá xanh; quỹ đạo vàng: phát triển và kết nối.
- Giữ nguyên bố cục, tỷ lệ, màu sắc và hình ảnh của asset đã cung cấp. Không vẽ lại, không thêm chữ lên icon, không kéo giãn.
- Bản PNG được tái tạo từ ảnh tham chiếu nhỏ 188 × 177 px và làm sạch nền. Đây là raster, không phải SVG vector; có thể có khác biệt nhỏ so với ảnh gốc. 2048 px là kích thước xuất, không phải độ phân giải gốc của bản tái tạo.

## 2. Asset sử dụng
| File | Công dụng |
|---|---|
| `brand/happylucky-logo-transparent-2048.png` | Logo master PNG RGBA, sRGB, nền trong suốt |
| `brand/happylucky-logo-transparent-512.png` | Logo nhẹ cho header, login, sidebar |
| `ios/AppIcon.appiconset/AppIcon-1024.png` | App icon iOS mặc định, 1024 × 1024, PNG RGB sRGB, nền trắng đặc, không alpha, không bo góc |
| `ios/AppIcon.appiconset/Contents.json` | Cấu hình asset catalog Xcode, universal iOS |
| `web/apple-touch-icon.png` | Icon iPhone/iPad cho web app, 180 × 180 |
| `web/favicon.ico` | Favicon 16/32/48 px |
| `web/icons/favicon-{16,32,48}.png` | Favicon PNG |
| `web/icons/icon-{192,512}.png` | PWA icon thông thường |
| `web/icons/maskable-{192,512}.png` | PWA maskable, nền trắng, vùng an toàn rộng |
| `web/manifest-icons.json` | Đoạn cấu hình icons để hợp nhất vào manifest hiện hữu |
| `reference/original-selected-logo.png` | Ảnh tham chiếu do chủ ứng dụng chọn, không dùng làm app icon production |

## 3. Yêu cầu Claude Code triển khai
1. Đọc cấu trúc repository hiện hữu và xác định framework (Next.js, Vite, React, Capacitor, native iOS, v.v.). Không thay đổi nghiệp vụ, cơ sở dữ liệu hay luồng xác thực.
2. Copy logo 512 vào thư mục static/public phù hợp, ví dụ `public/brand/`. Dùng bản 2048 cho nơi cần ảnh lớn. Cập nhật logo tại login, header/sidebar, splash/loading nếu có. Giữ aspect ratio 1:1, `object-fit: contain`. Không tự động đổi màu khi dark mode; kiểm tra độ tương phản.
3. Copy nội dung `web/` vào thư mục public tương ứng; hợp nhất mảng `icons` từ `manifest-icons.json` vào web manifest đang dùng (không ghi đè name, id, start_url, scope, display, theme_color hoặc cấu hình khác). Kiểm tra URL theo base path thực tế. Không bắt buộc phát sinh manifest mới nếu app không có PWA.
4. Cập nhật metadata favicon và apple-touch-icon theo framework. Ví dụ HTML:

```html
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32.png">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
```

5. Nếu có native iOS hoặc Capacitor iOS: tìm `Assets.xcassets/AppIcon.appiconset` trong target thực tế, sao lưu rồi tích hợp icon và cấu hình. Xác nhận target dùng `AppIcon`, đối chiếu phiên bản Xcode và deployment target; nếu asset catalog yêu cầu slot riêng, tạo đúng kích thước từ master 1024 và dùng cấu hình phù hợp. Không thay đổi bundle identifier, signing, provisioning, entitlements. Nếu chưa có native iOS, chỉ giữ asset để triển khai sau; PWA không tự trở thành app App Store.
6. Với workflow Icon Composer/Liquid Glass mới, có thể sử dụng logo PNG trong suốt làm foreground, nền trắng làm background và tạo `.icon` trong Icon Composer/Xcode nếu cần. Bộ này cung cấp asset catalog PNG mặc định, chưa có `.icon` đa lớp hoặc biến thể dark/tinted riêng.
7. Nếu có service worker/cache, cập nhật revision để tránh giữ icon cũ; kiểm tra icon thực tế sau deploy. Chạy build/test hiện có. Kiểm tra desktop, mobile, Safari Add to Home Screen, PWA manifest và iOS Simulator nếu có native target. Validate archive trong Xcode trước khi gửi App Store Connect.
8. Báo cáo file đã thay đổi, kết quả build và các bước cần thao tác thủ công. Không tự ý deploy production hoặc gửi App Store khi chưa được chủ ứng dụng yêu cầu.

## 4. Tiêu chí kiểm tra
- Không có chữ Finance hoặc chữ trong app icon.
- Logo nền trong suốt hoạt động trên sáng/tối; không có viền trắng ngoài ý muốn.
- Icon iOS mặc định là 1024 × 1024 RGB, không alpha, không tự bo góc; hệ điều hành áp dụng mask.
- PWA maskable có vùng an toàn riêng.
- Không cam kết App Store phê duyệt; cần validate theo target và Xcode thực tế.

Tài liệu Apple:
- https://developer.apple.com/design/human-interface-guidelines/app-icons/
- https://developer.apple.com/documentation/Xcode/configuring-your-app-icon
- https://developer.apple.com/documentation/xcode/creating-your-app-icon-using-icon-composer
