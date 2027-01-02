#!/usr/bin/env python3
"""取得結果の正規化と、JSONL・Keychain の読み書き。scripts/ の同期が使う部品で、単独では動かさない。"""

from __future__ import annotations

import hashlib
import json
import logging
from logging.handlers import RotatingFileHandler
import re
import subprocess
import sys
import threading
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path

from bs4 import BeautifulSoup
from exchange import CONNECTORS, usd_jpy_rate


ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
DATA.mkdir(exist_ok=True)
# app.log is capped (5MB x 3 backups) -- it used to grow without limit. The
# console handler is only for a terminal: under launchd stderr is redirected
# to data/launchd.stderr.log, which nothing rotates and which would otherwise
# receive a second copy of every line.
_log_handlers: list[logging.Handler] = [
    RotatingFileHandler(DATA / "app.log", maxBytes=5 * 1024 * 1024, backupCount=3, encoding="utf-8")
]
if sys.stderr is not None and sys.stderr.isatty():
    _log_handlers.append(logging.StreamHandler())
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
    handlers=_log_handlers,
)
WALLETS_FILE = DATA / "wallets.json"
SNAPSHOTS_FILE = DATA / "snapshots.jsonl"
RUNS_FILE = DATA / "runs.jsonl"
SOURCES_FILE = DATA / "sources.json"
PORTFOLIO_SNAPSHOTS_FILE = DATA / "portfolio-snapshots.jsonl"
LOCK = threading.Lock()


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    records = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            records.append(json.loads(line))
    return records


def append_jsonl(path: Path, record: dict) -> None:
    with LOCK:
        with path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n")


def load_wallets() -> list[dict]:
    if not WALLETS_FILE.exists():
        return []
    return json.loads(WALLETS_FILE.read_text(encoding="utf-8")).get("wallets", [])


def load_sources() -> list[dict]:
    if not SOURCES_FILE.exists():
        return []
    return json.loads(SOURCES_FILE.read_text(encoding="utf-8")).get("sources", [])


def keychain_service(source_id: str) -> str:
    return f"manage-asset/{source_id}"


def load_credentials(source_id: str) -> dict:
    try:
        result = subprocess.run(
            ["security", "find-generic-password", "-a", "local-user", "-s", keychain_service(source_id), "-w"],
            check=True, capture_output=True, text=True,
        )
        return json.loads(result.stdout)
    except (FileNotFoundError, subprocess.CalledProcessError, json.JSONDecodeError) as exc:
        raise ValueError("API認証情報がKeychainに見つかりません。登録の手順は collector/README.md にあります") from exc


def latest_portfolio_snapshots() -> list[dict]:
    latest: dict[str, dict] = {}
    for record in read_jsonl(PORTFOLIO_SNAPSHOTS_FILE):
        latest[record["source_id"]] = record
    return list(latest.values())


def snapshot_total(positions: list[dict]) -> dict:
    gross = Decimal("0")
    liability = Decimal("0")
    unpriced = 0
    for position in positions:
        value = position.get("asset_usd_value", position.get("usd_value"))
        if value is None:
            unpriced += 1
            continue
        amount = Decimal(str(value))
        gross += amount
        if position.get("liability_usd_value") is not None:
            liability += abs(Decimal(str(position["liability_usd_value"])))
    return {"gross_asset_usd": str(gross), "liability_usd": str(liability), "net_asset_usd": str(gross - liability), "unpriced_count": unpriced}


