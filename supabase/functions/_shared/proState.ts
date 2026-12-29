// Shared by the pro and revenuecat-webhook functions: works out whether an
// account is Pro right now and writes it to pro_users.
//
// Order (Dec 29 review): a paid subscription wins, then a free grant from
// the admin screen (pro_grants, the longest one still running), then a
// RevenueCat promotional entitlement made outside the app, else free.
// Paid subscriptions are read from RevenueCat's subscriptions list, not
// from the entitlement, because RevenueCat reports the entitlement from
// whichever product ends last, which for a "forever" grant is the 2099
// promo even when the person also pays.

// deno-lint-ignore no-explicit-any
type Sb = any;

export type ProState = {
  isPro: boolean;
  source: "purchase" | "grant" | null;
  product: string | null;
  expiresAt: string | null;
};

export const FREE: ProState = { isPro: false, source: null, product: null, expiresAt: null };

const RC_BASE = "https://api.revenuecat.com/v1";

/** RevenueCat customer (GET /v1/subscribers/{id}), or null on any failure. */
// deno-lint-ignore no-explicit-any
export async function rcSubscriber(rcKey: string, userId: string): Promise<any | null> {
  if (!rcKey) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(`${RC_BASE}/subscribers/${encodeURIComponent(userId)}`, {
      headers: { Authorization: `Bearer ${rcKey}` },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function isPromo(product: string, store: unknown): boolean {
  return store === "promotional" || product.startsWith("rc_promo");
}

/** The paid store subscription that ends last, if one is running. */
// deno-lint-ignore no-explicit-any
export function paidFrom(customer: any): ProState | null {
  const subs = (customer?.subscriber?.subscriptions ?? {}) as Record<string, Record<string, unknown>>;
  let best: { product: string; end: number } | null = null;
  for (const [product, s] of Object.entries(subs)) {
    if (isPromo(product, s.store) || s.refunded_at) continue;
    const exp = typeof s.expires_date === "string" ? Date.parse(s.expires_date) : NaN;
    const grace = typeof s.grace_period_expires_date === "string" ? Date.parse(s.grace_period_expires_date) : NaN;
    const end = Math.max(Number.isFinite(exp) ? exp : 0, Number.isFinite(grace) ? grace : 0);
    if (end > Date.now() && (!best || end > best.end)) best = { product, end };
  }
  return best
    ? { isPro: true, source: "purchase", product: best.product, expiresAt: new Date(best.end).toISOString() }
    : null;
}

/** A running RevenueCat promotional entitlement (granted outside the app). */
// deno-lint-ignore no-explicit-any
export function promoFrom(customer: any, entitlement: string): ProState | null {
  const ent = customer?.subscriber?.entitlements?.[entitlement];
  if (!ent) return null;
  const product: string = ent.product_identifier ?? "";
  const store = customer?.subscriber?.subscriptions?.[product]?.store;
  if (!isPromo(product, store)) return null;
  const expires: string | null = ent.expires_date ?? null;
  if (expires !== null && Date.parse(expires) <= Date.now()) return null;
  return { isPro: true, source: "grant", product: null, expiresAt: expires };
}

/** The longest free grant still running for the account (null end = forever). */
export async function grantFrom(sb: Sb, userId: string): Promise<ProState | null> {
  const { data, error } = await sb.from("pro_grants").select("ends_at")
    .eq("user_id", userId).not("applied_at", "is", null).is("revoked_at", null);
  if (error || !data) return null;
  let running = false;
  let longest: number | null = 0;
  for (const g of data as { ends_at: string | null }[]) {
    if (g.ends_at === null) { running = true; longest = null; break; }
    const end = Date.parse(g.ends_at);
    if (end > Date.now()) {
      running = true;
      if (longest !== null && end > longest) longest = end;
    }
  }
  if (!running) return null;
  return {
    isPro: true,
    source: "grant",
    product: null,
    expiresAt: longest === null ? null : new Date(longest).toISOString(),
  };
}

/** The stored plan, when it is a paid plan that hasn't ended. */
async function storedPaid(sb: Sb, userId: string): Promise<ProState | null> {
  const { data: row } = await sb.from("pro_users")
    .select("is_pro,pro_source,pro_product,pro_expires_at").eq("user_id", userId).maybeSingle();
  if (!row?.is_pro || row.pro_source !== "purchase") return null;
  if (row.pro_expires_at && Date.parse(row.pro_expires_at) <= Date.now()) return null;
  return { isPro: true, source: "purchase", product: row.pro_product ?? null, expiresAt: row.pro_expires_at ?? null };
}

/**
 * Works out the account's plan now and writes it to pro_users.
 * `paidIfNoRc`: what to assume about a paid plan when RevenueCat can't be
 * read (the webhook passes the event's own state); left out, the stored
 * paid plan is kept.
 */
export async function syncPro(
  sb: Sb,
  userId: string,
  rc: { key: string; entitlement: string },
  paidIfNoRc?: ProState | null,
): Promise<{ state: ProState; error: string | null }> {
  const customer = await rcSubscriber(rc.key, userId);
  const paid = customer
    ? paidFrom(customer)
    : paidIfNoRc !== undefined
      ? (paidIfNoRc?.source === "purchase" && paidIfNoRc.isPro ? paidIfNoRc : null)
      : await storedPaid(sb, userId);
  const grant = await grantFrom(sb, userId);
  const promo = customer ? promoFrom(customer, rc.entitlement) : null;
  const state = paid ?? grant ?? promo ?? FREE;
  const { error } = await sb.from("pro_users").upsert({
    user_id: userId,
    is_pro: state.isPro,
    pro_source: state.source,
    pro_product: state.product,
    pro_expires_at: state.expiresAt,
    pro_updated_at: new Date().toISOString(),
  }, { onConflict: "user_id" });
  return { state, error: error ? String(error.message ?? error) : null };
}
