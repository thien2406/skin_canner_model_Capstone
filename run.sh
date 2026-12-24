#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ -x .venv-web/bin/python ]]; then
  PYTHON=.venv-web/bin/python
elif [[ -x .venv/bin/python ]]; then
  PYTHON=.venv/bin/python
else
  echo 'Hãy tạo môi trường Python và cài requirements.txt theo README.md.'
  exit 1
fi
exec "$PYTHON" -m uvicorn app.main:app --host 127.0.0.1 --port "${PORT:-8000}"
