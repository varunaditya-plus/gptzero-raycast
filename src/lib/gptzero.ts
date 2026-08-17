import { getPreferenceValues, LocalStorage } from "@raycast/api";

const SUPPORTED_LANGS = new Set(["ar", "bg", "ca", "zh", "zh-Hans", "zh-Hant", "hr", "nl", "en", "fr", "de", "el", "hi", "id", "it", "ja", "ko", "pl", "pt", "ro", "ru", "sk", "sl", "es", "tr", "uk", "vi"]);

export class SessionExpiredError extends Error {
  constructor(message = "Session expired") {
    super(message);
    this.name = "SessionExpiredError";
  }
}

type ClassProbabilities = { human?: number; ai?: number; mixed?: number };
export type ScanMode = "basic" | "advanced";
type Session = { accessToken: string; refreshToken?: string; expiresAt?: number };

export type SentenceResult = {
  sentence: string;
  generated_prob: number;
  highlight_sentence_for_ai?: boolean;
  interpretability_designation?: string;
  class_probabilities?: ClassProbabilities;
};

export type ScanWarning = { title: string; description: string; level: "warning" | "error" };

export type DocumentResult = {
  id?: string | number;
  document_id?: string | number;
  documentId?: string | number;
  predicted_class?: string;
  document_classification?: string;
  confidence_category?: string;
  class_probabilities?: ClassProbabilities;
  result_message?: string;
  result_sub_message?: string | null;
  language?: string;
  sentences?: SentenceResult[];
};

type PredictResponse = {
  documents?: DocumentResult[];
  documentId?: string | number;
  document_id?: string | number;
  id?: string | number;
  code?: string;
  error?: string;
  message?: string;
};

function decodeJwtPayload(token: string): { exp?: number; sub?: string } | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(Buffer.from(padded + "=".repeat((4 - (padded.length % 4)) % 4), "base64").toString("utf8")) as { exp?: number; sub?: string };
  } catch {
    return null;
  }
}

function expiresAtFromJwt(token: string): number | undefined {
  const exp = decodeJwtPayload(token)?.exp;
  return typeof exp === "number" ? exp : undefined;
}

function isExpiring(session: Session): boolean {
  return !!session.expiresAt && session.expiresAt <= Math.floor(Date.now() / 1000) + 90;
}

function stringProp(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
}

function sessionObjectFromPaste(raw: string): Record<string, unknown> {
  const input = raw.trim();
  if (!input.startsWith("{")) throw new Error("Paste the Local Storage JSON for sb-lydqhgdzhvsqlcobdfxi-auth-token from app.gptzero.me.");
  try {
    const parsed = JSON.parse(input) as Record<string, unknown>;
    if (parsed.currentSession && typeof parsed.currentSession === "object") return parsed.currentSession as Record<string, unknown>;
    return parsed;
  } catch {
    throw new Error("That JSON could not be parsed. Copy the full sb-...-auth-token value.");
  }
}

function parseSessionPaste(raw: string): Session {
  const nested = sessionObjectFromPaste(raw);
  const accessToken = stringProp(nested, "access_token", "accessToken");
  const refreshToken = stringProp(nested, "refresh_token", "refreshToken");
  if (!accessToken) throw new Error("That JSON has no access_token. Copy sb-lydqhgdzhvsqlcobdfxi-auth-token from Local Storage.");
  if (!refreshToken) throw new Error("That JSON has no refresh_token. Copy the full sb-lydqhgdzhvsqlcobdfxi-auth-token value.");
  return { accessToken, refreshToken, expiresAt: typeof nested.expires_at === "number" ? nested.expires_at : expiresAtFromJwt(accessToken) };
}

export function languageName(code?: string): string {
  if (!code?.trim()) return "Unknown";
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) || code;
  } catch {
    return code;
  }
}

export function gptzeroDocumentUrl(doc: DocumentResult, mode: ScanMode): string {
  const id = doc.id ?? doc.document_id ?? doc.documentId;
  if (id == null || `${id}`.length === 0) return "https://app.gptzero.me";
  return `https://app.gptzero.me/documents/${encodeURIComponent(String(id))}?scanType=${mode}`;
}

