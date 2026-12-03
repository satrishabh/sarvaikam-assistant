from pathlib import Path

from pa import tools as T


def test_calculate():
    assert T.calculate("12450*0.18") == "2241.0"
    assert T.calculate("sqrt(16) + 2**3") == "12.0"


def test_calculate_rejects_code():
    assert T.run_tool("calculate", {"expression": "__import__('os').system('ls')"}).startswith("Error")


def test_memory_roundtrip():
    T.remember("likes chai")
    T.remember("likes chai")  # no duplicates
    assert T.memories() == ["likes chai"]
    assert "Forgot" in T.forget(1)
    assert T.memories() == []


def test_tasks():
    T.add_task("renew insurance", "Monday")
    assert "#1 [ ] renew insurance (due Monday)" in T.list_tasks()
    T.complete_task(1)
    assert T.list_tasks() == "No tasks."
    assert "[x]" in T.list_tasks(include_done=True)


def test_notes():
    T.save_note("Weekend ideas", "hike, cafe")
    assert "hike" in T.search_notes("weekend")
    assert "cafe" in T.read_note("Weekend ideas")


def test_files_are_sandboxed(monkeypatch, tmp_path):
    monkeypatch.setattr(T, "load_config", lambda: {"tools": {"file_roots": [str(tmp_path)]}})
    (tmp_path / "a.txt").write_text("hello")
    (tmp_path / "demo-logins.txt").write_text("secret")
    assert T.read_file(str(tmp_path / "a.txt")) == "hello"
    assert "logins" not in T.list_files(str(tmp_path))
    assert "credentials" in T.run_tool("read_file", {"path": str(tmp_path / "demo-logins.txt")})
    assert "Outside allowed" in T.run_tool("read_file", {"path": "/etc/hosts"})


def test_unknown_tool():
    assert "unknown tool" in T.run_tool("rm_rf", {})


def test_schemas_valid():
    for s in T.schemas():
        f = s["function"]
        assert f["name"] in T.REGISTRY and f["parameters"]["type"] == "object"
