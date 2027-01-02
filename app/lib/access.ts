/** Verifies the JWT Cloudflare Access attaches to every request it lets
 *  through, so the app itself -- not only the Cloudflare edge -- decides
 *  whether a request is authenticated.
 *
 *  Access is configured per hostname. Anything served on a hostname the Access
 *  application does not cover reaches this Worker with no Access check at all,
 *  and the app had nothing of its own to fall back on. Requiring a valid
 *  assertion here means such a route fails closed instead of serving data.
 *
 *  This is deliberately opt-in: with no team domain and audience configured,
 *  isAccessConfigured() is false and the Worker keeps its previous behaviour
 *  (which is what local development and the tests run with). Turning it on is
 *  a production change (a wrong audience locks everyone out, including the
 *  collector's service token), so it is enabled by setting the two values
 *  rather than by deploying this file. Production has them set as Worker
 *  secrets (docs/deployment-and-access.md); never put them in wrangler.jsonc's
 *  `vars`, which would also switch it on for local dev and the tests. */

export type AccessConfig = { teamDomain: string; audience: string };

export type AccessIdentity = {
  /** Set for a human signing in through the Access login page. */
  email?: string;
  /** Set for a service token (the Manage Asset collector uses one). */
  commonName?: string;
  subject?: string;
};

/** Access sends the assertion in this header; the browser session also carries
 *  it as a cookie, which is what a direct navigation arrives with. */
const HEADER = "cf-access-jwt-assertion";
const COOKIE = "CF_Authorization";