function firstDocument(payload: PredictResponse): DocumentResult {
  const doc = payload.documents?.[0];
  if (!doc) throw new Error("GPTZero returned no document results.");
  const id = doc.id ?? doc.document_id ?? doc.documentId ?? payload.id ?? payload.document_id ?? payload.documentId;
  return id == null ? doc : { ...doc, id };
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function getScanWarnings(doc: DocumentResult, text: string): ScanWarning[] {
  const warnings: ScanWarning[] = [];
  const code = doc.language?.trim();
  if (code && !SUPPORTED_LANGS.has(code)) {
    let known = false;
    try {
      known = Boolean(new Intl.DisplayNames(["en"], { type: "language" }).of(code));
    } catch {
      known = false;
    }
    const name = languageName(code);
    if (known) {
      warnings.push({
        title: `We only partially support ${name}`,
        description: "We're still working on improving detection for this language. If you would like more support for this language, send us a request.",
        level: "warning",
      });
    } else {
      warnings.push({ title: `Currently, we don't support ${name}`, description: "If you would like support for this language, send us a request.", level: "error" });
    }
  }
  if (countWords(text) < 100) warnings.push({ title: "This text is under 100 words", description: "Your result may be less accurate.", level: "warning" });
  return warnings;
}

async function readSession(): Promise<Session | null> {
  const rawSession = await LocalStorage.getItem<string>("gptzero-session");
  if (!rawSession) return null;
  try {
    const parsed = JSON.parse(rawSession) as Session;
    return parsed?.accessToken ? parsed : null;
  } catch {
    return null;
  }
}

async function writeSession(session: Session): Promise<void> {
  await LocalStorage.setItem("gptzero-session", JSON.stringify(session));
}

async function loginFromPaste(raw: string): Promise<string> {
  await writeSession(parseSessionPaste(raw));
  const token = await getValidAccessToken();
  if (!token) throw new Error("GPTZero rejected this session. Paste a fresh Session JSON from Local Storage.");
  await LocalStorage.removeItem("gptzero-advanced-exhausted");
  return token;
}

async function clearToken(): Promise<void> {
  await LocalStorage.removeItem("gptzero-session");
  await LocalStorage.removeItem("gptzero-session-source");
  await LocalStorage.removeItem("gptzero-access-token");
  await LocalStorage.removeItem("gptzero-rejected-session");
}

function pastedSession(): string {
  const prefs = getPreferenceValues<Record<string, string>>();
  const named = prefs.sessionJson?.trim() || prefs.session?.trim();
  if (named) return named;
  for (const [key, value] of Object.entries(prefs)) {
    if ((key === "session" || key.startsWith("sessionJson")) && typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

export async function ensureSessionFromPreferences(): Promise<string> {
  const pasted = pastedSession();
  if (!pasted) throw new SessionExpiredError("Paste a GPTZero session JSON in extension settings.");

  const source = await LocalStorage.getItem<string>("gptzero-session-source");
  if (source === pasted) {
    try {
      const token = await getValidAccessToken();
      if (token) return token;
    } catch {
      // sign in again from the saved preference json
    }
  }

  const token = await loginFromPaste(pasted);
  await LocalStorage.setItem("gptzero-session-source", pasted);
  return token;
}

async function refreshSession(session: Session): Promise<Session> {
  if (!session.refreshToken) throw new SessionExpiredError("Session expired. Paste a fresh sb-lydqhgdzhvsqlcobdfxi-auth-token JSON.");

  const response = await fetch("https://lydqhgdzhvsqlcobdfxi.supabase.co/auth/v1/token?grant_type=refresh_token", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "apikey": "sb_publishable_-TRlvcmoZ3y9LvkQys7Vcg_TImPL6et",
      "Authorization": "Bearer sb_publishable_-TRlvcmoZ3y9LvkQys7Vcg_TImPL6et",
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36",
    },
    body: JSON.stringify({ refresh_token: session.refreshToken }),
  });

  if (!response.ok) throw new SessionExpiredError("Could not refresh GPTZero session. Paste a fresh sb-lydqhgdzhvsqlcobdfxi-auth-token JSON.");

  const payload = (await response.json()) as { access_token?: string; refresh_token?: string; expires_at?: number };
  if (!payload.access_token) throw new SessionExpiredError("Refresh succeeded but no access token was returned.");

  const next: Session = { accessToken: payload.access_token, refreshToken: payload.refresh_token || session.refreshToken, expiresAt: payload.expires_at || expiresAtFromJwt(payload.access_token) };
  await writeSession(next);
  return next;
}

async function verifyLogin(accessToken: string): Promise<boolean> {
  const sub = decodeJwtPayload(accessToken)?.sub;
  if (!sub) return false;

  const response = await fetch(`https://api.gptzero.me/v3/users/${encodeURIComponent(sub)}/plan`, {
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36",
    },
  });
  return response.ok;
}

export type AccountUsage = { creditsRemaining: number };

export function usageAccessoryText(usage: AccountUsage): string {
  const amount = usage.creditsRemaining.toLocaleString("en-US");
  return `${amount} credit${usage.creditsRemaining === 1 ? "" : "s"} left`;
}

export async function getAccountUsage(): Promise<AccountUsage | null> {
  const accessToken = await getValidAccessToken();
  if (!accessToken) return null;
  const sub = decodeJwtPayload(accessToken)?.sub;
  if (!sub) return null;

  const response = await fetch(`https://api.gptzero.me/v4/users/${encodeURIComponent(sub)}/plan`, {
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36",
    },
  });
  if (!response.ok) return null;

  const payload = (await response.json()) as { data?: { plan?: { word_limit?: number | null }; usage?: { monthly?: { words?: number } } } };
  const limit = payload.data?.plan?.word_limit;
  if (typeof limit !== "number") return null;
  const used = payload.data?.usage?.monthly?.words ?? 0;
  return { creditsRemaining: Math.max(0, limit - used) };
}

