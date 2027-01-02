"""ポータルへの同期が終わらない・始められないときは、失敗として終わり、次の枠でやり直す。"""

import json
import logging
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import daily_update  # noqa: E402
import sync_to_portal  # noqa: E402


@pytest.fixture
def run_update(tmp_path, monkeypatch):
    """取得は成功したことにして main() を動かす。(終了コード, 保存された状態, 同期を呼んだときの引数) を返す。"""
    monkeypatch.setattr(daily_update, "LOCK_FILE", tmp_path / "daily-update.lock")
    monkeypatch.setattr(daily_update, "STATE_FILE", tmp_path / "state.json")
    monkeypatch.setattr(daily_update, "load_schedule", lambda: {"enabled": True})
    monkeypatch.setattr(daily_update, "schedule_now", lambda _schedule: datetime(2026, 12, 24, 0, 10, tzinfo=timezone.utc))
    monkeypatch.setattr(daily_update, "due_slot", lambda _schedule, _now: "00:10")
    monkeypatch.setattr(daily_update, "check_pending_resync_request", lambda _url: None)
    monkeypatch.setattr(daily_update, "update_wallets", lambda *_args: (1, 0, [], {}))
    monkeypatch.setattr(daily_update, "update_exchanges", lambda *_args: (1, 0, [], {}))
    monkeypatch.setenv("PORTAL_URL", "https://portal.example.test")

    def run(outcome):
        calls = []

        def fake_run(command, **kwargs):
            calls.append(kwargs)
            if isinstance(outcome, Exception):
                raise outcome
            return subprocess.CompletedProcess(command, outcome, stdout="ok", stderr="boom" if outcome else "")

        monkeypatch.setattr(daily_update.subprocess, "run", fake_run)
        code = daily_update.main()
        return code, json.loads(daily_update.STATE_FILE.read_text(encoding="utf-8")), calls

    return run


@pytest.mark.parametrize(
    ("outcome", "message"),
    [
        (subprocess.TimeoutExpired("sync_to_portal.py", 1), "did not finish within"),
        (OSError("no such file"), "could not start: no such file"),
        (1, "failed: boom"),
    ],
)
def test_failed_sync_fails_the_run_and_stays_pending(run_update, caplog, outcome, message):
    caplog.set_level(logging.WARNING, logger=daily_update.LOG.name)
    code, state, calls = run_update(outcome)
    assert code == 1
    assert state["portal_sync_pending"] is True
    assert len(calls) == 1
    assert message in caplog.text


def test_successful_sync_clears_the_pending_flag(run_update):
    code, state, calls = run_update(0)
    assert code == 0
    assert state["portal_sync_pending"] is False
    assert calls[0]["timeout"] == daily_update.PORTAL_SYNC_SUBPROCESS_TIMEOUT_S


def test_the_limit_outlasts_the_childs_own_retries():
    """子が自分の上限で諦めて理由を書く前に、親が止めてしまわない。"""
    attempts = 4
    waits = sum(2 ** attempt for attempt in range(attempts - 1))
    assert daily_update.PORTAL_SYNC_SUBPROCESS_TIMEOUT_S > attempts * sync_to_portal.BATCH_TIMEOUT_S + waits
