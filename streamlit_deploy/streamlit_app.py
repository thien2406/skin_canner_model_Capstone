"""Launch the existing FastAPI app alongside Streamlit Community Cloud."""
import sys
from contextlib import asynccontextmanager
from pathlib import Path

import streamlit as st
from starlette.routing import Mount

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from app.main import app as dermalens


@asynccontextmanager
async def lifespan(_app):
    async with dermalens.router.lifespan_context(dermalens):
        yield


app = st.App(
    Path(__file__).with_name("viewer.py"),
    routes=[Mount("/dermalens", app=dermalens)],
    lifespan=lifespan,
)
