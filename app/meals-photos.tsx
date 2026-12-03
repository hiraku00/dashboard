"use client";

import { useRef, useState } from "react";
import { pickTakenAt, readExif, type TakenAtSource } from "./lib/exif";
import { resizeToJpeg } from "./lib/image-resize";
import { MAX_PHOTOS } from "./lib/meal-input";

/** 解析なしで記録する画面(マイメニュー・履歴・検索)の、任意の写真。記録に残すだけで、栄養の計算には使わない */

export type AttachedPhoto = { blob: Blob; url: string; takenAt: Date; source: TakenAtSource };

const rank = (source: TakenAtSource) => (source === "exif" ? 0 : source === "file" ? 1 : 2);

/** onTakenAt には、足したあとの全写真から選んだ「食べた時刻」を渡す(撮影時刻(EXIF)→ ファイルの日時 → いま、の順。写真で記録する画面と同じ) */
export function useAttachedPhotos({ onTakenAt, onError }: { onTakenAt: (takenAt: Date, source: TakenAtSource) => void; onError: (text: string) => void }) {
  const [photos, setPhotos] = useState<AttachedPhoto[]>([]);
  const input = useRef<HTMLInputElement>(null);

  async function add(files: FileList | null) {
    if (!files?.length) return;
    const next: AttachedPhoto[] = [];
    const now = new Date();
    for (const file of [...files].slice(0, Math.max(0, MAX_PHOTOS - photos.length))) {
      try {
        const taken = pickTakenAt(readExif(await file.arrayBuffer()).takenAt, file.lastModified || null, now);
        const blob = await resizeToJpeg(file);
        next.push({ blob, url: URL.createObjectURL(blob), takenAt: taken.at, source: taken.source });
      } catch (error) {
        onError(error instanceof Error ? error.message : "写真を読み込めませんでした。");
      }
    }
    if (input.current) input.current.value = "";
    if (!next.length) return;
    const all = [...photos, ...next];
    const best = [...all].sort((a, b) => rank(a.source) - rank(b.source) || a.takenAt.getTime() - b.takenAt.getTime())[0];
    onTakenAt(best.takenAt, best.source);
    setPhotos(all);
  }

  const remove = (index: number) => setPhotos((current) => { URL.revokeObjectURL(current[index].url); return current.filter((_, at) => at !== index); });
  const clear = () => { photos.forEach((photo) => URL.revokeObjectURL(photo.url)); setPhotos([]); };
  const appendTo = (form: FormData) => photos.forEach((photo, index) => form.append("photo", photo.blob, `meal-${index + 1}.jpg`));

  return { photos, input, add, remove, clear, appendTo };
}

export function AttachedPhotos({ attached, disabled }: { attached: ReturnType<typeof useAttachedPhotos>; disabled?: boolean }) {
  const { photos, input, add, remove } = attached;
  return (
    <div className="ml-photos">
      {photos.map((photo, index) => (
        <div key={photo.url} className="ml-photo">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo.url} alt={`写真${index + 1}`} />
          <button type="button" aria-label={`写真${index + 1}を外す`} disabled={disabled} onClick={() => remove(index)}>×</button>
        </div>
      ))}
      {photos.length < MAX_PHOTOS ? <label className="ml-add-photo"><span aria-hidden="true">＋</span>写真<input ref={input} type="file" accept="image/*" multiple disabled={disabled} onChange={(event) => void add(event.target.files)} /></label> : null}
    </div>
  );
}
