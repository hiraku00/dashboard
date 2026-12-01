import { extractMapLink, isGoogleMapsUrl, isShortMapsUrl, parseGoogleMapsUrl } from "@/app/lib/map-link";
import { route } from "@/app/lib/route";

/** POST { text }: 貼られた地図リンク(か、リンクを含む共有の文)から、URL・店名・座標を返す。保存はしない(フォームが受け取って記録に入れる)。
 *  Google マップの短縮リンクは、転送(リダイレクト)をたどって長い URL を読む。たどる先は Google マップのホストだけ
 *  (他のホストへ転送されたら、そこで止める。サーバーから任意の URL を取りに行かないように)。
 *  Google 以外のリンク(他の地図・店のページ)は、URL と、文の中の店名の候補だけを返す。 */
const MAX_HOPS = 5;
const TIMEOUT_MS = 5000;

async function resolveShortLink(start: string): Promise<string | null> {
  let current = start;
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const response = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "user-agent": "Mozilla/5.0" } });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) return isShortMapsUrl(current) ? null : current;
    const next = new URL(location, current).toString();
    if (!isGoogleMapsUrl(next)) return null;
    current = next;
    if (!isShortMapsUrl(current)) return current;
  }
  return null;
}

export const POST = route(async (request: Request) => {
  const body = await request.json().catch(() => null) as { text?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.slice(0, 2000) : "";
  const { url, nameHint } = extractMapLink(text);
  if (!url) return Response.json({ error: "リンク(https://…)が見つかりませんでした。" }, { status: 400 });
  if (!isGoogleMapsUrl(url)) return Response.json({ url, name: nameHint || null, lat: null, lng: null, resolved: false });

  let longUrl: string | null = url;
  if (isShortMapsUrl(url)) {
    longUrl = await resolveShortLink(url).catch(() => null);
  }
  const parsed = longUrl ? parseGoogleMapsUrl(longUrl) : { name: null, lat: null, lng: null };
  return Response.json({ url, name: parsed.name ?? (nameHint || null), lat: parsed.lat, lng: parsed.lng, resolved: Boolean(longUrl) });
});
