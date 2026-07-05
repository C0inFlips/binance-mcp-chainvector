// src/tools/chainvector/flow.ts
//
// Order-flow and microstructure tools: taker CVD, long/short ratios, whale
// pressure, cross-venue order-book imbalance, resting walls and
// exchange-reported positioning.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { cvGet } from "../../config/chainvectorClient.js";
import { cvSuccess, cvFailure } from "./util.js";

export function registerChainVectorFlowTools(server: McpServer) {
    server.tool(
        "chainvectorOrderflowCvd",
        "ChainVector taker order-flow (CVD): buy vs sell taker volume per " +
        "bucket, cross-exchange aggregated. Rising CVD = net aggressive buying. " +
        "Confirm a direction before entering: flow against the trade is the " +
        "classic fade signal.",
        {
            symbol: z.string().default("BTC").describe("Substring match, e.g. BTC or BTC-USDT-PERP"),
            interval: z.enum(["1m", "5m", "15m", "1h", "4h"]).default("5m").describe("Bucket interval"),
            exchange: z.string().optional().describe("One venue id; omit for the cross-exchange aggregate"),
        },
        async ({ symbol, interval, exchange }) => {
            try {
                const data = await cvGet("orderflow/cvd", { symbol, interval, exchange });
                return cvSuccess(`ChainVector CVD for ${symbol} (${interval})`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorLongShort",
        "ChainVector long/short taker ratio per bucket: the fraction of taker " +
        "volume hitting the ask (longs) vs the bid (shorts), cross-exchange. " +
        "Extremes flag one-sided positioning that squeezes easily.",
        {
            symbol: z.string().default("BTC").describe("Substring match, e.g. BTC"),
            interval: z.enum(["5m", "15m", "1h", "4h"]).default("15m").describe("Bucket interval"),
        },
        async ({ symbol, interval }) => {
            try {
                const data = await cvGet("long-short", { symbol, interval });
                return cvSuccess(`ChainVector long/short for ${symbol}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorWhalePressure",
        "ChainVector whale pressure: large-trade (>= min_notional USD) taker " +
        "aggression over 1m/5m/15m windows -> pressure_score 0-100 with " +
        "direction buying/selling. Whales leaning one way while price is flat " +
        "often front-runs the move.",
        {
            symbol: z.string().default("BTC").describe("Substring match, default BTC"),
            min_notional: z.number().optional().describe("Whale threshold in USD, default 100000 (10k-10M)"),
        },
        async ({ symbol, min_notional }) => {
            try {
                const data = await cvGet("whale-pressure", { symbol, min_notional });
                return cvSuccess(`ChainVector whale pressure for ${symbol}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorOrderbookImbalance",
        "ChainVector order-book depth imbalance at 5/10/20 levels in [-1, +1] " +
        "(+ = bid-heavy) plus a microprice tilt in bps. A book leaning hard " +
        "against a candidate trade is a warning; leaning with it is confirmation.",
        {
            symbol: z.string().default("BTC-USDT").describe("Normalized symbol, e.g. BTC-USDT"),
            exchange: z.string().default("binance").describe("Venue id"),
            depths: z.string().optional().describe("Comma-separated level counts, default 5,10,20"),
        },
        async ({ symbol, exchange, depths }) => {
            try {
                const data = await cvGet("orderbook/imbalance", { symbol, exchange, depths });
                return cvSuccess(`ChainVector book imbalance for ${symbol} on ${exchange}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorOrderbookWalls",
        "ChainVector resting liquidity walls: unusually large limit orders " +
        "(>= min_usd) currently resting in the book, with age and distance from " +
        "mid. Walls act as magnets/support until pulled — natural take-profit " +
        "and stop anchor levels.",
        {
            symbol: z.string().default("BTC-USDT").describe("Normalized symbol, e.g. BTC-USDT"),
            exchange: z.string().default("binance").describe("Venue id"),
            min_usd: z.number().optional().describe("Wall threshold in USD; defaults 400K BTC / 250K ETH / 100K others"),
            window: z.number().optional().describe("Lookback in minutes, default 30, max 240"),
        },
        async ({ symbol, exchange, min_usd, window }) => {
            try {
                const data = await cvGet("orderbook/walls", { symbol, exchange, min_usd, window });
                return cvSuccess(`ChainVector orderbook walls for ${symbol} on ${exchange}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorPositioning",
        "ChainVector exchange-reported positioning: global account long/short " +
        "ratio, top-trader account and position ratios per venue. Crowded " +
        "retail positioning against top traders is a contrarian tell.",
        {
            symbol: z.string().default("BTC").describe("Base asset, default BTC"),
            history: z.boolean().optional().describe("true for the time series; default snapshot"),
            metric: z.enum(["global_account", "top_account", "top_position"]).optional().describe("History mode: which ratio"),
            interval: z.enum(["5m", "15m", "1h", "4h"]).optional().describe("History mode bucket, default 15m"),
        },
        async ({ symbol, history, metric, interval }) => {
            try {
                const data = await cvGet("positioning", { symbol, history, metric, interval });
                return cvSuccess(`ChainVector positioning for ${symbol}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );
}
