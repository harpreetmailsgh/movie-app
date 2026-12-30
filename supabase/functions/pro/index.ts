// Supabase Edge Function: pro
//
// Save My Movie Pro on the server. One function, several actions
// (POST { action, ... }):
//
//   status            Signed-in caller (anonymous counts). Gives a waiting
//                     free-Pro grant for the caller's email to the account
//                     (first sign-in with that email), then returns the
//                     caller's plan from pro_status(): free / pro, AI
//                     scans used and allowed this month, video and
//                     watchlist limits, and when the early price ends.
//   admin_list        Admin only. Free-Pro grants, newest first.
//   admin_grant       Admin only. { email, duration: "1".."12" (months)
//                     | month | year | forever } → saves the grant
//                     ("month" = 1 and "year" = 12, still taken from
//                     older app builds); if the account exists,
//                     asks RevenueCat for a promotional "pro" entitlement,
//                     marks the account Pro now and sends it a push ("You've
//                     got Save My Movie Pro"). If not, the grant (and the
//                     push) waits for that email's first sign-in.
//   admin_revoke      Admin only. { grantId } → takes the free Pro back
//                     (RevenueCat revoke_promotionals) unless the account
//                     also pays.
//   launch_check      Hourly cron (x-buzz-cron header). Once the App
//                     Store shows 1.7.0, starts the Pro clock and sends
//                     the one-time "Pro is here" push (never again).
//   offer_reminders   Daily cron (x-buzz-cron header, same secret as Buzz
//                     Around). One push to free users whose early price
//                     ends within pro_settings.offer_reminder_days.
//
// Admin = public.is_buzz_admin() for the caller's own token (the same
// check as the Discover admin screen), so a changed app can't claim it.
//
// Deploy with --no-verify-jwt (the cron call has no sign-in); every
// action checks its own caller:
//   supabase functions deploy pro --no-verify-jwt
// Secrets: REVENUECAT_SECRET_KEY (RevenueCat → Project settings → API
// keys → secret key, v1). Optional: REVENUECAT_ENTITLEMENT (default
// "pro"). SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY
// are built in. Without the RevenueCat key, grants still work in the app
// (the app also trusts the server's plan), they just don't show in
// RevenueCat.

// @ts-ignore - Deno-only specifier; the app's tsc cannot resolve `npm:` imports.
// eslint-disable-next-line import/no-unresolved -- Deno resolves `npm:` at runtime.
import { createClient } from "npm:@supabase/supabase-js@2";
// @ts-ignore - Deno imports local files with the .ts extension.
import { syncPro } from "../_shared/proState.ts";

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (req: Request) => Promise<Response> | Response): void;
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-buzz-cron",
};

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const RC_BASE = "https://api.revenuecat.com/v1";
// "Forever" grants end in 2099 on RevenueCat (its end_time_ms is required
// now that duration is deprecated); the app shows them as "free forever".
const FOREVER_MS = Date.UTC(2099, 11, 31);

type Env = {
  supabaseUrl: string;
  anonKey: string;
  serviceKey: string;
  rcKey: string;
  entitlement: string;
};

// deno-lint-ignore no-explicit-any
type Sb = any;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function readEnv(): Env | null {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !anonKey || !serviceKey) return null;
  return {
    supabaseUrl,
    anonKey,
    serviceKey,
    rcKey: Deno.env.get("REVENUECAT_SECRET_KEY") ?? "",
    entitlement: Deno.env.get("REVENUECAT_ENTITLEMENT") || "pro",
  };
}

