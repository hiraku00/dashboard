#!/usr/bin/env python3
"""Run the configured wallet and exchange updates once.

This command is intended to be invoked by macOS launchd.  It does not start
the web server and therefore can run independently of the dashboard UI.
"""

from __future__ import annotations

import fcntl
import json
import logging
import os
import subprocess
import sys
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import app  # noqa: E402
from debank_auto import fetch_wallets_html  # noqa: E402


LOCK_FILE = app.DATA / "daily-update.lock"
STATE_FILE = app.DATA / "daily-update-state.json"
CONFIG_FILE = ROOT / "config" / "app-config.json"
RESYNC_CHECK_STATE_FILE = app.DATA / "resync-check-state.json"
# Above sync_to_portal.RESYNC_CHECK_TIMEOUT_S (5s), leaving room for the
# interpreter start and the Keychain lookup, so the child's own timeout is the
# one that normally fires and reports why.
RESYNC_CHECK_SUBPROCESS_TIMEOUT_S = 10
# Above what one slow batch takes the child to give up on by itself
# (sync_to_portal.BATCH_TIMEOUT_S x 4 attempts, about 8 minutes), for the same
# reason as above. This was 60s, half of a single attempt: on mornings when the
# portal answered slowly the child was killed before it could either finish or
# say what was wrong, slot after slot (21 times in 2026-11, 43 in 2026-12).
PORTAL_SYNC_SUBPROCESS_TIMEOUT_S = 15 * 60
LOG = logging.getLogger("manage_asset.daily_update")


def load_schedule() -> dict:
    try:
        config = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
        schedule = config.get("daily_update", {})
        if not isinstance(schedule, dict):
            raise ValueError("daily_update must be an object")
        return schedule
    except (OSError, ValueError, TypeError) as exc:
        LOG.error("Could not load daily update configuration: %s", exc)
        return {"enabled": False}


def scheduled_times(schedule: dict) -> set[str]:
    times: set[str] = set(str(item) for item in schedule.get("additional_retry_times", []))
    for window in schedule.get("windows", []):
        if not isinstance(window, dict):
            continue
        try:
            start = datetime.strptime(str(window["start"]), "%H:%M")
            end = datetime.strptime(str(window["end"]), "%H:%M")
            interval = int(window["interval_minutes"])
            if interval <= 0 or end < start:
                continue
        except (KeyError, TypeError, ValueError):
            continue
        current = start
        while current <= end:
            times.add(current.strftime("%H:%M"))
            current += timedelta(minutes=interval)
    return times


def schedule_now(schedule: dict, now: datetime | None = None) -> datetime:
    """Current time in the timezone the schedule's slots are written in.

    The `timezone` setting used to be declared but never read: slots were
    matched against the Mac's local clock wherever it happened to be. That
    matters because D1's free-tier counters reset at UTC 00:00, and the
    portal's usage page reports a UTC day -- a run scheduled in local time
    lands on whichever side of that boundary the machine's offset puts it,
    so the same configuration counted against today in one country and
    yesterday in another.

    "system" (or an unset/unknown value) keeps the previous local-clock
    behaviour; any IANA name, including "UTC", anchors the slots to that zone.
    """
    reference = now or datetime.now()
    name = str(schedule.get("timezone", "system")).strip()
    if not name or name.lower() == "system":
        return reference if reference.tzinfo is None else reference.astimezone()
    try:
        zone = ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        LOG.warning("Unknown schedule timezone %r; falling back to system time", name)
        return reference if reference.tzinfo is None else reference.astimezone()
    if reference.tzinfo is None:
        reference = reference.astimezone()
    return reference.astimezone(zone)


def due_slot(schedule: dict, now: datetime) -> str | None:
    """Return the latest configured slot reached today.

    launchd may start this script a little after the configured minute. Using
    the latest reached slot instead of an exact HH:MM match prevents a missed
    retry when the one-minute launchd wake-up is delayed.
    """
    current = now.strftime("%H:%M")
    reached = sorted(slot for slot in scheduled_times(schedule) if slot <= current)
    return reached[-1] if reached else None


def acquire_lock():
    LOCK_FILE.parent.mkdir(exist_ok=True)
    lock = LOCK_FILE.open("w", encoding="utf-8")
    try:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lock.close()
        return None
    return lock


