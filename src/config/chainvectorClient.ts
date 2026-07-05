// src/config/chainvectorClient.ts
//
// ChainVector market-intelligence client (https://chainvector.com/docs).
// The SOLE signals provider for this MCP server: momentum, regime, risk
// index, probability engine, order flow, whale pressure, funding squeeze,
// liquidation cascade risk / heatmap, prediction markets, options context.
//
// Auth: CHAINVECTOR_API_KEY env var (keys look like cv_live_...), sent as a
// Bearer token. Responses use the standard ChainVector envelope
// { success, data, meta } — cvGet unwraps and returns `data`.
//
// A small TTL cache keeps repeated tool calls inside one agent turn from
// burning rate limit; 429s set a cooldown honoring Retry-After.

const CHAINVECTOR_BASE =
    process.env.CHAINVECTOR_BASE_URL ?? "https://chainvector.com/api/v1";

const API_KEY = process.env.CHAINVECTOR_API_KEY ?? "";

type CacheEntry = { at: number; value: unknown };
const cache = new Map<string, CacheEntry>();
let cooldownUntil = 0;

export class ChainVectorError extends Error {
    constructor(message: string, public readonly status?: number) {
        super(message);
        this.name = "ChainVectorError";
    }
}

export function chainvectorConfigured(): boolean {
    return API_KEY.length > 0;
}

/**
 * GET one ChainVector endpoint and return the envelope's `data`.
 * @param path   e.g. "signals/snapshot" (no leading slash, no /api/v1 prefix)
 * @param params query parameters; null/undefined values are dropped
 * @param ttlMs  cache TTL (default 5s) — repeated calls within one agent
 *               turn reuse the same sample
 */
export async function cvGet(
    path: string,
    params: Record<string, string | number | boolean | undefined | null> = {},
    ttlMs = 5_000
): Promise<any> {
    if (!API_KEY) {
        throw new ChainVectorError(
            "CHAINVECTOR_API_KEY is not set. Create a key at https://chainvector.com " +
            "and add it to the MCP server env (keys look like cv_live_...)."
        );
    }
    const now = Date.now();
    if (now < cooldownUntil) {
        throw new ChainVectorError(
            `ChainVector rate limit cooldown active for another ` +
            `${Math.ceil((cooldownUntil - now) / 1000)}s (previous 429).`,
            429
        );
    }

    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    }
    const url = `${CHAINVECTOR_BASE}/${path}${qs.size ? `?${qs}` : ""}`;

    const hit = cache.get(url);
    if (hit && now - hit.at < ttlMs) return hit.value;

    const res = await fetch(url, {
        headers: {
            Authorization: `Bearer ${API_KEY}`,
            "User-Agent": "binance-mcp-chainvector/1.0",
        },
    });

    if (res.status === 429) {
        const retry = Number(res.headers.get("Retry-After") ?? 30);
        cooldownUntil = Date.now() + Math.max(5, retry) * 1000;
        throw new ChainVectorError(
            `ChainVector rate limited (429). Backing off ${Math.max(5, retry)}s.`,
            429
        );
    }
    if (!res.ok) {
        let detail = "";
        try {
            const body: any = await res.json();
            detail = body?.error?.message ?? body?.message ?? "";
        } catch { /* non-JSON error body */ }
        throw new ChainVectorError(
            `ChainVector ${path} failed: HTTP ${res.status}${detail ? ` — ${detail}` : ""}`,
            res.status
        );
    }

    const payload: any = await res.json();
    if (payload?.success === false) {
        throw new ChainVectorError(
            `ChainVector ${path} returned success=false: ` +
            `${payload?.error?.message ?? "unknown error"}`
        );
    }
    const data = payload?.data ?? payload;
    cache.set(url, { at: Date.now(), value: data });
    if (cache.size > 256) {
        const oldest = [...cache.keys()].slice(0, cache.size - 256);
        for (const k of oldest) cache.delete(k);
    }
    return data;
}

// ── Shared helpers for the strategy advisors ─────────────────────────────────
export function num(v: unknown): number {
    const n = typeof v === "string" ? parseFloat(v) : (v as number);
    return Number.isFinite(n) ? (n as number) : 0;
}

export function str(v: unknown): string {
    return typeof v === "string" ? v : "";
}

export function round4(v: number): number {
    return Math.round(v * 10_000) / 10_000;
}

/** +1 for up/long/rising, −1 for down/short/falling, 0 otherwise. */
export function dirSign(direction: string): number {
    if (["up", "long", "rising", "buying"].includes(direction)) return 1;
    if (["down", "short", "falling", "selling"].includes(direction)) return -1;
    return 0;
}

/** True when a cascade/crowd side matches a candidate entry direction. */
export function sideMatches(side: string, direction: string): boolean {
    return (
        ((side === "longs" || side === "long") && direction === "long") ||
        ((side === "shorts" || side === "short") && direction === "short")
    );
}

/** Base asset of a Binance symbol: BTCUSDT -> BTC, ETHUSDC -> ETH. */
export function baseAsset(symbol: string): string {
    const s = symbol.toUpperCase().trim();
    for (const quote of ["USDT", "USDC", "FDUSD", "TUSD", "BUSD", "USD", "BTC", "ETH", "BNB", "EUR", "TRY"]) {
        if (s.endsWith(quote) && s.length > quote.length) {
            return s.slice(0, s.length - quote.length);
        }
    }
    return s;
}
