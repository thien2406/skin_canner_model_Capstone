import streamlit as st
from urllib.parse import urlparse

st.set_page_config(page_title="DermaLens", layout="wide", initial_sidebar_state="collapsed")
st.markdown(
    "<style>header[data-testid='stHeader'] {visibility: hidden;} "
    ".block-container {padding: 0; max-width: none;}</style>",
    unsafe_allow_html=True,
)
# Community Cloud proxies the actual app under /~/+/.  Local Streamlit
# serves it at the root, so choose the prefix from the browser URL.
host = urlparse(st.context.url).hostname or ""
prefix = "/~/+" if host.endswith(".streamlit.app") else ""
st.iframe(f"{prefix}/dermalens/", height=1200, width="stretch")
