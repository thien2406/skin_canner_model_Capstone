# DermaLens — Giao diện phân tích ảnh tổn thương da

Ứng dụng web tiếng Việt bằng FastAPI, HTML/CSS/JavaScript. Dùng model trong `skin_cancer_models.zip` và tiền xử lý từ `Skin_Cancer_Detection_fixed.ipynb` do bạn cung cấp. Giao diện tự điều chỉnh cho điện thoại và máy tính, không cần Node.js hoặc dịch vụ AI bên ngoài.

Link tải Skin_Cancer_Detection_fixed.ipynb :https://colab.research.google.com/drive/1DSBC_GkOGyj1u2cZcr1_1Zx4ECVMw0g_?usp=sharing
Link Deploy: https://github.com/thien2406/skin_canner_model_Capstone

## Chạy trên máy này

Đã cài môi trường Python 3.12 riêng tại `.venv-web` để giữ đúng **scikit-learn 1.6.1** của model. Môi trường `.venv` cũ dùng Python 3.14 và scikit-learn 1.10.0 không tương thích với model đã lưu.

```bash
bash run.sh
```

Mở **http://127.0.0.1:8000**. Tài liệu API ở **http://127.0.0.1:8000/docs**. Dừng bằng `Ctrl+C`. Đổi cổng bằng `PORT=8001 bash run.sh`.

## Deploy trên Streamlit Community Cloud

Đưa code và cả ba file trong `artifacts/` lên GitHub. Hai file `resnet18.pth` và `models.joblib` nằm trong `.gitignore`, vì vậy cần thêm rõ ràng bằng `git add -f artifacts/resnet18.pth artifacts/models.joblib`. Chỉ đưa model lên repository mà bạn có quyền chia sẻ.