async function getValidAccessToken(): Promise<string | null> {
  let session = await readSession();
  if (!session?.accessToken) return null;

  try {
    if (isExpiring(session)) session = await refreshSession(session);
    if (await verifyLogin(session.accessToken)) return session.accessToken;
    if (session.refreshToken) {
      session = await refreshSession(session);
      if (await verifyLogin(session.accessToken)) return session.accessToken;
    }
  } catch (error) {
    if (!(error instanceof SessionExpiredError)) throw error;
  }

  await clearToken();
  return null;
}

async function postAiText(accessToken: string, document: string, interpretabilityRequired: boolean): Promise<{ ok: boolean; status: number; payload: PredictResponse }> {
  const response = await fetch("https://api.gptzero.me/v3/ai/text", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36",
    },
    body: JSON.stringify({ document, multilingual: true, writing_stats_required: true, interpretability_required: interpretabilityRequired }),
  });

  const raw = await response.text();
  let payload: PredictResponse = {};
  try {
    payload = JSON.parse(raw) as PredictResponse;
  } catch {
    payload = { error: raw.slice(0, 200) || `HTTP ${response.status}` };
  }
  return { ok: response.ok, status: response.status, payload };
}

function errorText(payload: PredictResponse): string {
  return `${payload.error || ""} ${payload.message || ""}`.toLowerCase();
}

function isAdvancedQuotaError(payload: PredictResponse, status: number): boolean {
  if (status !== 429 && status !== 403) return false;
  const code = (payload.code || "").toLowerCase();
  const message = errorText(payload);
  return code.includes("deep_scan") || code.includes("quota") || message.includes("advanced scan usage threshold") || message.includes("free_quota");
}

function isAuthFailure(status: number, payload: PredictResponse): boolean {
  if (status === 401) return true;
  const message = errorText(payload);
  return message.includes("require valid cookie") || message.includes("jwt") || message.includes("unauthorized");
}

function scanError(payload: PredictResponse, status: number): Error {
  return new Error(payload.message || payload.error || `HTTP ${status}`);
}

/** Advanced = interpretability_required (1/month on Free); falls back to Basic on quota. */
export async function scanText(document: string): Promise<{ document: DocumentResult; mode: ScanMode }> {
  const accessToken = await getValidAccessToken();
  if (!accessToken) throw new SessionExpiredError();

  const advancedExhausted = (await LocalStorage.getItem<string>("gptzero-advanced-exhausted")) === "1";
  if (!advancedExhausted) {
    const advanced = await postAiText(accessToken, document, true);
    if (advanced.ok) {
      await LocalStorage.removeItem("gptzero-advanced-exhausted");
      return { document: firstDocument(advanced.payload), mode: "advanced" };
    }
    if (isAuthFailure(advanced.status, advanced.payload)) {
      await clearToken();
      throw new SessionExpiredError();
    }
    if (!isAdvancedQuotaError(advanced.payload, advanced.status)) throw scanError(advanced.payload, advanced.status);
    await LocalStorage.setItem("gptzero-advanced-exhausted", "1");
  }

  const basic = await postAiText(accessToken, document, false);
  if (isAuthFailure(basic.status, basic.payload)) {
    await clearToken();
    throw new SessionExpiredError();
  }
  if (!basic.ok) throw scanError(basic.payload, basic.status);
  return { document: firstDocument(basic.payload), mode: "basic" };
}
