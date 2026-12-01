"""Claude Code の CLI(`claude -p`)で、食事の写真を読ませる。

ログイン済みの Claude のサブスクリプションで動くので、API の従量課金はかからない(使った分はサブスクリプションの使用量に数えられる)。
認証は auto-daily-report の claude_runner.py と同じ: `claude setup-token` で作った長期トークンをキーチェーン
(auto-daily-report-claude-oauth-token)に入れておけば、それを使う。

渡すツールは Read(写真を見る)と Grep(成分表の一覧を引く)だけ。ファイルの書き込み・コマンド実行・Web・MCP は渡さないので、
写真の中の文字や読んだ内容が何を言っても、この Mac のファイルは変わらない。
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

# 量の見積もりは推論を深くするので、1食に数分かかってよい(解析は Mac の裏で進む)
DEFAULT_TIMEOUT = 900
DEFAULT_EFFORT = "high"
KEYCHAIN_SERVICE = "auto-daily-report-claude-oauth-token"
TOKEN_ENV = "CLAUDE_CODE_OAUTH_TOKEN"
TOOLS = "Read,Grep"


class ClaudeError(RuntimeError):
    """claude コマンドが見つからない、失敗した、時間切れになった、結果が読めなかった。"""


def keychain_token() -> str | None:
    try:
        result = subprocess.run(["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"],
                                capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return None
    token = result.stdout.strip()
    return token if result.returncode == 0 and token else None


def build_command(workdir: Path, schema: dict, model: str | None, effort: str | None = DEFAULT_EFFORT) -> list[str]:
    command = [
        "claude", "-p",
        "--output-format", "json",
        "--json-schema", json.dumps(schema, ensure_ascii=False),
        "--tools", TOOLS,
        "--allowedTools", TOOLS,
        "--add-dir", str(workdir),
        "--strict-mcp-config",
        "--no-session-persistence",
    ]
    if model:
        command += ["--model", model]
    if effort:
        command += ["--effort", effort]
    return command


def parse_output(stdout: str) -> tuple[dict, str]:
    """claude の JSON 出力から、構造化された結果と、使ったモデル名を取り出す。"""
    try:
        document = json.loads(stdout)
    except json.JSONDecodeError as exc:
        raise ClaudeError(f"claude の出力が JSON ではありません: {stdout[:200]}") from exc
    if document.get("is_error"):
        raise ClaudeError(f"claude がエラーを返しました: {str(document.get('result'))[:300]}")
    structured = document.get("structured_output")
    if not isinstance(structured, dict):
        raise ClaudeError(f"claude の結果が指定の形ではありませんでした: {str(document.get('result'))[:300]}")
    models = list((document.get("modelUsage") or {}).keys())
    return structured, ", ".join(models)


def run_claude(prompt: str, schema: dict, workdir: Path, model: str | None = None, timeout: int = DEFAULT_TIMEOUT, effort: str | None = DEFAULT_EFFORT) -> tuple[dict, str]:
    """プロンプトを標準入力で渡し、(構造化された結果, モデル名)を返す。workdir には写真と成分表の一覧だけを置く。"""
    if not shutil.which("claude"):
        raise ClaudeError("claude コマンドが見つかりません(Claude Code をインストールしてログインしてください)")
    # ANTHROPIC_API_KEY があると、サブスクリプションではなく API の従量課金で動いてしまう
    env = {key: value for key, value in os.environ.items() if key != "ANTHROPIC_API_KEY"}
    if not env.get(TOKEN_ENV):
        token = keychain_token()
        if token:
            env[TOKEN_ENV] = token
    try:
        result = subprocess.run(build_command(workdir, schema, model, effort), input=prompt, capture_output=True, text=True,
                                timeout=timeout, env=env, cwd=workdir)
    except subprocess.TimeoutExpired as exc:
        raise ClaudeError(f"claude が {timeout} 秒以内に応答しませんでした") from exc
    if result.returncode != 0:
        message = (result.stderr or result.stdout).strip()[:500]
        if "authenticate" in message.lower() or "oauth" in message.lower():
            message += f"\n→ `claude setup-token` で長期トークンを作り、キーチェーンの {KEYCHAIN_SERVICE} に保存してください"
        raise ClaudeError(f"claude が失敗しました(終了コード {result.returncode}): {message}")
    return parse_output(result.stdout)