export function readConfig(env: Record<string, unknown>): AccessConfig | null {
  const teamDomain = typeof env.ACCESS_TEAM_DOMAIN === "string" ? env.ACCESS_TEAM_DOMAIN.trim() : "";
  const audience = typeof env.ACCESS_AUD === "string" ? env.ACCESS_AUD.trim() : "";
  if (!teamDomain || !audience) return null;
  return { teamDomain: teamDomain.replace(/^https?:\/\//, "").replace(/\/+$/, ""), audience };
}

export function isAccessConfigured(env: Record<string, unknown>) {
  return readConfig(env) !== null;
}

/** iPhone アプリ(~/Practice/meal-log)の Service Token の client id。Worker の secret
 *  ACCESS_APP_CLIENT_IDS にカンマ区切りで入れる。入れたトークンは食事の API(/api/meals)だけを呼べて、
 *  機械専用の API は呼べない。secret が無ければ、他の Service Token と同じ扱いになる。 */
export function readAppClientIds(env: Record<string, unknown>): string[] {
  return readClientIds(env, "ACCESS_APP_CLIENT_IDS");
}

/** iPhone のショートカット(ヘルスケアの送信、docs/health-shortcut.md)の Service Token の client id。Worker の secret
 *  ACCESS_HEALTH_CLIENT_IDS にカンマ区切りで入れる。入れたトークンは /api/health/daily だけを呼べる。 */
export function readHealthClientIds(env: Record<string, unknown>): string[] {
  return readClientIds(env, "ACCESS_HEALTH_CLIENT_IDS");
}

/** iPhone アプリ Workout Log(~/Practice/gym-app)の Service Token の client id。Worker の secret
 *  ACCESS_WORKOUT_CLIENT_IDS にカンマ区切りで入れる。入れたトークンは /api/workouts/sync だけを呼べる(docs/workout-log-design.md §3)。 */
export function readWorkoutClientIds(env: Record<string, unknown>): string[] {
  return readClientIds(env, "ACCESS_WORKOUT_CLIENT_IDS");
}

/** デプロイ直後の確認(GitHub Actions)の Service Token の client id。Worker の secret
 *  ACCESS_DEPLOY_CHECK_CLIENT_IDS にカンマ区切りで入れる。入れたトークンは /api/deploy-check だけを呼べる(docs/deployment-and-access.md)。 */
export function readDeployCheckClientIds(env: Record<string, unknown>): string[] {
  return readClientIds(env, "ACCESS_DEPLOY_CHECK_CLIENT_IDS");
}

function readClientIds(env: Record<string, unknown>, name: string): string[] {
  const value = typeof env[name] === "string" ? (env[name] as string) : "";
  return value.split(",").map((id) => id.trim()).filter(Boolean);
}

/** 呼べるパスを絞ったトークンなら、そのパスの判定。絞っていないトークン(collector など)なら null */
function restrictedPaths(identity: AccessIdentity, env: Record<string, unknown>): ((pathname: string) => boolean) | null {
  if (!identity.commonName) return null;
  if (readAppClientIds(env).includes(identity.commonName)) return (pathname) => pathname === "/api/meals" || pathname.startsWith("/api/meals/");
  if (readHealthClientIds(env).includes(identity.commonName)) return (pathname) => pathname === "/api/health/daily";
  if (readWorkoutClientIds(env).includes(identity.commonName)) return (pathname) => pathname === "/api/workouts/sync";
  if (readDeployCheckClientIds(env).includes(identity.commonName)) return (pathname) => pathname === "/api/deploy-check";
  return null;
}

/** 区切りやドットを符号化したパスは、ルーターの解釈が読めないので断る。 */
function isAllowedPath(url: string, allowed: (pathname: string) => boolean) {
  const { pathname } = new URL(url);
  if (/%(2f|5c|2e)/i.test(pathname)) return false;
  return allowed(pathname);
}

export function readAssertion(request: Request) {
  const header = request.headers.get(HEADER);
  if (header) return header.trim();
  const cookie = request.headers.get("cookie") ?? "";
  // Cookie values are base64url JWTs, so no quoting or escaping to unpick.
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return match?.[1]?.trim() ?? "";
}

function base64UrlToBytes(value: string) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function decodeJson(segment: string): Record<string, unknown> | null {
  try {
    return JSON.parse(new TextDecoder().decode(base64UrlToBytes(segment)));
  } catch {
    return null;
  }
}

type Jwks = { keys: Array<JsonWebKey & { kid?: string; alg?: string }> };

// Access rotates its signing keys, and the JWKS is two keys wide precisely so
// a rotation overlaps. Cache briefly rather than per request, and re-fetch on
// a kid miss so a rotation does not lock everyone out until the TTL expires.
const JWKS_TTL_MS = 10 * 60 * 1000;
let jwksCache: { teamDomain: string; fetchedAt: number; keys: Jwks["keys"] } | null = null;

/** Without a limit, a JWKS endpoint that accepts the connection and then never
 *  answers would hold every request that needs a key until the platform gives
 *  up. Timing out throws, which guardRequest() turns into its 503. */
const JWKS_FETCH_TIMEOUT_MS = 5000;

async function fetchJwks(teamDomain: string): Promise<Jwks["keys"]> {
  const response = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Access JWKS fetch failed: ${response.status}`);
  const body = (await response.json()) as Jwks;
  return Array.isArray(body.keys) ? body.keys : [];
}

async function resolveKey(teamDomain: string, kid: string) {
  const fresh = jwksCache && jwksCache.teamDomain === teamDomain && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS;
  if (fresh) {
    const cached = jwksCache?.keys.find((key) => key.kid === kid);
    if (cached) return cached;
  }
  const keys = await fetchJwks(teamDomain);
  jwksCache = { teamDomain, fetchedAt: Date.now(), keys };
  return keys.find((key) => key.kid === kid) ?? null;
}

/** Returns the caller's identity when the assertion is valid, or null when it
 *  is missing, malformed, expired, signed by an unknown key, or issued for a
 *  different Access application. Never throws for a bad token -- only for an
 *  infrastructure failure it cannot judge (an unreachable JWKS). */
export async function verifyAccessJwt(
  token: string,
  config: AccessConfig,
  now = Date.now(),
): Promise<AccessIdentity | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerSegment, payloadSegment, signatureSegment] = parts;
  const header = decodeJson(headerSegment);
  const payload = decodeJson(payloadSegment);
  if (!header || !payload) return null;
  if (header.alg !== "RS256") return null;
  const kid = typeof header.kid === "string" ? header.kid : "";
  if (!kid) return null;

  const issuer = `https://${config.teamDomain}`;
  if (payload.iss !== issuer) return null;
  const audience = payload.aud;
  const audiences = Array.isArray(audience) ? audience.map(String) : typeof audience === "string" ? [audience] : [];
  if (!audiences.includes(config.audience)) return null;
  const seconds = Math.floor(now / 1000);
  if (typeof payload.exp === "number" && seconds >= payload.exp) return null;
  if (typeof payload.nbf === "number" && seconds < payload.nbf) return null;

  const jwk = await resolveKey(config.teamDomain, kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey(
    "jwk",
    { ...jwk, alg: "RS256", ext: true, key_ops: ["verify"] },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signed = new TextEncoder().encode(`${headerSegment}.${payloadSegment}`);
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    base64UrlToBytes(signatureSegment) as unknown as ArrayBuffer,
    signed as unknown as ArrayBuffer,
  );
  if (!valid) return null;

  return {
    email: typeof payload.email === "string" ? payload.email : undefined,
    commonName: typeof payload.common_name === "string" ? payload.common_name : undefined,
    subject: typeof payload.sub === "string" ? payload.sub : undefined,
  };
}

/** The check the Worker runs on every request. Returns null to allow, or the
 *  Response to return instead. */
export async function guardRequest(
  request: Request,
  env: Record<string, unknown>,
): Promise<Response | null> {
  const config = readConfig(env);
  if (!config) return null;
  const token = readAssertion(request);
  if (!token) return deny();
  let identity: AccessIdentity | null;
  try {
    identity = await verifyAccessJwt(token, config);
  } catch {
    // The JWKS was unreachable, so this request cannot be judged either way.
    // Fail closed: the whole point here is to be the layer that holds when the
    // edge check is absent.
    return new Response("Access verification unavailable", { status: 503 });
  }
  if (!identity) return deny();
  const allowed = restrictedPaths(identity, env);
  if (allowed && !isAllowedPath(request.url, allowed)) return deny();
  return null;
}

function deny() {
  return new Response("Forbidden", { status: 403 });
}

/** For routes only a machine should call (the daily-report ingest): allows a
 *  Cloudflare Access service token and refuses a person signed in through the
 *  browser, even though Access lets both reach the app. The iPhone app's token
 *  (readAppClientIds) and the health shortcut's (readHealthClientIds) are refused too. Returns null to allow, or the Response
 *  to return instead.
 *
 *  Access attaches its assertion to every request it lets through, a service
 *  token's included; a service token's carries `common_name` (the client ID)
 *  and no `email`. When ACCESS_TEAM_DOMAIN / ACCESS_AUD are set the assertion
 *  is verified here as guardRequest() does. Without them (local development
 *  and the tests) it is only decoded: the edge has already validated it, and
 *  Access covers the whole hostname, so this check only has to tell the two
 *  kinds of caller apart, not stand in for Access. */
export async function requireServiceToken(
  request: Request,
  env: Record<string, unknown>,
): Promise<Response | null> {
  const token = readAssertion(request);
  if (!token) return serviceOnly();
  const config = readConfig(env);
  let identity: AccessIdentity | null;
  if (config) {
    try {
      identity = await verifyAccessJwt(token, config);
    } catch {
      return new Response("Access verification unavailable", { status: 503 });
    }
  } else {
    const payload = decodeJson(token.split(".")[1] ?? "");
    identity = payload
      ? {
          email: typeof payload.email === "string" ? payload.email : undefined,
          commonName: typeof payload.common_name === "string" ? payload.common_name : undefined,
        }
      : null;
  }
  return identity?.commonName && !identity.email && !restrictedPaths(identity, env) ? null : serviceOnly();
}

function serviceOnly() {
  return Response.json({ error: "このAPIはService Tokenからだけ呼べます。" }, { status: 403 });
}
