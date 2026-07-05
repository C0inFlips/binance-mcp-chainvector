// src/tools/chainvector/predictions.ts
//
// Prediction-market and options-context tools: Polymarket/Kalshi market
// discovery, quote history, taker tape, settled results, quote stability and
// model-vs-market edge, plus options max pain and implied probability for
// cross-checking the probability engine.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { cvGet } from "../../config/chainvectorClient.js";
import { cvSuccess, cvFailure } from "./util.js";

export function registerChainVectorPredictionTools(server: McpServer) {
    server.tool(
        "chainvectorPredictionsMarkets",
        "ChainVector prediction-market discovery: live Polymarket/Kalshi crypto " +
        "markets with venue market ids, series, strikes and close times. The " +
        "market_id values feed the stability/edge/quotes tools.",
        {
            venue: z.enum(["polymarket", "kalshi"]).default("polymarket").describe("Prediction venue"),
            series: z.string().optional().describe("Series filter, e.g. btc-updown-5m or KXBTC15M"),
        },
        async ({ venue, series }) => {
            try {
                const data = await cvGet("predictions/markets", { venue, series }, 30_000);
                return cvSuccess(`ChainVector prediction markets (${venue})`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorPredictionsQuotes",
        "ChainVector prediction-market quote history: recent YES top-of-book " +
        "samples (~10s cadence) for one market. Reconstructs how the crowd " +
        "repriced an outcome.",
        {
            venue: z.enum(["polymarket", "kalshi"]).default("polymarket").describe("Prediction venue"),
            market_id: z.string().describe("Venue market id (from chainvectorPredictionsMarkets)"),
            limit: z.number().optional().describe("Max samples, default 50"),
        },
        async ({ venue, market_id, limit }) => {
            try {
                const data = await cvGet("predictions/quotes", { venue, market_id, limit });
                return cvSuccess(`ChainVector prediction quotes (${venue}/${market_id})`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorPredictionsTrades",
        "ChainVector prediction-market taker tape across a series: who is " +
        "lifting YES vs NO and at what price. Order-flow context for an outcome.",
        {
            venue: z.enum(["polymarket", "kalshi"]).default("polymarket").describe("Prediction venue"),
            series: z.string().describe("Series slug/ticker, e.g. btc-updown-5m"),
            limit: z.number().optional().describe("Max rows, default 100"),
        },
        async ({ venue, series, limit }) => {
            try {
                const data = await cvGet("predictions/trades", { venue, series, limit });
                return cvSuccess(`ChainVector prediction trades (${venue}/${series})`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorPredictionsResults",
        "ChainVector settled prediction-market outcomes for a series — " +
        "calibration ground truth (how often did YES actually win at each " +
        "price?).",
        {
            venue: z.enum(["polymarket", "kalshi"]).default("polymarket").describe("Prediction venue"),
            series: z.string().describe("Series slug/ticker, e.g. btc-updown-5m"),
            limit: z.number().optional().describe("Max rows, default 200"),
        },
        async ({ venue, series, limit }) => {
            try {
                const data = await cvGet("predictions/results", { venue, series, limit }, 60_000);
                return cvSuccess(`ChainVector prediction results (${venue}/${series})`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorPredictionsStability",
        "ChainVector prediction bid-price stability for one market: " +
        "stability_score 0-100 (100 = tight frozen quote — the crowd agrees) " +
        "and signed momentum_score -100..+100 (YES-mid repricing speed) over " +
        "30s/1m/5m windows. A churning or adversely-repricing quote is an entry " +
        "veto.",
        {
            venue: z.enum(["polymarket", "kalshi"]).default("polymarket").describe("Prediction venue"),
            market_id: z.string().describe("Venue market id"),
        },
        async ({ venue, market_id }) => {
            try {
                const data = await cvGet("predictions/stability", { venue, market_id });
                return cvSuccess(`ChainVector prediction stability (${venue}/${market_id})`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorPredictionsEdge",
        "ChainVector model-vs-market edge: the probability-engine ensemble " +
        "repriced against a prediction market's live quote — model_prob, " +
        "market_prob, buy_edge and sell_edge net of the spread. Positive " +
        "buy_edge = the market underprices the outcome per the model.",
        {
            venue: z.enum(["polymarket", "kalshi"]).default("polymarket").describe("Prediction venue"),
            market_id: z.string().describe("Venue market id (full MC precision for one market)"),
        },
        async ({ venue, market_id }) => {
            try {
                const data = await cvGet("predictions/edge", { venue, market_id });
                return cvSuccess(`ChainVector prediction edge (${venue}/${market_id})`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorOptionsMaxPain",
        "ChainVector options max pain: the expiry price that minimizes total " +
        "option-holder payout, plus open-interest walls by strike. Price often " +
        "pins near max pain into large expiries.",
        {
            currency: z.string().default("BTC").describe("Underlying, e.g. BTC or ETH"),
            expiry: z.string().optional().describe("Expiry date filter, e.g. 26JUL26; omit for nearest"),
        },
        async ({ currency, expiry }) => {
            try {
                const data = await cvGet("options/max-pain", { currency, expiry }, 60_000);
                return cvSuccess(`ChainVector options max pain for ${currency}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    server.tool(
        "chainvectorOptionsImpliedProbability",
        "ChainVector options-implied probability: the risk-neutral probability " +
        "distribution extracted from listed option prices — P(price above/below " +
        "strikes at expiry) per the options market. Cross-check the probability " +
        "engine against what option traders are paying for.",
        {
            currency: z.string().default("BTC").describe("Underlying, e.g. BTC or ETH"),
            expiry: z.string().optional().describe("Expiry date filter, e.g. 26JUL26; omit for nearest"),
            target: z.number().optional().describe("Optional strike/price of interest"),
        },
        async ({ currency, expiry, target }) => {
            try {
                const data = await cvGet("options/implied-probability", { currency, expiry, target }, 60_000);
                return cvSuccess(`ChainVector options implied probability for ${currency}`, data);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );
}