async function timedFetch(url: string, init?: RequestInit, ms = 10_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** The caller as a user client (their token), plus their id and email. */
async function callerOf(req: Request, env: Env): Promise<{ asUser: Sb; id: string; email: string; anonymous: boolean } | null> {
  const auth = req.headers.get("Authorization") ?? "";
  const token = auth.replace(/^Bearer\s+/i, "").trim();
  if (!token || token === env.anonKey) return null;
  const asUser = createClient(env.supabaseUrl, env.anonKey, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data, error } = await asUser.auth.getUser(token);
  const user = data?.user;
  if (error || !user?.id) return null;
  return { asUser, id: user.id, email: (user.email ?? "").toLowerCase(), anonymous: !!user.is_anonymous };
}

async function isAdmin(asUser: Sb): Promise<boolean> {
  const { data } = await asUser.rpc("is_buzz_admin");
  return data === true;
}

async function isCron(req: Request, sb: Sb): Promise<boolean> {
  const secret = req.headers.get("x-buzz-cron") ?? "";
  if (secret.length < 32) return false;
  const { data, error } = await sb.rpc("buzz_cron_ok", { p_secret: secret });
  return !error && data === true;
}

/**
 * Months in a grant: "1".."12", or the older "month" (1) / "year" (12).
 * 0 = not a valid length. "forever" is handled by the callers.
 */
function grantMonths(duration: string): number {
  if (duration === "month") return 1;
  if (duration === "year") return 12;
  return /^(?:[1-9]|1[0-2])$/.test(duration) ? Number(duration) : 0;
}

/** End of a grant. A month from Jan 31 ends Feb 28 (29), not Mar 3. */
function endsAtFor(duration: string, from = Date.now()): Date | null {
  if (duration === "forever") return null;
  const d = new Date(from);
  const months = grantMonths(duration) || 1;
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

/** The longest running grant's end for an account: undefined = none, null = forever. */
async function longestGrantEnd(sb: Sb, userId: string): Promise<Date | null | undefined> {
  const { data } = await sb.from("pro_grants").select("ends_at")
    .eq("user_id", userId).not("applied_at", "is", null).is("revoked_at", null);
  let best: Date | null | undefined = undefined;
  for (const g of (data ?? []) as { ends_at: string | null }[]) {
    if (g.ends_at === null) return null;
    const end = new Date(g.ends_at);
    if (end.getTime() > Date.now() && (best === undefined || (best !== null && end > best))) best = end;
  }
  return best;
}

/** RevenueCat promotional entitlement. Best effort: false on any failure. */
async function rcGrant(env: Env, userId: string, endsAt: Date | null): Promise<boolean> {
  if (!env.rcKey) return false;
  try {
    const res = await timedFetch(
      `${RC_BASE}/subscribers/${encodeURIComponent(userId)}/entitlements/${encodeURIComponent(env.entitlement)}/promotional`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${env.rcKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ end_time_ms: endsAt ? endsAt.getTime() : FOREVER_MS }),
      },
    );
    if (!res.ok) console.error(`pro: RevenueCat grant ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.ok;
  } catch (e) {
    console.error(`pro: RevenueCat grant failed: ${e instanceof Error ? e.message : e}`);
    return false;
  }
}

async function rcRevoke(env: Env, userId: string): Promise<boolean> {
  if (!env.rcKey) return false;
  try {
    const res = await timedFetch(
      `${RC_BASE}/subscribers/${encodeURIComponent(userId)}/entitlements/${encodeURIComponent(env.entitlement)}/revoke_promotionals`,
      { method: "POST", headers: { Authorization: `Bearer ${env.rcKey}` } },
    );
    if (!res.ok) console.error(`pro: RevenueCat revoke ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.ok;
  } catch (e) {
    console.error(`pro: RevenueCat revoke failed: ${e instanceof Error ? e.message : e}`);
    return false;
  }
}

/** "You've got Pro" push to every device of the account. Returns how many devices. */
async function notifyGranted(sb: Sb, userId: string, endsAt: Date | null): Promise<number> {
  const { data: tokens } = await sb.from("push_tokens").select("token").eq("user_id", userId);
  const unique = [...new Set(((tokens ?? []) as { token: string }[]).map((t) => t.token).filter(Boolean))];
  if (unique.length === 0) return 0;
  const until = endsAt ? `until ${offerDate(endsAt.toISOString())}, ${endsAt.getFullYear()}` : "forever";
  return await sendExpo(unique.map((to) => ({
    to,
    sound: "default",
    title: "You’ve got Save My Movie Pro",
    body: `Pro is yours free ${until}: 30 AI scans a month, 10-minute videos and unlimited movies in your watchlist.`,
    data: { screen: "pro" },
  })));
}

/**
 * Gives one saved grant to an account: RevenueCat + pro_users + a push.
 * A second grant never shortens the first: RevenueCat gets the end of the
 * longest running grant, and pro_users is worked out from all of them (a
 * paid plan still wins; see _shared/proState.ts).
 */
async function applyGrant(sb: Sb, env: Env, grant: { id: string; duration: string }, userId: string) {
  const endsAt = endsAtFor(grant.duration);
  const now = new Date().toISOString();
  await sb.from("pro_grants").update({ user_id: userId, applied_at: now, ends_at: endsAt?.toISOString() ?? null })
    .eq("id", grant.id);
  const longest = await longestGrantEnd(sb, userId);
  const rcOk = await rcGrant(env, userId, longest === undefined ? endsAt : longest);
  await syncPro(sb, userId, { key: env.rcKey, entitlement: env.entitlement });
  const notified = await notifyGranted(sb, userId, endsAt);
  return { rcOk, endsAt: endsAt?.toISOString() ?? null, notified: notified > 0 };
}

async function actionStatus(req: Request, env: Env, sb: Sb) {
  const caller = await callerOf(req, env);
  if (!caller) return { ok: false, error: "not_signed_in" };
  // A grant saved for this email before the account existed (or before it
  // signed in) reaches the account on its first status call.
  if (caller.email && !caller.anonymous) {
    const { data: waiting } = await sb.from("pro_grants").select("id,duration")
      .eq("email", caller.email).is("applied_at", null).is("revoked_at", null)
      .order("granted_at", { ascending: false }).limit(1);
    const grant = (waiting ?? [])[0];
    if (grant) {
      await sb.from("pro_users").upsert({ user_id: caller.id }, { onConflict: "user_id", ignoreDuplicates: true });
      await applyGrant(sb, env, grant, caller.id);
    }
  }
  const { data, error } = await caller.asUser.rpc("pro_status");
  if (error || !data) return { ok: false, error: "status_failed" };
  return { ok: true, status: data };
}

async function actionAdminList(sb: Sb) {
  const { data, error } = await sb.from("pro_grants")
    .select("id,email,user_id,duration,granted_at,applied_at,ends_at,revoked_at")
    .order("granted_at", { ascending: false }).limit(100);
  if (error) return { ok: false, error: "list_failed" };
  return { ok: true, grants: data ?? [] };
}

async function actionAdminGrant(sb: Sb, env: Env, body: Record<string, unknown>) {
  const duration = String(body.duration ?? "");
  if (duration !== "forever" && grantMonths(duration) === 0) return { ok: false, error: "bad_duration" };
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, error: "bad_email" };
  const { data: found } = await sb.rpc("pro_admin_user_by_email", { p_email: email });
  const userId = typeof found === "string" ? found : "";
  const { data: grant, error } = await sb.from("pro_grants")
    .insert({ email, duration }).select("id,duration").single();
  if (error || !grant) return { ok: false, error: "save_failed" };
  if (!userId) return { ok: true, applied: false };
  await sb.from("pro_users").upsert({ user_id: userId }, { onConflict: "user_id", ignoreDuplicates: true });
  const r = await applyGrant(sb, env, grant, userId);
  return { ok: true, applied: true, revenueCat: r.rcOk, endsAt: r.endsAt, notified: r.notified };
}

