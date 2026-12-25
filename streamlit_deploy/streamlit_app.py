"""Launch the existing FastAPI app alongside Streamlit Community Cloud."""
import asyncio
import sys
from contextlib import asynccontextmanager
from pathlib import Path

import streamlit as st
from starlette.routing import Mount

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from app.main import app as dermalens
from app.inference import service


@asynccontextmanager
async def lifespan(_app):
    # Let the web server accept requests while the model loads on a worker.
    loading = asyncio.create_task(asyncio.to_thread(service.load))
    try:
        yield
    finally:
        loading.cancel()
        await asyncio.gather(loading, return_exceptions=True)


app = st.App(
    Path(__file__).with_name("viewer.py"),
    routes=[Mount("/dermalens", app=dermalens)],
    lifespan=lifespan,
)
