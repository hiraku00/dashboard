/** お店の地図リンク(Google マップの共有など)から、URL・店名・座標を取り出す。I/O の無い純関数だけ。
 *
 *  Google マップの「共有」でコピーされるのは、短縮リンク(https://maps.app.goo.gl/…)だけのことも、
 *  「店名\n住所\nhttps://maps.app.goo.gl/…」のような文のこともある。短縮リンクの先(長い URL)は
 *  サーバーが転送をたどって読む(app/api/meals/place-link/route.ts)。長い URL の形は
 *  https://www.google.com/maps/place/<店名>/@<緯度>,<経度>,17z/data=…!3d<緯度>!4d<経度>… */

export const MAX_PLACE_URL = 500;

const URL_PATTERN = /https?:\/\/[^\s<>"']+/i;

/** Google マップのリンクとして扱うホストか(短縮リンクと、各国の google ドメインの /maps) */
export function isGoogleMapsUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  if (host === "maps.app.goo.gl") return true;
  if (host === "goo.gl") return url.pathname.startsWith("/maps");
  if (host === "maps.google.com" || /^maps\.google\.[a-z.]+$/.test(host)) return true;
  if (/^(www\.)?google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(host)) return url.pathname.startsWith("/maps");
  return false;
}

/** 転送をたどる必要がある短縮リンクか */
export function isShortMapsUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return false;
    return url.hostname === "maps.app.goo.gl" || (url.hostname === "goo.gl" && url.pathname.startsWith("/maps"));
  } catch {
    return false;
  }
}

/** 貼られた文から、最初の URL と、URL でない最初の行(店名の候補)を取り出す。URL が無い・http(s) でなければ url は null */
export function extractMapLink(text: string): { url: string | null; nameHint: string } {
  const trimmed = text.trim();
  const match = URL_PATTERN.exec(trimmed);
  let url: string | null = null;
  if (match) {
    // 文の終わりに付いた句読点・括弧は URL に含めない
    const candidate = match[0].replace(/[).,、。」』]+$/, "");
    try {
      const parsed = new URL(candidate);
      if ((parsed.protocol === "https:" || parsed.protocol === "http:") && candidate.length <= MAX_PLACE_URL) url = parsed.toString();
    } catch {
      url = null;
    }
  }
  const nameHint = trimmed
    .split(/\r?\n/)
    .map((line) => line.replace(URL_PATTERN, "").trim())
    .find((line) => line.length > 0 && line.length <= 100) ?? "";
  return { url, nameHint };
}

const coordinate = (value: string | undefined, limit: number) => {
  const number = Number(value);
  return value !== undefined && Number.isFinite(number) && Math.abs(number) <= limit ? number : null;
};

/** Google マップの長い URL から、店名と座標を読む。読めないところは null */
export function parseGoogleMapsUrl(raw: string): { name: string | null; lat: number | null; lng: number | null } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { name: null, lat: null, lng: null };
  }
  const path = url.pathname;
  let name: string | null = null;
  const place = /\/maps\/place\/([^/]+)/.exec(path);
  if (place) {
    try {
      name = decodeURIComponent(place[1].replace(/\+/g, " ")).trim() || null;
    } catch {
      name = null;
    }
  }
  if (!name) {
    const q = url.searchParams.get("q") ?? url.searchParams.get("query");
    if (q && !/^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(q.trim())) name = q.trim();
  }
  // 店の位置は !3d<緯度>!4d<経度>(地図の中心の @ より正確)。無ければ @<緯度>,<経度>、それも無ければ q=<緯度>,<経度>
  const full = `${path}${url.search}`;
  const pin = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(full);
  const at = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(path);
  const q = /^(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/.exec((url.searchParams.get("q") ?? "").trim());
  const pair = pin ?? at ?? q;
  return {
    name: name ? name.slice(0, 100) : null,
    lat: pair ? coordinate(pair[1], 90) : null,
    lng: pair ? coordinate(pair[2], 180) : null,
  };
}