def build_exchange_snapshot(source: dict) -> dict:
    provider = source.get("provider")
    connector = CONNECTORS.get(provider)
    if not connector:
        raise ValueError("この取引所はまだ実装されていません")
    positions = connector.fetch(load_credentials(source["source_id"]), source["display_name"])
    captured_at = now_iso()
    totals = snapshot_total(positions)
    # $1未満かつ価格未取得の微小残高は、総額の精度に影響しないため
    # 保管場所を「一部未評価」とは扱わない。数量自体はpositionsに保持する。
    # BinanceのETHWのように、数量は返るが価格ペアがなく、現状1 USD未満の
    # 既知の微小残高は警告対象外とする。資産自体は明細に残す。
    ignored_unpriced_dust = {"ETHW"}
    material_unpriced = [
        p for p in positions
        if p.get("usd_value") is None
        and p.get("symbol") not in ignored_unpriced_dust
        and Decimal(str(p.get("quantity", "0"))) > 0
    ]
    warnings = []
    if material_unpriced:
        warnings.append("USD価格を取得できない資産は総額に含めていません")
    fx_usdjpy = usd_jpy_rate()
    return {
        "schema_version": 2,
        "record_type": "portfolio_snapshot",
        "snapshot_id": "snap_" + uuid.uuid4().hex[:16],
        "run_id": "run_" + uuid.uuid4().hex[:12],
        "source_id": source["source_id"],
        "source_type": "exchange",
        "provider": provider,
        "account_id": source["source_id"],
        "account_name": source["display_name"],
        "captured_at": captured_at,
        "effective_at": captured_at,
        "as_of_date": date.today().isoformat(),
        "status": "success",
        "valuation_currency": "USD",
        "fx_usdjpy": float(fx_usdjpy) if fx_usdjpy is not None else None,
        "positions": positions,
        "totals": totals,
        "connector": {"name": provider, "version": "1.0.0"},
        "quality": {"coverage": source.get("account_scope", "spot"), "warnings": warnings},
    }


def normalize_address(value: str) -> str:
    value = (value or "").strip().lower()
    if not re.fullmatch(r"0x[0-9a-f]{40}", value):
        raise ValueError("EVMアドレス形式ではありません")
    return value


def parse_money(text: str) -> str | None:
    """Return a display-safe numeric string, preserving small-value markers."""
    text = " ".join((text or "").split())
    match = re.search(r"(?:\$|USD\s*)([0-9][0-9,]*(?:\.[0-9]+)?)", text)
    if not match:
        return None
    return match.group(1).replace(",", "")


def parse_quantity(text: str) -> str | None:
    """Parse plain decimal quantities; return None for compact subscript notation."""
    text = " ".join((text or "").split()).replace(",", "")
    if not text or any(ch in text for ch in "₀₁₂₃₄₅₆₇₈₉"):
        return None
    match = re.fullmatch(r"([0-9]+(?:\.[0-9]+)?)\s*[A-Za-z0-9]*", text)
    if not match:
        return None
    return match.group(1)


def parse_protocol_assets(panel) -> list[dict]:
    assets = []
    for row in panel.select('[class*="table_contentRow__"]'):
        cells = row.find_all("div", recursive=False)
        if len(cells) < 4:
            continue
        asset_symbol = " ".join(cells[0].get_text(" ", strip=True).split())
        balance_token = " ".join(cells[1].get_text(" ", strip=True).split())
        amount_text = " ".join(cells[2].get_text(" ", strip=True).split())
        usd_text = " ".join(cells[3].get_text(" ", strip=True).split())
        amount_match = re.search(r"([0-9][0-9,]*(?:\.[0-9]+)?)\s*([A-Za-z0-9]+)?", amount_text.replace(",", ""))
        assets.append({
            "asset_symbol": asset_symbol or None,
            "balance_token_symbol": balance_token or None,
            "amount_display": amount_text or None,
            "amount_value": amount_match.group(1).replace(",", "") if amount_match else parse_quantity(amount_text),
            "amount_unit_symbol": amount_match.group(2) if amount_match and amount_match.group(2) else (balance_token or None),
            "usd_value_display": usd_text or None,
            "usd_value": parse_money(usd_text),
        })
    return assets


