import { describe, expect, test } from "vitest";
import { exifDateToIso, pickTakenAt, readExif } from "../app/lib/exif.ts";

/** 撮影時刻・オフセット・GPS(13°45'30"N、100°30'0"E)だけを持つ、最小の TIFF(EXIF の中身) */
function tiffBytes({ date = "2026:12:01 12:34:56", offset = "+07:00", withGps = true, big = false } = {}) {
  const tiff = new ArrayBuffer(260);
  const view = new DataView(tiff);
  const little = !big;
  const u16 = (at, value) => view.setUint16(at, value, little);
  const u32 = (at, value) => view.setUint32(at, value, little);
  const ascii = (at, text) => [...text].forEach((char, index) => view.setUint8(at + index, char.charCodeAt(0)));
  ascii(0, big ? "MM" : "II");
  u16(2, 42);
  u32(4, 8);
  // IFD0: ExifIFD へのポインタと、GPS IFD へのポインタ
  u16(8, withGps ? 2 : 1);
  [[0x8769, 38], ...(withGps ? [[0x8825, 68]] : [])].forEach(([tag, pointer], index) => {
    const at = 10 + index * 12;
    u16(at, tag); u16(at + 2, 4); u32(at + 4, 1); u32(at + 8, pointer);
  });
  // ExifIFD(38): DateTimeOriginal と OffsetTimeOriginal
  u16(38, 2);
  u16(40, 0x9003); u16(42, 2); u32(44, 20); u32(48, 122);
  u16(52, 0x9011); u16(54, 2); u32(56, 7); u32(60, 142);
  // GPS IFD(68)
  u16(68, 4);
  u16(70, 1); u16(72, 2); u32(74, 2); ascii(78, "N");
  u16(82, 2); u16(84, 5); u32(86, 3); u32(90, 149);
  u16(94, 3); u16(96, 2); u32(98, 2); ascii(102, "E");
  u16(106, 4); u16(108, 5); u32(110, 3); u32(114, 173);
  ascii(122, date);
  ascii(142, offset);
  [[13, 1], [45, 1], [30, 1]].forEach(([n, d], index) => { u32(149 + index * 8, n); u32(153 + index * 8, d); });
  [[100, 1], [30, 1], [0, 1]].forEach(([n, d], index) => { u32(173 + index * 8, n); u32(177 + index * 8, d); });
  return tiff;
}

/** その TIFF を APP1 に入れた、最小の JPEG */
function jpegWithExif(options = {}) {
  const tiff = tiffBytes(options);
  const header = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0, 0]);
  const app1Length = 2 + header.length + tiff.byteLength;
  const bytes = new Uint8Array(2 + 2 + 2 + header.length + tiff.byteLength + 2);
  bytes.set([0xff, 0xd8, 0xff, 0xe1, app1Length >> 8, app1Length & 0xff], 0);
  bytes.set(header, 6);
  bytes.set(new Uint8Array(tiff), 6 + header.length);
  bytes.set([0xff, 0xd9], bytes.length - 2);
  return bytes.buffer;
}

describe("readExif", () => {
  test("reads the capture time with its offset, and the GPS position", () => {
    const info = readExif(jpegWithExif());
    expect(info.takenAt).toBe("2026-12-01T12:34:56+07:00");
    expect(info.lat).toBeCloseTo(13.758333, 5);
    expect(info.lng).toBeCloseTo(100.5, 5);
  });

  test("reads a big-endian EXIF the same way", () => {
    expect(readExif(jpegWithExif({ big: true })).takenAt).toBe("2026-12-01T12:34:56+07:00");
  });

  test("uses the app's time zone when the file has no offset, and the file's own offset when it has one", () => {
    expect(readExif(jpegWithExif({ offset: "" })).takenAt).toBe("2026-12-01T12:34:56+07:00");
    expect(readExif(jpegWithExif({ offset: "+09:00" })).takenAt).toBe("2026-12-01T12:34:56+09:00");
  });

  test("a file without GPS gives no position", () => {
    const info = readExif(jpegWithExif({ withGps: false }));
    expect(info.takenAt).toBe("2026-12-01T12:34:56+07:00");
    expect(info.lat).toBeNull();
    expect(info.lng).toBeNull();
  });

  test("returns nothing for a file that is not a JPEG or is cut off, without throwing", () => {
    const empty = { takenAt: null, lat: null, lng: null };
    expect(readExif(new ArrayBuffer(0))).toEqual(empty);
    expect(readExif(new TextEncoder().encode("not a jpeg").buffer)).toEqual(empty);
    expect(readExif(jpegWithExif().slice(0, 60))).toEqual(empty);
  });
});

/** HEIC(iPhone)に見立てたファイル: 箱の見出しのあとに、EXIF の印("Exif\0\0")と TIFF が入っている */
function heicWithExif(options = {}) {
  const head = new TextEncoder().encode("\0\0\0\x18ftypheic\0\0\0\0mif1heic" + "x".repeat(200));
  const tiff = new Uint8Array(tiffBytes(options));
  const bytes = new Uint8Array(head.length + 10 + tiff.length);
  bytes.set(head, 0);
  bytes.set([0, 0, 0, 6, 0x45, 0x78, 0x69, 0x66, 0, 0], head.length);
  bytes.set(tiff, head.length + 10);
  return bytes.buffer;
}

describe("readExif on a HEIC file", () => {
  test("finds the EXIF by its marker and reads the time and position", () => {
    const info = readExif(heicWithExif());
    expect(info.takenAt).toBe("2026-12-01T12:34:56+07:00");
    expect(info.lat).toBeCloseTo(13.758333, 5);
    expect(readExif(heicWithExif({ big: true })).takenAt).toBe("2026-12-01T12:34:56+07:00");
  });

  test("an Exif marker that is not followed by a TIFF header is ignored", () => {
    const fake = new TextEncoder().encode("hello Exif\0\0 not a tiff header").buffer;
    expect(readExif(fake)).toEqual({ takenAt: null, lat: null, lng: null });
  });
});

describe("pickTakenAt", () => {
  const NOW = new Date("2026-12-01T12:00:00+07:00");
  test("prefers the photo's own capture time", () => {
    expect(pickTakenAt("2026-12-01T11:20:00+07:00", NOW.getTime() - 1000, NOW)).toEqual({ at: new Date("2026-12-01T11:20:00+07:00"), source: "exif" });
  });
  test("falls back to the file's time, but not one from the future or days ago", () => {
    const fileTime = NOW.getTime() - 40 * 60_000;
    expect(pickTakenAt(null, fileTime, NOW)).toEqual({ at: new Date(fileTime), source: "file" });
    expect(pickTakenAt(null, NOW.getTime() + 3600_000, NOW).source).toBe("now");
    expect(pickTakenAt(null, NOW.getTime() - 3 * 86_400_000, NOW).source).toBe("now");
    expect(pickTakenAt(null, null, NOW)).toEqual({ at: NOW, source: "now" });
  });
  test("a capture time in the future (a wrong camera clock) is not used", () => {
    expect(pickTakenAt("2026-12-02T12:00:00+07:00", null, NOW).source).toBe("now");
  });
});

describe("exifDateToIso", () => {
  test("rejects a date it cannot read", () => {
    expect(exifDateToIso("2026-12-01 12:34:56", null)).toBeNull();
    expect(exifDateToIso("2026:13:45 99:00:00", null)).toBeNull();
  });
});