def update_wallets(run_id: str, as_of_date: str, wallet_ids: set[str] | None = None) -> tuple[int, int, list[str], dict[str, str]]:
    wallets = [wallet for wallet in app.load_wallets() if wallet.get("enabled", True)]
    if wallet_ids is not None:
        wallets = [wallet for wallet in wallets if wallet.get("wallet_id") in wallet_ids]
    if not wallets:
        LOG.info("No enabled wallets configured")
        return 0, 0, [], {}

    success = 0
    failed = 0
    failed_ids: list[str] = []
    errors: dict[str, str] = {}
    fx_rate = app.usd_jpy_rate()

    def handle(fetched) -> None:
        nonlocal success, failed
        if fetched.html is None:
            failed += 1
            failed_ids.append(fetched.wallet_id)
            errors[fetched.wallet_id] = fetched.error or "取得に失敗しました"
            app.append_jsonl(app.RUNS_FILE, {
                "schema_version": 1,
                "record_type": "import_event",
                "run_id": run_id,
                "wallet_id": fetched.wallet_id,
                "wallet_name": fetched.name,
                "as_of_date": as_of_date,
                "captured_at": app.now_iso(),
                "status": "error",
                "error": fetched.error,
                "trigger": "launchd",
            })
            LOG.error("Wallet %s failed: %s", fetched.name, fetched.error)
            return

        wallet = next(wallet for wallet in wallets if wallet["wallet_id"] == fetched.wallet_id)
        try:
            record = app.build_snapshot_record(
                wallet,
                fetched.html,
                as_of_date,
                run_id=run_id,
                source="debank_auto_browser",
                fx_usdjpy=fx_rate,
            )
            app.append_jsonl(app.SNAPSHOTS_FILE, record)
            app.append_jsonl(app.RUNS_FILE, {
                "schema_version": 1,
                "record_type": "import_event",
                "run_id": run_id,
                "wallet_id": fetched.wallet_id,
                "wallet_name": fetched.name,
                "as_of_date": as_of_date,
                "captured_at": record["captured_at"],
                "status": "success",
                "trigger": "launchd",
            })
            success += 1
            LOG.info("Wallet %s updated", fetched.name)
        except Exception as exc:  # noqa: BLE001 - continue with other wallets
            failed += 1
            failed_ids.append(fetched.wallet_id)
            errors[fetched.wallet_id] = str(exc)
            LOG.exception("Wallet %s could not be saved: %s", fetched.name, exc)

    fetch_wallets_html(wallets, on_result=handle)
    return success, failed, failed_ids, errors


def update_exchanges(run_id: str, source_ids: set[str] | None = None) -> tuple[int, int, list[str], dict[str, str]]:
    sources = [
        source for source in app.load_sources()
        if source.get("enabled", True) and source.get("credential_ref")
    ]
    if source_ids is not None:
        sources = [source for source in sources if source.get("source_id") in source_ids]
    success = 0
    failed = 0
    failed_ids: list[str] = []
    errors: dict[str, str] = {}
    for source in sources:
        try:
            snapshot = app.build_exchange_snapshot(source)
            snapshot["run_id"] = run_id
            app.append_jsonl(app.PORTFOLIO_SNAPSHOTS_FILE, snapshot)
            app.append_jsonl(app.RUNS_FILE, {
                "schema_version": 2,
                "record_type": "exchange_import_event",
                "run_id": run_id,
                "source_id": source["source_id"],
                "provider": source["provider"],
                "captured_at": snapshot["captured_at"],
                "status": "success",
                "trigger": "launchd",
            })
            success += 1
            LOG.info("Exchange %s updated", source.get("display_name"))
        except Exception as exc:  # noqa: BLE001 - continue with other sources
            failed += 1
            failed_ids.append(source["source_id"])
            errors[source["source_id"]] = str(exc)
            LOG.exception("Exchange %s failed: %s", source.get("display_name"), exc)
    return success, failed, failed_ids, errors


def note_resync_check_result(error: str | None, state_file: Path = RESYNC_CHECK_STATE_FILE) -> None:
    """Log a failing resync check once per outage instead of once per tick.

    Each tick is its own process, so the count of consecutive failures lives in
    a small state file. While the portal is unreachable (the Mac is offline,
    DNS does not resolve) every tick fails the same way; logging each one
    buried the rest of the log under thousands of identical warnings. The first
    failure is a WARNING, the following ones are silent, and the recovery says
    how many were skipped.
    """
    try:
        state = json.loads(state_file.read_text(encoding="utf-8")) if state_file.exists() else {}
    except (OSError, ValueError):
        state = {}
    failures = int(state.get("failures") or 0) if isinstance(state, dict) else 0
    try:
        if error is None:
            if failures:
                LOG.info("Portal resync check recovered after %d failed checks (failing since %s)", failures, state.get("since"))
                state_file.unlink(missing_ok=True)
            return
        if failures == 0:
            LOG.warning("Could not check for a pending portal resync request: %s (not logged again until it recovers)", error)
            state = {"since": datetime.now().astimezone().isoformat(timespec="seconds")}
        state["failures"] = failures + 1
        state_file.write_text(json.dumps(state), encoding="utf-8")
    except OSError as exc:
        LOG.warning("Could not update %s: %s", state_file.name, exc)


