from __future__ import annotations

import asyncio
import io
import logging
import warnings
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, UnidentifiedImageError
from starlette.concurrency import run_in_threadpool
from starlette.formparsers import MultiPartParser

from app.inference import service

STATIC = Path(__file__).resolve().parent / "static"
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_REQUEST_BYTES = MAX_FILE_BYTES + 64 * 1024
MAX_PIXELS = 20_000_000
Image.MAX_IMAGE_PIXELS = MAX_PIXELS
# Keep every accepted multipart upload in RAM instead of Starlette's default
# rollover to a temporary disk file after 1 MiB. The body middleware enforces
# a smaller total request size before the parser can exceed this threshold.
MultiPartParser.spool_max_size = MAX_REQUEST_BYTES
MultiPartParser.max_file_size = MAX_REQUEST_BYTES  # Older supported Starlette.
LOGGER = logging.getLogger(__name__)


def application_path(scope):
    root_path = scope.get("root_path", "")
    path = scope["path"]
    return path[len(root_path):] if root_path and path.startswith(root_path + "/") else path


class BodyLimitMiddleware:
    """Bound multipart bodies even when Content-Length is absent or inaccurate."""
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or application_path(scope) != "/api/predict":
            return await self.app(scope, receive, send)
        headers = dict(scope.get("headers", []))
        try:
            declared = int(headers.get(b"content-length", b"0"))
        except ValueError:
            return await JSONResponse({"detail": "Content-Length không hợp lệ."}, status_code=400)(scope, receive, send)
        if declared > MAX_REQUEST_BYTES:
            return await JSONResponse({"detail": "Ảnh vượt quá giới hạn 10 MB."}, status_code=413)(scope, receive, send)
        size = 0
        exceeded = False

        async def limited_receive():
            nonlocal size, exceeded
            event = await receive()
            size += len(event.get("body", b""))
            if size > MAX_REQUEST_BYTES:
                exceeded = True
                raise HTTPException(413, "Ảnh vượt quá giới hạn 10 MB.")
            return event

        async def limited_send(event):
            if exceeded and event["type"] == "http.response.start":
                event["status"] = 413
            await send(event)

        await self.app(scope, limited_receive, limited_send)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await asyncio.to_thread(service.load)
    yield


app = FastAPI(title="DermaLens API", version="1.0.0", lifespan=lifespan)
app.add_middleware(BodyLimitMiddleware)
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.middleware("http")
async def response_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin"
    if application_path(request.scope).startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(STATIC / "index.html")


@app.get("/api/health")
def health():
    return {"status": "ready" if service.ready else "unavailable", "model_loaded": service.ready, "error": service.error}


@app.get("/api/model")
def model_info():
    return service.metadata()


def decode_image(data: bytes):
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as source:
                if source.format not in {"JPEG", "PNG", "WEBP"}:
                    raise HTTPException(415, "Chỉ hỗ trợ ảnh JPG, PNG hoặc WebP.")
                if source.width * source.height > MAX_PIXELS:
                    raise HTTPException(413, "Ảnh vượt quá 20 triệu điểm ảnh.")
                if min(source.size) < 32:
                    raise HTTPException(422, "Ảnh cần có chiều rộng và chiều cao ít nhất 32 px.")
                source.load()
                return source.convert("RGB")
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise HTTPException(413, "Ảnh có kích thước quá lớn.") from None
    except (UnidentifiedImageError, OSError, ValueError):
        raise HTTPException(422, "Không đọc được ảnh. Hãy chọn một ảnh JPG, PNG hoặc WebP hợp lệ.") from None


@app.post("/api/predict")
async def predict(file: UploadFile):
    try:
        data = await file.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES:
            raise HTTPException(413, "Ảnh vượt quá giới hạn 10 MB.")
        if not data:
            raise HTTPException(422, "Tệp ảnh đang trống.")
        image = await run_in_threadpool(decode_image, data)
        if not service.ready:
            raise HTTPException(503, "Model chưa sẵn sàng. Kiểm tra môi trường chạy và thư mục artifacts.")
        try:
            return await run_in_threadpool(service.predict, image)
        except Exception:
            LOGGER.exception("Lỗi suy luận")
            raise HTTPException(500, "Không thể phân tích ảnh. Vui lòng thử lại hoặc kiểm tra log máy chủ.") from None
        finally:
            image.close()
    finally:
        await file.close()
