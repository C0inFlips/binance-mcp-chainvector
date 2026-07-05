// src/tools/chainvector/derivatives.ts
//
// Derivatives-context tools: funding rates (current / OI-weighted /
// arbitrage / squeeze), spot-perp basis, open interest and the liquidation
// suite (tape, cascade risk, heatmap).

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { cvGet } from "../../config/chainvectorClient.js";
import { cvSuccess, cvFailure } from "./util.js";

export function registerChainVectorDerivativesTools(server: McpServer) {
    server.tool(
        "chainvectorFundingCurrent",
        "ChainVector current funding rates across every tracked perp venue, " +
        "normalized to a common scale with countdown to the next funding event. " +
        "Extreme funding = crowded side paying to stay in — squeeze fuel.",
        {
            symbol: z.string().optional().describe("Case-insensitive substring filter, e.g. BTC; omit for all"),
        },
        async ({ symbol }) => {
            try {
                const data = await cvGet("funding/current", { symbol });
                return cvSuccess(`ChainVector current funding${symbol ? ` for ${symbol}` : ""}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorFundingWeighted",
        "ChainVector OI-weighted funding composite per asset: one number that " +
        "summarizes what the market as a whole is paying, weighted by venue " +
        "open interest (large venues dominate, small outliers don't distort).",
        {
            base: z.string().optional().describe("Filter to one asset, e.g. BTC; omit for all"),
        },
        async ({ base }) => {
            try {
                const data = await cvGet("funding/weighted", { base });
                return cvSuccess(`ChainVector weighted funding${base ? ` for ${base}` : ""}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorFundingArbitrage",
        "ChainVector funding arbitrage scan: best long/short venue pair per " +
        "asset by annualized funding spread (long the venue paying you, short " +
        "the venue charging). spread_apr is gross carry before fees/slippage.",
        {
            base: z.string().optional().describe("Filter to one asset, e.g. BTC; omit for all"),
            min_oi_usd: z.number().optional().describe("Min venue OI in USD for pair selection, default 1000000"),
        },
        async ({ base, min_oi_usd }) => {
            try {
                const data = await cvGet("funding/arbitrage", { base, min_oi_usd });
                return cvSuccess(`ChainVector funding arbitrage${base ? ` for ${base}` : ""}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorFundingSqueeze",
        "ChainVector funding-squeeze gauge: aggregate_score 0-100, the crowded " +
        "side and the squeeze_direction price would move if the crowd unwinds. " +
        "High score + confirming cascade risk = the unwind has started.",
        {
            symbol: z.string().default("BTC").describe("Base asset, default BTC"),
        },
        async ({ symbol }) => {
            try {
                const data = await cvGet("funding/squeeze", { symbol });
                return cvSuccess(`ChainVector funding squeeze for ${symbol}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorBasis",
        "ChainVector spot-perp basis per venue: perp premium/discount vs spot " +
        "in bps with annualized carry. Persistent premium = leveraged longs " +
        "crowding; discount = shorts. Also the input for cash-and-carry trades.",
        {
            base: z.string().default("BTC").describe("Asset symbol, default BTC"),
        },
        async ({ base }) => {
            try {
                const data = await cvGet("basis", { base });
                return cvSuccess(`ChainVector basis for ${base}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorOpenInterest",
        "ChainVector open-interest history: per-venue or aggregated OI over " +
        "time. OI rising with price = new longs (trend fuel); OI falling on a " +
        "rally = short covering (weaker move).",
        {
            symbol: z.string().default("BTC").describe("Base asset, e.g. BTC"),
            interval: z.string().optional().describe("Bucket, e.g. 5m, 15m, 1h"),
            exchange: z.string().optional().describe("One venue id; omit for all"),
            from: z.number().optional().describe("Start time, Unix ms"),
            limit: z.number().optional().describe("Max rows"),
        },
        async ({ symbol, interval, exchange, from, limit }) => {
            try {
                const data = await cvGet("open-interest/history", { symbol, interval, exchange, from, limit }, 30_000);
                return cvSuccess(`ChainVector open interest for ${symbol}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorLiquidations",
        "ChainVector liquidation tape: forced-closure events across venues " +
        "with side and USD size. Clusters of long liquidations mark capitulation " +
        "lows; short-liq clusters mark blow-off tops.",
        {
            symbol: z.string().default("BTC").describe("Base asset, e.g. BTC"),
            from: z.number().optional().describe("Start time, Unix ms"),
            limit: z.number().optional().describe("Max rows"),
        },
        async ({ symbol, from, limit }) => {
            try {
                const data = await cvGet("liquidations", { symbol, from, limit });
                return cvSuccess(`ChainVector liquidations for ${symbol}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorCascadeRisk",
        "ChainVector liquidation cascade risk: 0-100 composite (recent liq " +
        "burst/rate, OI change, leverage proxy) plus cascade_side — which side " +
        "(longs/shorts) would be force-closed. Never enter WITH a likely cascade " +
        "against you; an exhausting cascade is the cascade-fade setup.",
        {
            symbol: z.string().default("BTC").describe("Base asset, e.g. BTC"),
        },
        async ({ symbol }) => {
            try {
                const data = await cvGet("liquidations/cascade-risk", { symbol });
                return cvSuccess(`ChainVector cascade risk for ${symbol}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorLiquidationHeatmap",
        "ChainVector liquidation heatmap: estimated resting liquidation " +
        "clusters (price bins x long/short USD) built from OI and leverage " +
        "distributions. Price gravitates toward dense clusters — natural " +
        "targets and danger zones for stop placement.",
        {
            symbol: z.string().default("BTC").describe("Base asset, e.g. BTC"),
            window: z.string().optional().describe("Cluster window, e.g. 4h, 12h, 24h"),
        },
        async ({ symbol, window }) => {
            try {
                const data = await cvGet("liquidations/heatmap", { symbol, window }, 30_000);
                return cvSuccess(`ChainVector liquidation heatmap for ${symbol}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );
}
