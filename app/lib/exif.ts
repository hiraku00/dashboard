/** JPEG の EXIF から、撮影時刻と位置(GPS)だけを読む。I/O の無い純関数(ブラウザの縮小の前に、元のファイルへ掛ける)。
 *  読めない・無いものは null。壊れたファイルでも例外にはしない。 */

import { mealLocalToIso } from "./meal-time.ts";

export type ExifInfo = { takenAt: string | null; lat: number | null; lng: number | null };

const EMPTY: ExifInfo = { takenAt: null, lat: null, lng: null };
const TAG_EXIF_IFD = 0x8769;
const TAG_GPS_IFD = 0x8825;
const TAG_DATE_ORIGINAL = 0x9003;
const TAG_OFFSET_ORIGINAL = 0x9011;

type Reader = { view: DataView; little: boolean; tiff: number };

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1 };

type Entry = { type: number; count: number; valueOffset: number };

function readIfd(reader: Reader, ifdOffset: number): Map<number, Entry> {
  const { view, little, tiff } = reader;
  const entries = new Map<number, Entry>();
  const start = tiff + ifdOffset;
  if (start + 2 > view.byteLength) return entries;
  const count = view.getUint16(start, little);
  for (let index = 0; index < count && index < 200; index += 1) {
    const at = start + 2 + index * 12;
    if (at + 12 > view.byteLength) break;
    const type = view.getUint16(at + 2, little);
    const length = view.getUint32(at + 4, little);
    const size = (TYPE_SIZE[type] ?? 1) * length;
    // 4バイトに収まる値はエントリの中、それより大きい値は TIFF の先頭からのオフセットの先にある
    const valueOffset = size <= 4 ? at + 8 : tiff + view.getUint32(at + 8, little);
    entries.set(view.getUint16(at, little), { type, count: length, valueOffset });
  }
  return entries;
}

function readAscii(reader: Reader, entry: Entry | undefined): string | null {
  if (!entry || entry.type !== 2 || entry.valueOffset + entry.count > reader.view.byteLength) return null;
  let text = "";
  for (let index = 0; index < entry.count; index += 1) {
    const code = reader.view.getUint8(entry.valueOffset + index);
    if (code === 0) break;
    text += String.fromCharCode(code);
  }
  return text;
}

function readRationals(reader: Reader, entry: Entry | undefined, count: number): number[] | null {
  if (!entry || entry.type !== 5 || entry.count < count || entry.valueOffset + count * 8 > reader.view.byteLength) return null;
  const values: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const numerator = reader.view.getUint32(entry.valueOffset + index * 8, reader.little);
    const denominator = reader.view.getUint32(entry.valueOffset + index * 8 + 4, reader.little);
    if (denominator === 0) return null;
    values.push(numerator / denominator);
  }
  return values;
}

function coordinate(reader: Reader, gps: Map<number, Entry>, refTag: number, valueTag: number, negativeRef: string, limit: number): number | null {
  const ref = readAscii(reader, gps.get(refTag));
  const parts = readRationals(reader, gps.get(valueTag), 3);
  if (!ref || !parts) return null;
  const degrees = parts[0] + parts[1] / 60 + parts[2] / 3600;
  const signed = ref.toUpperCase().startsWith(negativeRef) ? -degrees : degrees;
  return Math.abs(signed) <= limit ? Math.round(signed * 1e6) / 1e6 : null;
}