async function actionAdminRevoke(sb: Sb, env: Env, grantId: unknown) {
  if (typeof grantId !== "string" || !grantId) return { ok: false, error: "bad_grant" };
  const { data: grant } = await sb.from("pro_grants").select("id,user_id,revoked_at").eq("id", grantId).maybeSingle();
  if (!grant) return { ok: false, error: "bad_grant" };
  await sb.from("pro_grants").update({ revoked_at: new Date().toISOString() }).eq("id", grantId);
  if (grant.user_id) {
    // RevenueCat takes back every promotional entitlement at once, so give
    // back the longest grant still running, if there is one.
    await rcRevoke(env, grant.user_id);
    const longest = await longestGrantEnd(sb, grant.user_id);
    if (longest !== undefined) await rcGrant(env, grant.user_id, longest);
    // A paid plan, or another running grant, keeps them Pro.
    await syncPro(sb, grant.user_id, { key: env.rcKey, entitlement: env.entitlement });
  }
  return { ok: true };
}

async function sendExpo(messages: Record<string, unknown>[]): Promise<number> {
  let sent = 0;
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100);
    try {
      const res = await timedFetch(EXPO_PUSH_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(chunk),
      });
      if (res.ok) sent += chunk.length;
    } catch {
      // Best effort: the next chunk still goes.
    }
  }
  return sent;
}

