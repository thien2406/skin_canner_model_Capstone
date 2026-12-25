import streamlit as st

st.set_page_config(page_title="DermaLens", layout="wide", initial_sidebar_state="collapsed")
st.markdown(
    "<style>header[data-testid='stHeader'] {visibility: hidden;} "
    ".block-container {padding: 0; max-width: none;}</style>",
    unsafe_allow_html=True,
)
st.iframe("/dermalens/", height=1200, width="stretch")
