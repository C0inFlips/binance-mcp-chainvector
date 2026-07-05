// src/tools/chainvector/signals.ts
//
// Core ChainVector signal tools: the one-call decision snapshot, cross-venue
// momentum scorecard, lead-lag, regime classifier, risk index, signal
// history, volatility battery, technical indicators and the probability
// engine. These are the primary inputs for the strategy templates in
// src/tools/chainvector-strategy/.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { cvGet } from "../../config/chainvectorClient.js";
import { cvSuccess, cvFailure } from "./util.js";

export function registerChainVectorSignalTools(server: McpServer) {
    server.tool(
        "chainvectorSignalsSnapshot",
        "ChainVector one-call bot decision snapshot for a base asset: cross-venue " +
        "futures momentum scorecard, order-book imbalance, whale pressure, " +
        "liquidation cascade risk, OI-weighted funding and the squeeze gauge, all " +
        "sampled at the same instant. The cheapest way to read the whole signal " +
        "stack before a trade.",
        {
            symbol: z.string().default("BTC").describe("Base asset, e.g. BTC, ETH, SOL"),
            min_notional: z.number().optional().describe("Whale threshold in USD (10k-10M, default 100000)"),
        },
        async ({ symbol, min_notional }) => {
            try {
                const data = await cvGet("signals/snapshot", { symbol, min_notional });
                return cvSuccess(`ChainVector signals snapshot for ${symbol}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorMomentum",
        "ChainVector cross-venue futures momentum scorecard: vol-normalized " +
        "aggregate score in -100..+100 (positive = rising), per-venue breakdown, " +
        "breadth_up (fraction of venues rising) and score_dispersion (venue " +
        "disagreement). Use as an EV weight when it agrees with a trade idea and " +
        "a veto when strongly against (|score| >= 60 opposing).",
        {
            symbol: z.string().default("BTC").describe("Base asset, e.g. BTC"),
            type: z.enum(["perp", "spot"]).default("perp").describe("Market type for the scorecard"),
        },
        async ({ symbol, type }) => {
            try {
                const data = await cvGet("momentum", { symbol, type });
                return cvSuccess(`ChainVector momentum for ${symbol} (${type})`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorLeadLag",
        "ChainVector lead-lag matrix: which venue's price moves FIRST for an " +
        "asset (cross-correlation over a rolling window). If a leader venue just " +
        "moved, laggard venues (including Binance) tend to follow within seconds.",
        {
            symbol: z.string().default("BTC").describe("Base asset, e.g. BTC"),
            window: z.enum(["5m", "10m", "30m"]).default("10m").describe("Correlation window"),
        },
        async ({ symbol, window }) => {
            try {
                const data = await cvGet("lead-lag", { symbol, window });
                return cvSuccess(`ChainVector lead-lag for ${symbol}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorRegime",
        "ChainVector market regime classifier: trending / choppy / quiet / " +
        "squeeze_setup / cascading, with direction, 0-1 confidence and a " +
        "rationale. The regime decides WHICH strategy template applies: trending " +
        "-> momentum, choppy/quiet -> meanrev, squeeze_setup -> squeeze, " +
        "cascading -> cascade-fade or stand aside.",
        {
            symbol: z.string().default("BTC").describe("Base asset, e.g. BTC"),
        },
        async ({ symbol }) => {
            try {
                const data = await cvGet("regime", { symbol });
                return cvSuccess(`ChainVector regime for ${symbol}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorRiskIndex",
        "ChainVector Risk Index: one 0-100 market-stress number per asset " +
        "(cascade 25% + squeeze 20% + vol stress 20% + funding extremity 15% + " +
        "whale aggression 10% + book fragility 10%). Labels: <25 calm, 25-45 " +
        "normal, 45-65 elevated, 65-80 high, 80+ extreme. Use as a circuit " +
        "breaker: no new entries while the index is high/extreme.",
        {
            symbol: z.string().optional().describe("Filter to one asset, e.g. BTC; omit for all assets + market composite"),
            history: z.boolean().optional().describe("true for the replayed time series instead of the snapshot"),
        },
        async ({ symbol, history }) => {
            try {
                const data = await cvGet("risk-index", { symbol, history });
                return cvSuccess(`ChainVector risk index${symbol ? ` for ${symbol}` : ""}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorSignalsHistory",
        "ChainVector signal history: replay past snapshot + regime samples for " +
        "an asset (BTC/ETH/SOL/XRP/DOGE) to see how momentum, whale pressure or " +
        "the regime evolved. Useful for backtesting a strategy template or " +
        "explaining what changed before a move.",
        {
            symbol: z.string().default("BTC").describe("BTC (default), ETH, SOL, XRP or DOGE"),
            from: z.number().optional().describe("Start time, Unix ms"),
            to: z.number().optional().describe("End time, Unix ms (default now)"),
            interval: z.enum(["raw", "1m", "5m", "15m", "1h"]).default("15m").describe("Bucket size (last sample per bucket)"),
            limit: z.number().optional().describe("Max rows, default 1000, cap 5000"),
        },
        async ({ symbol, from, to, interval, limit }) => {
            try {
                const data = await cvGet("signals/history", { symbol, from, to, interval, limit }, 30_000);
                return cvSuccess(`ChainVector signal history for ${symbol}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorVolatility",
        "ChainVector realized-volatility battery for a market: close-to-close, " +
        "Parkinson, Garman-Klass and EWMA vols over a window, optional expected " +
        "move over a precise horizon (e.g. '37m'), and optional percentile rank " +
        "vs the trailing 7 days. Use it to size stops/targets and to detect " +
        "vol-compression setups.",
        {
            symbol: z.string().default("BTC-USDT").describe("Normalized symbol, e.g. BTC-USDT"),
            exchange: z.string().default("binance").describe("Venue for the bar source"),
            window: z.string().default("24h").describe("Any duration 30m-7d, e.g. 45m, 4h, 24h, 3d"),
            horizon: z.string().optional().describe("Optional TTE for the expected move, e.g. 90s, 37m, 2h"),
            percentile: z.boolean().optional().describe("true to rank current vol vs the trailing 7d"),
        },
        async ({ symbol, exchange, window, horizon, percentile }) => {
            try {
                const data = await cvGet("volatility", { symbol, exchange, window, horizon, percentile });
                return cvSuccess(`ChainVector volatility for ${symbol}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorIndicators",
        "ChainVector technical indicators computed server-side on tick-derived " +
        "bars: RSI, EMA/MA ladder, MACD, ATR and Bollinger bands for any " +
        "interval 1m-1d. Same numbers every agent run — no local candle math.",
        {
            symbol: z.string().default("BTC-USDT").describe("Normalized symbol, e.g. BTC-USDT"),
            exchange: z.string().default("binance").describe("Venue for the bar source"),
            interval: z.enum(["1m", "5m", "15m", "1h", "4h", "1d"]).default("15m").describe("Bar interval"),
            indicators: z.string().default("rsi,ema,macd,atr,boll").describe("Comma list: rsi, ema, ma, macd, atr, boll"),
            limit: z.number().optional().describe("Points returned, default 100, cap 500"),
        },
        async ({ symbol, exchange, interval, indicators, limit }) => {
            try {
                const data = await cvGet("indicators", { symbol, exchange, interval, indicators, limit });
                return cvSuccess(`ChainVector indicators for ${symbol} (${interval})`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorProbability",
        "ChainVector probability engine: P(price > target at horizon end) from " +
        "a six-estimator convex ensemble (Gaussian CDF, 5-state Markov, " +
        "Black-Scholes digital, GBM Monte Carlo, Student-t Monte Carlo, " +
        "empirical bootstrap) on tick-derived 1m bars. kind=touch gives P(price " +
        "touches target before horizon end); kind=range with low/high gives " +
        "P(low < price < high). Horizon is free-form 30s-24h, or pass close_ts " +
        "(Unix ms) for an exact time-to-close. targets=a,b,c prices a strike " +
        "ladder in one call. Use for take-profit/stop placement and for pricing " +
        "any binary outcome.",
        {
            symbol: z.string().default("BTC-USDT").describe("Normalized symbol, e.g. BTC-USDT"),
            exchange: z.string().default("binance").describe("Venue for the bar source"),
            target: z.number().optional().describe("Strike/barrier price (kind=terminal or touch)"),
            targets: z.string().optional().describe("Comma-separated strike ladder, max 25 (kind=terminal)"),
            horizon: z.string().default("15m").describe("Any duration 30s-24h, e.g. 90s, 7.5m, 1h"),
            close_ts: z.number().optional().describe("Exact close time (Unix ms) — overrides horizon"),
            kind: z.enum(["terminal", "touch", "range"]).default("terminal").describe("Probability kind"),
            low: z.number().optional().describe("Range lower bound (kind=range)"),
            high: z.number().optional().describe("Range upper bound (kind=range)"),
        },
        async ({ symbol, exchange, target, targets, horizon, close_ts, kind, low, high }) => {
            try {
                const data = await cvGet("probability", {
                    symbol, exchange, target, targets, horizon, close_ts, kind, low, high,
                });
                return cvSuccess(`ChainVector ${kind} probability for ${symbol}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );
}
