import pytest
from pa import tools as T


@pytest.fixture(autouse=True)
def isolated_data(tmp_path, monkeypatch):
    """Point every data file at a temp dir so tests never touch real user data."""
    monkeypatch.setattr(T, "NOTES", tmp_path / "notes")
    monkeypatch.setattr(T, "TASKS", tmp_path / "tasks.json")
    monkeypatch.setattr(T, "MEMORY", tmp_path / "memory.json")
    return tmp_path