Trên [Streamlit Community Cloud](https://share.streamlit.io/), kết nối GitHub, tạo ứng dụng mới và chọn:

- **Repository và branch:** repository chứa dự án và branch đã push.
- **Main file path:** `streamlit_deploy/streamlit_app.py`.
- **Python version:** 3.12 trong Advanced settings.

Streamlit sẽ dùng `streamlit_deploy/requirements.txt` để cài dependencies. Giao diện hiện tại chạy trong iframe, nên có thể hiển thị thanh cuộn bên trong. Nếu Cloud báo lỗi model hoặc giới hạn tài nguyên, hãy xem log và kiểm tra `https://<ten-app>.streamlit.app/~/+/dermalens/api/health`. Gói miễn phí có giới hạn tài nguyên và có thể ngủ khi không hoạt động; chưa xác minh việc chạy model trên Cloud.

## Cài trên máy khác

Dùng Python 3.12:

```bash
python3.12 -m venv .venv-web
source .venv-web/bin/activate
python -m pip install -r requirements.txt
```

Đặt ba tệp sau trong thư mục `artifacts/` (giải nén ZIP model của bạn):

```text
artifacts/
  resnet18.pth
  models.joblib
  metrics.json
```

Sau đó chạy `bash run.sh`. Chỉ nạp các tệp model đáng tin cậy vì joblib sử dụng pickle. Có thể đổi thư mục model bằng biến môi trường `MODEL_DIR`.

## Chức năng

- Chọn hoặc kéo thả ảnh JPG, PNG, WebP; xem trước, đổi ảnh, xóa ảnh.
- Phân loại 7 nhóm từ model thật; hiển thị nhãn, điểm SVM và thời gian xử lý.
- Lịch sử tối đa 20 kết quả trong bộ nhớ của tab; xem lại và xuất báo cáo JSON không chứa ảnh.
- Trang kiến trúc, tiền xử lý và chỉ số đánh giá đọc trực tiếp từ `metrics.json`.
- Hướng dẫn sử dụng, trạng thái model và thông báo lỗi tiếng Việt.
- Giới hạn 10 MB/tệp, 20 triệu pixel/ảnh và tối thiểu 32 px mỗi chiều; kiểm tra nội dung tệp thực tế.

## Luồng model khớp notebook

1. PIL đọc ảnh và chuyển `RGB`, giống dataset ở ô 12. Không thêm sửa EXIF, lọc màu hoặc tăng cường dữ liệu.
2. Gọi `ResNet18_Weights.IMAGENET1K_V1.transforms()`: resize cạnh ngắn 256 px bằng bilinear, crop giữa 224 × 224, chuyển tensor và chuẩn hóa mean `[0.485, 0.456, 0.406]`, std `[0.229, 0.224, 0.225]`.
3. Nạp `resnet18.pth` bằng `weights_only=True`, thay `fc` bằng `Identity`, chạy CPU ở chế độ eval/inference để lấy 512 đặc trưng.
4. Gọi pipeline đã lưu `Normalizer → SVC`. Ánh xạ số lớp qua `label_to_dx` trong `models.joblib`, không dựa vào thứ tự tự đặt.
5. Dùng `predict()` lấy nhãn và `decision_function()` lấy điểm. Điểm SVM **không phải xác suất**, không được đổi thành “độ tin cậy %”. Chiều dài các thanh được chuẩn hóa tương đối chỉ để so sánh điểm trong cùng ảnh; con số bên cạnh là điểm SVM gốc.

## Khác biệt giữa ZIP hiện tại và notebook mới

Đã kiểm tra trực tiếp artifact và notebook:

| Nội dung | ZIP được cung cấp | Notebook `fixed` |
| --- | --- | --- |
| Nhãn nhị phân trong metrics | `M (0)`, `B (1)` | `B (0)`, `M (1)` |
| Metadata `binary_label_map` | Chưa có | `{0: "B", 1: "M"}` |
| SVC probability | `False` | `True` |

Vì vậy, ứng dụng **cho phép phân loại 7 lớp**, trả mã lớp nhị phân thô qua API, và tạm khóa chế độ diễn giải B/M. Ứng dụng không tự đảo nhãn và không giả lập xác suất. Các chỉ số 72,6% (7 lớp), 86,8% (nhị phân) được giữ đúng theo báo cáo trong ZIP; chúng không phải độ tin cậy của từng ảnh.

Để bật B/M theo notebook mới: chạy lại notebook đến hết ô xuất model, thay cả ba tệp trong `artifacts/` bằng gói mới và khởi động lại ứng dụng. Khi metadata `binary_label_map` xác nhận `0=B, 1=M`, chế độ nhị phân sẽ tự mở. Nếu model mới có xác suất, API cũng trả xác suất gốc trong từng mục `scores`; biểu đồ giao diện vẫn dùng điểm SVM và ghi rõ ý nghĩa.

## API

| Phương thức | Endpoint | Chức năng |
| --- | --- | --- |
| GET | `/api/health` | Trạng thái nạp model |
| GET | `/api/model` | Metadata, tiền xử lý, chỉ số đánh giá |
| POST | `/api/predict` | Multipart với trường `file` |

```bash
curl -X POST http://127.0.0.1:8000/api/predict \
  -F "file=@/duong/dan/anh-ton-thuong.jpg"
```

Ảnh không được ghi xuống đĩa hoặc gửi tới API bên ngoài. Lịch sử kết quả chỉ nằm trong bộ nhớ JavaScript của tab và biến mất khi tải lại trang. Máy chủ mặc định chỉ lắng nghe `127.0.0.1`; chưa cấu hình xác thực, HTTPS hay triển khai công khai.

## Kiểm thử

```bash
.venv-web/bin/python -m pip install -r requirements-dev.txt
.venv-web/bin/python -m pytest -q
```

Kiểm thử chạy model thật, đối chiếu kết quả API với pipeline tái dựng độc lập từ notebook, kiểm tra nhãn nhị phân không bị đảo, các định dạng ảnh và trường hợp tệp không hợp lệ/quá lớn. Ảnh kiểm thử là dữ liệu tổng hợp, chỉ xác minh tích hợp và xử lý lỗi; không đánh giá hiệu năng y khoa.

Kiểm thử logic giao diện tùy chọn (chỉ bước kiểm thử cần Node.js):

```bash
npm ci
npm test
```

Bộ kiểm thử DOM kiểm tra chọn ảnh, tải kết quả, lịch sử, thoát lỗi, điều hướng và tên tệp được hiển thị an toàn. Chưa xác minh hình thức hiển thị bằng trình duyệt thật trong phiên này vì công cụ trình duyệt không có quyền truy cập máy tính.

Tài liệu triển khai: [FastAPI UploadFile](https://fastapi.tiangolo.com/tutorial/request-files/) và [Torchvision ResNet18 / preprocessing preset](https://docs.pytorch.org/vision/stable/models/generated/torchvision.models.resnet18).

Công cụ dành cho học tập và nghiên cứu, không thay thế chẩn đoán của bác sĩ da liễu. Mô hình chưa phát hiện ảnh ngoài phân bố và luôn gán một trong các nhãn đã học.
