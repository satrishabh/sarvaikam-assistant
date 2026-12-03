from pathlib import Path
import tomllib

ROOT = Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT / "models"
STATE_DIR = ROOT / "state"
DATA_DIR = ROOT / "data"
LOG_DIR = ROOT / "logs"
CURRENT_FILE = STATE_DIR / "current_model.json"


def load_config() -> dict:
    with open(ROOT / "config.toml", "rb") as f:
        return tomllib.load(f)
