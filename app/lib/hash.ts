/** SHA-256 の16進文字列。文字列は UTF-8 にしてから計算する。Workers とブラウザの
 *  crypto.subtle だけを使うので、サーバーでもクライアントでも読み込める。 */
export async function sha256Hex(data: string | ArrayBuffer): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
