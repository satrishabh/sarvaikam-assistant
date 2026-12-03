#!/bin/zsh
# Start the assistant and open it in the browser.
cd "$(dirname "$0")/.."
( sleep 4 && open http://127.0.0.1:8765 ) &
exec uv run python -m pa.server
