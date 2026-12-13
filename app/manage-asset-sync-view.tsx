"use client";

import { useEffect, useRef, useState } from "react";
import type { AssetRow } from "@/app/lib/manage-asset-core";
import { formatDate } from "@/app/lib/manage-asset-format";

// completed_with_errors は、いくつかの source が保存されないまま終わった同期（app/lib/sync-summary.ts）。
// 以前は表示名が無く、英語の状態名がそのまま画面に出ていた。
const statusLabels: Record<string, string> = { started: "実行中", completed: "完了", completed_with_errors: "一部失敗", failed: "失敗" };

/** データ更新のAPI取得そのものは読み取り専用（取引所追加・認証情報変更・ウォレット
 *  編集はMac側アプリだけが書き込む）。「今すぐ再取得」ボタンだけは例外で、/api/
 *  manage-asset/sync に依頼(request_resync)を書き込む -- APIキーはMacのKeychain
 *  にしかないので、ここで書けるのは「依頼した事実」だけ。Mac側collectorが自分の
 *  60秒ごとのlaunchdティックでこの依頼を見つけ、全source再取得後に
 *  fulfill_resyncで消す。ポーリングはこのポータル側ではなくMac側が持つ。 */
export function SyncView({ latestRun, today, active }: { latestRun: AssetRow | null; today: string; active: boolean }) {
  const [pending, setPending] = useState<{ requested_at?: string } | null>(null);
  const [status, setStatus] = useState<"idle" | "sending" | "error">("idle");
  // 依頼が片付いたあとに取り直した最終同期。無ければサーバーが描いた latestRun を使う。
  const [refreshedRun, setRefreshedRun] = useState<AssetRow | null>(null);
  // 依頼中だったかどうか。「依頼中 → なし」に変わった回が、再取得の終わった回。
  const waiting = useRef(false);
  const run = refreshedRun ?? latestRun;

  // タブが隠れている間はポーリングしない -- このビューは常時マウントされるため
  // （manage-asset-app.tsx参照）、`active`で絞らないと他タブ表示中も15秒おきに
  // 無駄なfetchが走る。
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    // 失敗したら古い表示のまま（再読み込みすれば最新になる）。
    const refreshLatest = () =>
      fetch("/api/manage-asset/sync", { cache: "no-store" })
        .then((response) => (response.ok ? response.json() : null))
        .then((body) => {
          const latest = (body as { latest?: AssetRow | null } | null)?.latest;
          if (!cancelled && latest) setRefreshedRun(latest);
        });
    const check = () =>
      fetch("/api/manage-asset/sync?only=resync", { cache: "no-store" })
        .then((response) => (response.ok ? response.json() : null))
        .then((body) => {
          if (cancelled || !body) return;
          const next = (body as { pendingResyncRequest?: { requested_at?: string } | null }).pendingResyncRequest ?? null;
          setPending(next);
          const finished = waiting.current && !next;
          waiting.current = Boolean(next);
          if (finished) return refreshLatest();
        })
        .catch(() => {});
    check();
    const interval = setInterval(check, 15000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [active]);

  const requestResync = async () => {
    setStatus("sending");
    try {
      const response = await fetch("/api/manage-asset/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "request_resync" }),
      });
      if (!response.ok) throw new Error();
      const body = (await response.json()) as { request?: { requested_at?: string } };
      setPending(body.request ?? null);
      waiting.current = Boolean(body.request);
      setStatus("idle");
    } catch {
      setStatus("error");
    }
  };

  return (
    <section className="asset-panel sync-panel">
      <div className="panel-heading">
        <div>
          <h2>データ更新</h2>
          <span>API取得は現在残高のみです。過去残高は保存済み記録から表示します。</span>
        </div>
      </div>
      <p className="muted-copy">
        外部APIの取得と同期はMac側アプリだけで行います。取引・送金・出金権限のないAPIキーを使い、認証情報はMacのKeychainだけへ保存されます。このポータルには資産スナップショットだけが送られます。
      </p>
      <div className="settings-item sync-request">
        <div>
          <strong>今すぐ再取得</strong>
          <span>Macが起動していれば、1分以内に全保管場所の再取得を始めます。完了まで数分かかります。</span>
        </div>
        <button type="button" className="secondary-button" onClick={requestResync} disabled={status === "sending" || Boolean(pending)}>
          {pending ? "依頼中…" : "今すぐ再取得を依頼"}
        </button>
      </div>
      {status === "error" && <p className="muted-copy status-muted">依頼に失敗しました。もう一度お試しください。</p>}
      {run ? (
        <div className="settings-list">
          <div className="settings-item">
            <div><strong>最終同期</strong><span>{today ? formatDate(run.received_at) : "—"}</span></div>
            <span className={run.status === "completed" ? "status-good" : "status-muted"}>
              {statusLabels[String(run.status)] ?? String(run.status ?? "")}
            </span>
          </div>
          <div className="settings-item">
            <div><strong>対象 / 成功 / 失敗</strong><span>{String(run.source_count ?? 0)} / {String(run.success_count ?? 0)} / {String(run.error_count ?? 0)}</span></div>
          </div>
        </div>
      ) : (
        <p className="muted-copy">まだ同期履歴がありません。</p>
      )}
    </section>
  );
}
