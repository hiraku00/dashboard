/** 送られた写真の検証。ブラウザ・アプリで JPEG に縮小して送る約束なので、それ以外は断る。I/O は無い。 */
import { MAX_PHOTO_BYTES } from "./meal-input.ts";

export async function readJpeg(file: unknown): Promise<{ ok: true; bytes: ArrayBuffer } | { ok: false; status: number; error: string }> {
  if (!file || typeof file === "string") return { ok: false, status: 400, error: "写真を付けてください。" };
  const blob = file as Blob;
  if (blob.size > MAX_PHOTO_BYTES) return { ok: false, status: 413, error: `写真は1枚${MAX_PHOTO_BYTES / 1024 / 1024}MBまでです(縮小してから送ってください)。` };
  const bytes = await blob.arrayBuffer();
  const head = new Uint8Array(bytes, 0, Math.min(3, bytes.byteLength));
  if (head.length < 3 || head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) return { ok: false, status: 415, error: "写真はJPEGで送ってください。" };
  return { ok: true, bytes };
}
