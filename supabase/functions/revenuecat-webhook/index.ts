// Supabase Edge Function: revenuecat-webhook
//
// RevenueCat calls this on every purchase event (first purchase, renewal,
// cancellation, expiry, refund, transfer, …). It keeps pro_users in step
// so the server knows who is Pro (30 AI scans a month instead of 7,
// 10-minute videos, no watchlist limit, scans first in the queue).
//
// The app logs in to RevenueCat with the Supabase user id, so the event's
// app_user_id is that id. For each account the event names, the function
// reads the customer back from RevenueCat (GET /v1/subscribers/{id}) and
// writes what its paid subscriptions say now (plus any free grant still
// running), so the order events arrive in never matters. Without REVENUECAT_SECRET_KEY it falls back to the
// event's own expiration date.
//
// Setup (RevenueCat → Integrations → Webhooks):
//   URL:                  https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/revenuecat-webhook
//   Authorization header: the same long random value as the secret below
// Secrets: REVENUECAT_WEBHOOK_AUTH (that value), REVENUECAT_SECRET_KEY,
// optional REVENUECAT_ENTITLEMENT (default "pro").
// Deploy: supabase functions deploy revenuecat-webhook --no-verify-jwt
// (RevenueCat sends its own header, not a Supabase sign-in).

// @ts-ignore - Deno-only specifier; the app's tsc cannot resolve `npm:` imports.
// eslint-disable-next-line import/no-unresolved -- Deno resolves `npm:` at runtime.
import { createClient } from "npm:@supabase/supabase-js@2";
// @ts-ignore - Deno imports local files with the .ts extension.
import { type ProState, syncPro } from "../_shared/proState.ts";

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (req: Request) => Promise<Response> | Response): void;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Constant-time compare, so the header can't be guessed byte by byte. */
function sameSecret(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function stateFromEvent(ev: Record<string, unknown>): ProState {
  const type = String(ev.type ?? "");
  const exp = typeof ev.expiration_at_ms === "number" ? ev.expiration_at_ms : null;
  const active = type !== "EXPIRATION" && exp !== null && exp > Date.now();
  return {
    isPro: active,
    source: active ? (ev.store === "PROMOTIONAL" ? "grant" : "purchase") : null,
    product: active && typeof ev.product_id === "string" ? ev.product_id : null,
    expiresAt: active && exp !== null ? new Date(exp).toISOString() : null,
  };
}

Deno.serve(async (req: Request): Promise<Response> => {
  try {
    const expected = Deno.env.get("REVENUECAT_WEBHOOK_AUTH") ?? "";
    const got = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    if (!sameSecret(got, expected.replace(/^Bearer\s+/i, "").trim())) return json({ ok: false }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const rcKey = Deno.env.get("REVENUECAT_SECRET_KEY") ?? "";
    const entitlement = Deno.env.get("REVENUECAT_ENTITLEMENT") || "pro";
    const sb = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

    const body = await req.json();
    const ev = (body?.event ?? {}) as Record<string, unknown>;
    // Every account the event names: the buyer, its aliases, and both
    // sides of a transfer (Restore purchases on another account).
    const ids = new Set<string>();
    for (const v of [ev.app_user_id, ev.original_app_user_id]) if (typeof v === "string") ids.add(v);
    for (const key of ["aliases", "transferred_from", "transferred_to"]) {
      const list = ev[key];
      if (Array.isArray(list)) for (const v of list) if (typeof v === "string") ids.add(v);
    }

    let updated = 0;
    for (const id of ids) {
      // RevenueCat's own anonymous ids ($RCAnonymousID:…) aren't accounts.
      if (!UUID_RE.test(id)) continue;
      const { data: user } = await sb.auth.admin.getUserById(id);
      if (!user?.user) continue;
      // Paid plan from RevenueCat (or this event if RevenueCat can't be
      // read), then any free grant still running: a webhook never wipes a
      // grant (see _shared/proState.ts).
      const { error } = await syncPro(sb, id, { key: rcKey, entitlement }, stateFromEvent(ev));
      if (error) console.error(`revenuecat-webhook: upsert ${id} failed: ${error}`);
      else updated += 1;
    }
    return json({ ok: true, updated });
  } catch (e) {
    console.error(`revenuecat-webhook: ${e instanceof Error ? e.message : e}`);
    // 500 makes RevenueCat retry later.
    return json({ ok: false }, 500);
  }
});