/** "2026:12:01 12:34:56" と "+07:00" から、"2026-12-01T12:34:56+07:00"。オフセットが無ければ defaultOffset(既定は、その日の滞在先の時差。meal-time.ts) */
export function exifDateToIso(date: string, offset: string | null, defaultOffset?: string): string | null {
  const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(date.trim());
  if (!match) return null;
  const zone = offset && /^[+-]\d{2}:\d{2}$/.test(offset.trim()) ? offset.trim() : defaultOffset;
  const local = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}`;
  const iso = zone ? `${local}${zone}` : mealLocalToIso(local);
  return Number.isNaN(new Date(iso).getTime()) ? null : iso;
}

/** TIFF の先頭(バイト順の "II" / "MM")から、撮影時刻と位置を読む */
function parseTiff(view: DataView, tiff: number, defaultOffset?: string): ExifInfo {
  const order = view.getUint16(tiff);
  const little = order === 0x4949;
  if (!little && order !== 0x4d4d) return EMPTY;
  const reader: Reader = { view, little, tiff };
  const root = readIfd(reader, view.getUint32(tiff + 4, little));
  const exifPointer = root.get(TAG_EXIF_IFD);
  const gpsPointer = root.get(TAG_GPS_IFD);
  const exif = exifPointer ? readIfd(reader, view.getUint32(exifPointer.valueOffset, little)) : new Map<number, Entry>();
  const gps = gpsPointer ? readIfd(reader, view.getUint32(gpsPointer.valueOffset, little)) : new Map<number, Entry>();
  const date = readAscii(reader, exif.get(TAG_DATE_ORIGINAL));
  return {
    takenAt: date ? exifDateToIso(date, readAscii(reader, exif.get(TAG_OFFSET_ORIGINAL)), defaultOffset) : null,
    lat: coordinate(reader, gps, 1, 2, "S", 90),
    lng: coordinate(reader, gps, 3, 4, "W", 180),
  };
}

/** JPEG の APP1 から、EXIF の TIFF の位置を探す。JPEG でなければ -1 */
function jpegTiffOffset(view: DataView): number {
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return -1;
  let position = 2;
  while (position + 4 <= view.byteLength) {
    if (view.getUint8(position) !== 0xff) return -1;
    const marker = view.getUint8(position + 1);
    const length = view.getUint16(position + 2);
    if (marker === 0xda || marker === 0xd9) return -1;
    // APP1 の "Exif\0\0"
    if (marker === 0xe1 && position + 10 <= view.byteLength && view.getUint32(position + 4) === 0x45786966 && view.getUint16(position + 8) === 0) return position + 10;
    position += 2 + length;
  }
  return -1;
}

/** HEIC(iPhone の写真)など JPEG 以外: ファイルの先頭から "Exif\0\0" に続く TIFF の見出しを探す。
 *  HEIC の EXIF は箱(ISOBMFF)の中にそのまま入っているので、箱の構造を読まずに印で見つけられる。先頭の SCAN_BYTES だけを見る */
const SCAN_BYTES = 2 * 1024 * 1024;
function scannedTiffOffset(view: DataView): number {
  const end = Math.min(view.byteLength, SCAN_BYTES) - 10;
  for (let at = 0; at < end; at += 1) {
    if (view.getUint32(at) !== 0x45786966 || view.getUint16(at + 4) !== 0) continue;
    const order = view.getUint32(at + 6);
    // "II*\0" か "MM\0*"
    if (order === 0x49492a00 || order === 0x4d4d002a) return at + 6;
  }
  return -1;
}

export function readExif(buffer: ArrayBuffer, defaultOffset?: string): ExifInfo {
  try {
    const view = new DataView(buffer);
    const jpeg = jpegTiffOffset(view);
    if (jpeg >= 0) return parseTiff(view, jpeg, defaultOffset);
    const scanned = scannedTiffOffset(view);
    if (scanned >= 0) return parseTiff(view, scanned, defaultOffset);
  } catch {
    // 壊れた EXIF は、無いものとして扱う
  }
  return EMPTY;
}

export type TakenAtSource = "exif" | "file" | "now";

/** 食べた時刻の候補: 写真の撮影時刻(EXIF) → ファイルの更新日時 → いま、の順。
 *  ファイルの日時は、未来・2日より前のものは使わない(コピーし直したファイルの日時など、撮った時刻と関係ないことがある)。 */
export function pickTakenAt(exifTakenAt: string | null, fileLastModified: number | null, now: Date): { at: Date; source: TakenAtSource } {
  if (exifTakenAt) {
    const at = new Date(exifTakenAt);
    if (!Number.isNaN(at.getTime()) && at.getTime() <= now.getTime() + 60_000) return { at, source: "exif" };
  }
  if (fileLastModified && fileLastModified <= now.getTime() + 60_000 && fileLastModified >= now.getTime() - 2 * 86_400_000) {
    return { at: new Date(fileLastModified), source: "file" };
  }
  return { at: now, source: "now" };
}