/** "1.7.0" style compare: true when a >= b. */
function versionAtLeast(a: string, b: string): boolean {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

/**
 * Launch day, automatic and once only (Harpreet, Dec 29: no button; send
 * the notification once when the Pro version is live, and never again).
 * Hourly cron: reads the App Store's public listing for the app. The first
 * time it shows LAUNCH_VERSION or later, it starts the Pro clock
 * (pro_settings.pro_live_at) and sends one push to every saved device,
 * including phones still on 1.6.33 (they save tokens too), which is why
 * the text asks people to update. launch_push_sent_at is claimed before
 * sending, so it can never go twice.
 */
const BUNDLE_ID = "com.harpreetmails.moviedeck";
const LAUNCH_VERSION = "1.7.0";
// Harpreet's wording, Dec 29 (typo fixed).
const LAUNCH_TITLE = "New updates are here";
const LAUNCH_BODY = "Handpicked YouTube Shorts with top movies, plus go Pro to get more from your app.";

async function actionLaunchCheck(sb: Sb) {
  const { data: s } = await sb.from("pro_settings").select("launch_push_sent_at,pro_live_at").eq("id", 1).single();
  if (s?.launch_push_sent_at) return { ok: true, live: true, sent: 0, already: true };
  let storeVersion = "";
  try {
    const res = await timedFetch(`https://itunes.apple.com/lookup?bundleId=${BUNDLE_ID}&country=ca&t=${Date.now()}`);
    if (res.ok) storeVersion = String((await res.json())?.results?.[0]?.version ?? "");
  } catch {
    // Try again next hour.
  }
  if (!storeVersion || !versionAtLeast(storeVersion, LAUNCH_VERSION)) {
    return { ok: true, live: false, storeVersion };
  }
  const now = new Date().toISOString();
  // Claim first so two runs can't both send.
  const { data: claimed } = await sb.from("pro_settings")
    .update({ launch_push_sent_at: now, ...(s?.pro_live_at ? {} : { pro_live_at: now }) })
    .eq("id", 1).is("launch_push_sent_at", null).select("id");
  if (!claimed || claimed.length === 0) return { ok: true, live: true, sent: 0, already: true };
  const { data: tokens } = await sb.from("push_tokens").select("token");
  const unique = [...new Set(((tokens ?? []) as { token: string }[]).map((t) => t.token).filter(Boolean))];
  const sent = await sendExpo(unique.map((to) => ({
    to,
    sound: "default",
    title: LAUNCH_TITLE,
    body: LAUNCH_BODY,
    data: { screen: "paywall" },
  })));
  return { ok: true, live: true, storeVersion, devices: unique.length, sent };
}


function offerDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-CA", { month: "long", day: "numeric", timeZone: "America/Toronto" });
}

async function actionOfferReminders(sb: Sb) {
  const { data: rows, error } = await sb.rpc("pro_offer_reminder_targets");
  if (error) {
    console.error(`pro: reminder targets failed: ${error.message}`);
    return { ok: false };
  }
  const byUser = new Map<string, { ends: string; tokens: string[] }>();
  for (const r of (rows ?? []) as { user_id: string; offer_ends_at: string; token: string }[]) {
    const g = byUser.get(r.user_id) ?? { ends: r.offer_ends_at, tokens: [] };
    if (r.token && !g.tokens.includes(r.token)) g.tokens.push(r.token);
    byUser.set(r.user_id, g);
  }
  const messages: Record<string, unknown>[] = [];
  for (const g of byUser.values()) {
    const days = Math.max(1, Math.ceil((Date.parse(g.ends) - Date.now()) / 86_400_000));
    const when = days === 1 ? "tomorrow" : days === 7 ? "in a week" : `in ${days} days`;
    for (const to of g.tokens) {
      messages.push({
        to,
        sound: "default",
        title: `Your early Pro price ends ${when}`,
        body: `Lock in Pro at $2.99 a month before ${offerDate(g.ends)}. After that, Pro is $4.99 a month for new members.`,
        data: { screen: "paywall" },
      });
    }
  }
  const sent = await sendExpo(messages);
  if (byUser.size > 0) {
    await sb.from("pro_users").update({ offer_reminder_sent_at: new Date().toISOString() })
      .in("user_id", [...byUser.keys()]);
  }
  return { ok: true, users: byUser.size, sent };
}

async function run(req: Request): Promise<Response> {
  const env = readEnv();
  if (!env) return jsonResponse({ ok: false, error: "misconfigured" }, 500);
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ ok: false, error: "bad_request" }, 400);
  }
  const sb = createClient(env.supabaseUrl, env.serviceKey, { auth: { persistSession: false } });
  const action = String(body.action ?? "");

  if (action === "status") return jsonResponse(await actionStatus(req, env, sb));

  if (action === "offer_reminders") {
    if (!(await isCron(req, sb))) return jsonResponse({ ok: false, error: "forbidden" }, 403);
    return jsonResponse(await actionOfferReminders(sb));
  }

  if (action === "launch_check") {
    if (!(await isCron(req, sb))) return jsonResponse({ ok: false, error: "forbidden" }, 403);
    return jsonResponse(await actionLaunchCheck(sb));
  }

  if (action.startsWith("admin_")) {
    const caller = await callerOf(req, env);
    if (!caller || !(await isAdmin(caller.asUser))) return jsonResponse({ ok: false, error: "not_admin" });
    switch (action) {
      case "admin_list": return jsonResponse(await actionAdminList(sb));
      case "admin_grant": return jsonResponse(await actionAdminGrant(sb, env, body));
      case "admin_revoke": return jsonResponse(await actionAdminRevoke(sb, env, body.grantId));
    }
  }
  return jsonResponse({ ok: false, error: "unknown_action" }, 400);
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  try {
    return await run(req);
  } catch (e) {
    console.error(`pro: unexpected error: ${e instanceof Error ? e.message : e}`);
    return jsonResponse({ ok: false, error: "failed" }, 500);
  }
});
