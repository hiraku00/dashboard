"""Portal の API を Service Token で呼ぶ小さなクライアント(標準ライブラリだけ。certifi があれば証明書に使う)。

認証は manage-asset・オプチャと同じ: Client ID は環境変数 PORTAL_SYNC_CLIENT_ID、Client Secret は Keychain の
manage-asset:portal-sync(環境変数 PORTAL_SYNC_TOKEN でも渡せる)。
"""
from __future__ import annotations

import json
import os
import ssl
import subprocess
import time
import urllib.error
import urllib.request
from typing import Callable

KEYCHAIN_SERVICE = "manage-asset:portal-sync"
USER_AGENT = "meals-analyze/1.0"


def keychain_token() -> str:
    value = os.environ.get("PORTAL_SYNC_TOKEN", "").strip()
    if value:
        return value
    service = os.environ.get("PORTAL_SYNC_KEYCHAIN_SERVICE", KEYCHAIN_SERVICE)
    try:
        result = subprocess.run(["security", "find-generic-password", "-a", "local-user", "-s", service, "-w"],
                                check=True, capture_output=True, text=True)
    except (OSError, subprocess.CalledProcessError) as exc:
        raise RuntimeError("Portal同期用Service TokenをmacOS Keychainから取得できませんでした") from exc
    return result.stdout.strip()


def _ssl_context() -> ssl.SSLContext:
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        return ssl.create_default_context()


class PortalError(RuntimeError):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


class Portal:
    def __init__(self, base_url: str | None = None, token: str | None = None, client_id: str | None = None,
                 opener: Callable | None = None):
        self.base_url = (base_url or os.environ.get("PORTAL_URL", "")).rstrip("/")
        if not self.base_url:
            raise RuntimeError("PORTAL_URLを設定してください")
        self.client_id = client_id if client_id is not None else os.environ.get("PORTAL_SYNC_CLIENT_ID", "").strip()
        if not self.client_id:
            raise RuntimeError("PORTAL_SYNC_CLIENT_IDを設定してください")
        self.token = token if token is not None else keychain_token()
        self._opener = opener

    def _open(self, request: urllib.request.Request, timeout: int):
        if self._opener:
            return self._opener(request, timeout)
        return urllib.request.urlopen(request, timeout=timeout, context=_ssl_context())

    def _request(self, method: str, path: str, body: dict | None = None, timeout: int = 60) -> bytes:
        headers = {"CF-Access-Client-Id": self.client_id, "CF-Access-Client-Secret": self.token, "User-Agent": USER_AGENT}
        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        last: Exception | None = None
        for attempt in range(4):
            request = urllib.request.Request(self.base_url + path, data=data, method=method, headers=headers)
            try:
                with self._open(request, timeout) as response:
                    return response.read()
            except urllib.error.HTTPError as exc:
                if exc.code < 500:  # 4xxは再試行しても直らない
                    raise PortalError(f"Portalが拒否しました({exc.code}): {exc.read().decode('utf-8', 'replace')[:300]}", exc.code) from exc
                last = exc
            except (urllib.error.URLError, TimeoutError) as exc:
                last = exc
            if attempt < 3:
                time.sleep(2 ** attempt)
        raise PortalError(f"Portalへの通信に失敗しました: {last}")

    def get_json(self, path: str, timeout: int = 60) -> dict:
        return json.loads(self._request("GET", path, timeout=timeout).decode("utf-8"))

    def get_bytes(self, path: str, timeout: int = 120) -> bytes:
        return self._request("GET", path, timeout=timeout)

    def post_json(self, path: str, body: dict, timeout: int = 60) -> dict:
        return json.loads(self._request("POST", path, body, timeout=timeout).decode("utf-8"))
