/** 写真をブラウザで縮小して JPEG にする(クライアントだけで使う。Worker は画像のエンコードをしない)。
 *  長辺を MAX_EDGE に収める。Claude に渡すと、これより大きい画像は API 側で縮められるだけなので、最初からこの大きさにする。
 *  向き(EXIF の Orientation)は、描くときに直す。 */

import { MAX_PHOTO_BYTES } from "./meal-input.ts";

const MAX_EDGE = 1568;
const QUALITIES = [0.85, 0.7, 0.55];

type Drawable = { source: CanvasImageSource; width: number; height: number; close?: () => void };

async function decode(file: Blob): Promise<Drawable> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      // 古いブラウザや読めない形式は、下の <img> での読み込みに任せる
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return { source: image, width: image.naturalWidth, height: image.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

/** 縮小した JPEG を返す。読めない画像・縮小しても上限に収まらない画像は、理由を添えて例外にする */
export async function resizeToJpeg(file: Blob): Promise<Blob> {
  const drawable = await decode(file).catch(() => {
    throw new Error("この写真は読み込めませんでした。");
  });
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(drawable.width, drawable.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(drawable.width * scale));
    canvas.height = Math.max(1, Math.round(drawable.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("この端末では写真を縮小できませんでした。");
    context.drawImage(drawable.source, 0, 0, canvas.width, canvas.height);
    for (const quality of QUALITIES) {
      const blob = await toBlob(canvas, quality);
      if (blob && blob.size <= MAX_PHOTO_BYTES) return blob;
    }
    throw new Error("写真が大きすぎて、縮小しても送れませんでした。");
  } finally {
    drawable.close?.();
  }
}