def parse_html(html: str) -> dict:
    if not html or len(html) > 5_000_000:
        raise ValueError("HTMLが空、またはサイズ上限を超えています")
    soup = BeautifulSoup(html, "html.parser")

    address_node = soup.select_one('[class*="HeaderInfo_address__"]')
    address_match = re.search(r"0x[0-9a-fA-F]{40}", address_node.get_text() if address_node else "")
    if not address_match:
        address_match = re.search(r"0x[0-9a-fA-F]{40}", html)
    if not address_match:
        raise ValueError("HTMLからウォレットアドレスを検出できません")
    address = normalize_address(address_match.group(0))

    total_node = soup.select_one('[class*="HeaderInfo_totalAssetInner__"]')
    total_text = ""
    if total_node:
        # change percent is nested in this element; use the first dollar value.
        total_text = total_node.get_text(" ", strip=True)
    total_usd = parse_money(total_text)
    if total_usd is None:
        raise ValueError("HTMLから総資産額を検出できません")

    change_node = soup.select_one('[class*="HeaderInfo_changePercent__"]')
    change = change_node.get_text(" ", strip=True) if change_node else None

    chains = []
    for node in soup.select('[class*="AssetsOnChain_item__"][data-chain]'):
        name_node = node.select_one('[class*="AssetsOnChain_chainName__"]')
        value_node = node.select_one('[class*="AssetsOnChain_usdValue__"]')
        if name_node and value_node:
            chains.append({
                "chain_id": node.get("data-chain"),
                "name": name_node.get_text(" ", strip=True),
                "usd_value": parse_money(value_node.get_text(" ", strip=True)),
            })

    headers = [x.get_text(" ", strip=True) for x in soup.select(".db-table-headerItem")]
    header_index = {name.lower(): i for i, name in enumerate(headers)}
    tokens = []
    for row in soup.select(".db-table-row"):
        cells = [c.get_text(" ", strip=True) for c in row.select(":scope > .db-table-cell")]
        if not cells or len(cells) < len(headers):
            continue
        link = row.select_one('a[href*="/token/"]')
        token_id = link.get("href") if link else None
        tokens.append({
            "symbol": cells[header_index.get("token", 0)],
            "price_display": cells[header_index.get("price", 1)] if len(cells) > 1 else None,
            "amount_display": cells[header_index.get("amount", 2)] if len(cells) > 2 else None,
            "usd_value_display": cells[header_index.get("usd value", 3)] if len(cells) > 3 else None,
            "asset_ref": token_id,
        })

    protocols = []
    for project in soup.select('div[class*="Project_project__"]'):
        name_node = project.select_one('[class*="ProjectTitle_name__"]')
        value_node = project.select_one(".projectTitle-number")
        if not name_node:
            continue
        panels = []
        for panel in project.select('[class*="Panel_container__"]'):
            panels.append({
                "display_text": " ".join(panel.get_text(" ", strip=True).split()),
                "assets": parse_protocol_assets(panel),
            })
        protocols.append({
            "name": name_node.get_text(" ", strip=True),
            "usd_value": parse_money(value_node.get_text(" ", strip=True)) if value_node else None,
            "panels": panels,
        })

    return {
        "address": address,
        "total_usd": total_usd,
        "change_display": change,
        "chains": chains,
        "tokens": tokens,
        "protocols": protocols,
        "parser_version": "1.0.0",
    }


def build_snapshot_record(
    wallet: dict,
    html: str,
    as_of_date: str,
    run_id: str | None = None,
    source: str = "debank_html_clipboard",
    fx_usdjpy: Decimal | None = None,
) -> dict:
    """Parse DeBank HTML for a wallet and assemble the JSONL snapshot record.

    Shared by the manual clipboard-import endpoint and the automated
    bulk-fetch endpoint so both paths validate and serialize identically.
    """
    parsed = parse_html(html)
    if normalize_address(wallet["address"]) != parsed["address"]:
        raise ValueError("HTMLのアドレスと選択したウォレットが一致しません")
    run_id = run_id or "run_" + uuid.uuid4().hex[:12]
    captured_at = now_iso()
    return {
        "schema_version": 1,
        "record_type": "wallet_snapshot",
        "run_id": run_id,
        "wallet_id": wallet["wallet_id"],
        "wallet_name": wallet.get("name"),
        "address": parsed["address"],
        "as_of_date": as_of_date,
        "captured_at": captured_at,
        "fx_usdjpy": float(fx_usdjpy) if fx_usdjpy is not None else None,
        "source": source,
        "input_sha256": hashlib.sha256(html.encode()).hexdigest(),
        **parsed,
    }


def latest_snapshots() -> list[dict]:
    records = read_jsonl(SNAPSHOTS_FILE)
    latest = {}
    for record in records:
        latest[record["wallet_id"]] = record
    return list(latest.values())
