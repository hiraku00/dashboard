import { describe, expect, test } from "vitest";
import { extractMapLink, isGoogleMapsUrl, isShortMapsUrl, parseGoogleMapsUrl } from "../app/lib/map-link.ts";
import { normalizeMealFields, normalizePlaceUrl } from "../app/lib/meal-input.ts";

const LONG = "https://www.google.com/maps/place/%E0%B8%A3%E0%B9%89%E0%B8%B2%E0%B8%99%E0%B8%9B%E0%B9%89%E0%B8%B2+Gapao/@13.7563,100.5018,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d13.75631!4d100.50189?entry=ttu";

describe("extractMapLink", () => {
  test("takes the link out of Google Maps' share text, with the first line as the name", () => {
    expect(extractMapLink("ร้านป้า Gapao\n123 Sukhumvit Rd\nhttps://maps.app.goo.gl/AbC123")).toEqual({ url: "https://maps.app.goo.gl/AbC123", nameHint: "ร้านป้า Gapao" });
  });
  test("a bare link has no name", () => {
    expect(extractMapLink("  https://maps.app.goo.gl/AbC123  ")).toEqual({ url: "https://maps.app.goo.gl/AbC123", nameHint: "" });
  });
  test("drops punctuation stuck to the end of the link", () => {
    expect(extractMapLink("ここ(https://maps.app.goo.gl/AbC123)。").url).toBe("https://maps.app.goo.gl/AbC123");
  });
  test("no link, or a non-web link, gives no URL", () => {
    expect(extractMapLink("ร้านป้า").url).toBeNull();
    expect(extractMapLink("javascript:alert(1)").url).toBeNull();
  });
});

describe("isGoogleMapsUrl / isShortMapsUrl", () => {
  test.each([
    ["https://maps.app.goo.gl/AbC123", true, true],
    ["https://goo.gl/maps/AbC123", true, true],
    ["https://www.google.com/maps/place/x", true, false],
    ["https://www.google.co.th/maps/place/x", true, false],
    ["https://maps.google.com/?q=1,2", true, false],
    ["https://www.google.com/search?q=x", false, false],
    ["https://goo.gl/other", false, false],
    ["http://maps.app.goo.gl/AbC123", false, false],
    ["https://maps.app.goo.gl.evil.example/x", false, false],
    ["https://evil.example/maps/place/x", false, false],
  ])("%s → maps %s, short %s", (url, maps, short) => {
    expect(isGoogleMapsUrl(url)).toBe(maps);
    expect(isShortMapsUrl(url)).toBe(short);
  });
});

describe("parseGoogleMapsUrl", () => {
  test("reads the place name and the pin position (not the map centre)", () => {
    expect(parseGoogleMapsUrl(LONG)).toEqual({ name: "ร้านป้า Gapao", lat: 13.75631, lng: 100.50189 });
  });
  test("falls back to the map centre, then to q=", () => {
    expect(parseGoogleMapsUrl("https://www.google.com/maps/place/Cafe/@13.1,100.2,17z")).toEqual({ name: "Cafe", lat: 13.1, lng: 100.2 });
    expect(parseGoogleMapsUrl("https://maps.google.com/?q=13.5,100.6")).toEqual({ name: null, lat: 13.5, lng: 100.6 });
    expect(parseGoogleMapsUrl("https://maps.google.com/?q=Siam+Paragon")).toEqual({ name: "Siam Paragon", lat: null, lng: null });
  });
  test("a broken URL gives nothing", () => {
    expect(parseGoogleMapsUrl("not a url")).toEqual({ name: null, lat: null, lng: null });
  });
});

describe("place URL on a meal", () => {
  test("normalizePlaceUrl keeps http(s) links and rejects others", () => {
    expect(normalizePlaceUrl("")).toBe("");
    expect(normalizePlaceUrl(undefined)).toBe("");
    expect(normalizePlaceUrl(" https://maps.app.goo.gl/AbC123 ")).toBe("https://maps.app.goo.gl/AbC123");
    expect(normalizePlaceUrl("javascript:alert(1)")).toBeNull();
    expect(normalizePlaceUrl(`https://x.example/${"a".repeat(600)}`)).toBeNull();
    expect(normalizePlaceUrl(5)).toBeNull();
  });
  test("a meal keeps the link when eaten out, drops it at home, and refuses a bad one", () => {
    const now = new Date("2026-12-01T06:00:00Z");
    const base = { eatenAt: "2026-12-01T12:00:00+07:00", mealType: "lunch", placeKind: "out", placeName: "ร้านป้า", placeUrl: "https://maps.app.goo.gl/AbC123" };
    expect(normalizeMealFields(base, now).fields.placeUrl).toBe("https://maps.app.goo.gl/AbC123");
    expect(normalizeMealFields({ ...base, placeKind: "home" }, now).fields.placeUrl).toBe("");
    expect(normalizeMealFields({ ...base, placeUrl: "data:text/html,x" }, now).ok).toBe(false);
  });
});