def check_pending_resync_request(portal_url: str) -> str | None:
    """Ask the portal whether its「今すぐ再取得」button has an unfulfilled request.

    Shells out to sync_to_portal.py rather than importing it so the existing
    Keychain-token lookup and retry/timeout handling there is not duplicated.
    A failure here (network, portal down) just means this tick behaves as if
    nothing was requested -- the next tick, a minute later, tries again.
    """
    try:
        result = subprocess.run(
            [sys.executable, str(ROOT / "scripts" / "sync_to_portal.py"), "--check-resync", portal_url],
            check=False, capture_output=True, text=True, timeout=RESYNC_CHECK_SUBPROCESS_TIMEOUT_S,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        note_resync_check_result(str(exc))
        return None
    if result.returncode != 0:
        # The child's stderr is a whole traceback; its last line names the error.
        lines = [line for line in result.stderr.strip().splitlines() if line.strip()]
        note_resync_check_result(lines[-1].strip() if lines else f"exit status {result.returncode}")
        return None
    note_resync_check_result(None)
    return result.stdout.strip() or None


def acknowledge_resync_request(portal_url: str, request_id: str) -> None:
    try:
        result = subprocess.run(
            [sys.executable, str(ROOT / "scripts" / "sync_to_portal.py"), "--fulfill-resync", request_id, portal_url],
            check=False, capture_output=True, text=True, timeout=15,
        )
        if result.returncode != 0:
            LOG.warning("Could not acknowledge the portal resync request: %s", result.stderr.strip())
    except (OSError, subprocess.SubprocessError) as exc:
        LOG.warning("Could not acknowledge the portal resync request: %s", exc)


def load_retry_state(as_of_date: str) -> tuple[set[str] | None, set[str] | None]:
    """Return failed targets from today's earlier attempt, if any.

    A missing or stale state means this is the first attempt of the day and
    all enabled targets should be fetched.
    """
    if not STATE_FILE.exists():
        return None, None
    try:
        state = json.loads(STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        LOG.warning("Could not read retry state; starting a full update")
        return None, None
    if state.get("as_of_date") != as_of_date:
        return None, None
    return set(state.get("failed_wallet_ids", [])), set(state.get("failed_source_ids", []))


def save_retry_state(
    as_of_date: str,
    failed_wallet_ids: list[str],
    failed_source_ids: list[str],
    errors: dict[str, str],
    *,
    last_run_slot: str | None = None,
    portal_sync_pending: bool | None = None,
) -> None:
    previous = {}
    if STATE_FILE.exists():
        try:
            loaded = json.loads(STATE_FILE.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                previous = loaded
        except (OSError, ValueError):
            previous = {}
    STATE_FILE.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "as_of_date": as_of_date,
                "failed_wallet_ids": failed_wallet_ids,
                "failed_source_ids": failed_source_ids,
                "errors": errors,
                "last_run_slot": last_run_slot if last_run_slot is not None else previous.get("last_run_slot"),
                "portal_sync_pending": portal_sync_pending if portal_sync_pending is not None else bool(previous.get("portal_sync_pending")),
                "updated_at": app.now_iso(),
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )


def main() -> int:
    schedule = load_schedule()
    # Slots are matched in the schedule's own timezone, not the Mac's.
    now = schedule_now(schedule)
    force_run = os.environ.get("MANAGE_ASSET_FORCE_RUN") == "1"
    slot = due_slot(schedule, now)
    # Same timezone as the slots, so the "already ran this slot" key and the
    # snapshot's business date cannot disagree. With the UTC window the date
    # matches the local one in both Bangkok and Japan, since the run happens
    # in their morning.
    as_of_date = now.date().isoformat()
    slot_key = f"{as_of_date}T{slot}" if slot else None
    existing_state = {}
    if STATE_FILE.exists():
        try:
            loaded = json.loads(STATE_FILE.read_text(encoding="utf-8"))
            if isinstance(loaded, dict) and loaded.get("as_of_date") == as_of_date:
                existing_state = loaded
        except (OSError, ValueError):
            existing_state = {}
    portal_url = os.environ.get("PORTAL_URL", "").strip()
    # ポータルの「今すぐ再取得」ボタンが押されていれば、設定済みの時間枠外でも
    # このティックで動く。Macが起きている間だけ60秒おきに回ってくる既存の
    # launchdティックに便乗するので、新しい常時ポーリングは増やさない。
    resync_request_id = check_pending_resync_request(portal_url) if portal_url else None
    if not force_run and not resync_request_id and (not schedule.get("enabled", True) or not slot or existing_state.get("last_run_slot") == slot_key):
        # DEBUG, not INFO: this is the outcome of nearly every one of the 1,440
        # ticks a day, and at INFO it was almost half of the log.
        LOG.debug("Outside the scheduled run window; skipping")
        return 0

    lock = acquire_lock()
    if lock is None:
        LOG.warning("Daily update is already running; skipping this run")
        return 0
    try:
        run_id = "run_" + uuid.uuid4().hex[:12]
        # 手動の再取得依頼は、前回失敗分だけでなく全sourceを対象にする
        # ("全体を一括再取得"として依頼されているため)。
        retry_wallet_ids, retry_source_ids = (None, None) if resync_request_id else load_retry_state(as_of_date)
        attempt_label = "manual_resync" if resync_request_id else ("initial" if retry_wallet_ids is None else "retry")
        wallet_success, wallet_failed, failed_wallet_ids, wallet_errors = update_wallets(
            run_id, as_of_date, retry_wallet_ids
        )
        exchange_success, exchange_failed, failed_source_ids, exchange_errors = update_exchanges(
            run_id, retry_source_ids
        )
        # Read the pending flag from the state left by the PREVIOUS run before
        # overwriting it below. A run that ends up skipping the sync (nothing
        # new, previous sync already succeeded) must persist that same
        # "nothing pending" fact, or the next run reads a stale True and
        # syncs again — which is exactly what an earlier version of this fix
        # did: it always wrote portal_sync_pending=True here regardless of
        # outcome, so skip/sync alternated every other slot instead of
        # settling to skip after the first success.
        should_sync = bool(existing_state.get("portal_sync_pending", True)) or wallet_success > 0 or exchange_success > 0
        save_retry_state(
            as_of_date,
            failed_wallet_ids,
            failed_source_ids,
            {**wallet_errors, **exchange_errors},
            last_run_slot=slot_key,
            portal_sync_pending=should_sync,
        )
        total_failed = wallet_failed + exchange_failed
        LOG.info(
            "Daily update finished (%s): wallets=%d/%d, exchanges=%d/%d, retry_targets=%d",
            attempt_label,
            wallet_success, wallet_success + wallet_failed,
            exchange_success, exchange_success + exchange_failed,
            total_failed,
        )
        portal_sync_failed = False
        if portal_url and not should_sync:
            LOG.info("Portal sync skipped: no new data since the last successful sync")
        if portal_url and should_sync:
            try:
                result = subprocess.run(
                    [sys.executable, str(ROOT / "scripts" / "sync_to_portal.py"), portal_url],
                    check=False,
                    capture_output=True,
                    text=True,
                    timeout=PORTAL_SYNC_SUBPROCESS_TIMEOUT_S,
                )
                if result.returncode:
                    portal_sync_failed = True
                    LOG.warning("Portal sync failed: %s", result.stderr.strip() or result.stdout.strip())
                else:
                    LOG.info("Portal sync completed: %s", result.stdout.strip())
                    save_retry_state(
                        as_of_date,
                        failed_wallet_ids,
                        failed_source_ids,
                        {**wallet_errors, **exchange_errors},
                        last_run_slot=slot_key,
                        portal_sync_pending=False,
                    )
            except subprocess.TimeoutExpired:
                portal_sync_failed = True
                LOG.warning("Portal sync did not finish within %d seconds and was stopped", PORTAL_SYNC_SUBPROCESS_TIMEOUT_S)
            except (OSError, subprocess.SubprocessError) as exc:
                portal_sync_failed = True
                LOG.warning("Portal sync could not start: %s", exc)
        if resync_request_id:
            # 一度取り組んだら依頼を消す。全件成功したかどうかは問わない --
            # 失敗したsourceは通常の失敗分として次のスケジュール枠で再試行される。
            acknowledge_resync_request(portal_url, resync_request_id)
        return 1 if total_failed or portal_sync_failed else 0
    finally:
        fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
        lock.close()


if __name__ == "__main__":
    raise SystemExit(main())
