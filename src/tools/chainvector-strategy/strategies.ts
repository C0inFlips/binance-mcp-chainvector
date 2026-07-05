// src/tools/chainvector-strategy/strategies.ts
//
// ChainVector strategy templates — composite trading-decision tools.
//
// Each template fetches the ChainVector signals it needs, fuses them into a
// structured decision (action long/short/flat, direction, EV score, vetoes,
// suggested stop/target) and returns it as JSON. Templates NEVER place
// orders: execution stays with the operator through the Binance tools
// (BinanceNewOrder, TWAP algo orders, ...), keeping intelligence
// (ChainVector) and execution (Binance) cleanly separated.
//
// Veto logic mirrors the gate model used across the ChainVector-driven
// trading programs: a candidate entry is blocked when the signal stack says
// the market is likely to move against it (cascade in progress against the
// direction, crowded squeeze against the direction, market-wide stress
// extreme, or venues disagreeing so much the momentum print is unreliable).

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
    cvGet,
    num,
    str,
    round4,
    dirSign,
    sideMatches,
    baseAsset,
} from "../../config/chainvectorClient.js";
import { cvSuccess, cvFailure } from "../chainvector/util.js";

// ── Template catalogue (the user-facing "choose a strategy" surface) ─────────
const STRATEGY_CATALOG = [
    {
        name: "advise",
        tool: "chainvectorStrategyAdvise",
        idea: "Full ensemble advisor: regime gate + EV weighting + veto stack -> long/short/flat.",
        best_regime: "any (it reads the regime itself and recommends the specialist template)",
        signals: ["signals/snapshot", "regime", "risk-index"],
    },
    {
        name: "momentum",
        tool: "chainvectorStrategyMomentum",
        idea: "Momentum continuation: strong cross-venue momentum with breadth and book alignment.",
        best_regime: "trending",
        signals: ["signals/snapshot (momentum, book, cascade)"],
    },
    {
        name: "meanrev",
        tool: "chainvectorStrategyMeanRevert",
        idea: "Mean reversion: choppy/quiet regime plus an RSI or Bollinger extreme.",
        best_regime: "choppy / quiet",
        signals: ["regime", "indicators (rsi, boll)"],
    },
    {
        name: "squeeze",
        tool: "chainvectorStrategySqueeze",
        idea: "Funding squeeze: trade the direction a crowded side would unwind.",
        best_regime: "squeeze_setup",
        signals: ["funding/squeeze", "liquidations/cascade-risk"],
    },
    {
        name: "cascade-fade",
        tool: "chainvectorStrategyCascadeFade",
        idea: "Cascade fade: fade an EXHAUSTING liquidation cascade (buy the flushed side).",
        best_regime: "cascading (exhaustion phase only)",
        signals: ["liquidations/cascade-risk", "liquidations/heatmap"],
    },
    {
        name: "carry",
        tool: "chainvectorStrategyCarry",
        idea: "Delta-neutral funding carry: best long/short venue pair by annualized funding spread.",
        best_regime: "quiet (works in any regime; market-neutral)",
        signals: ["funding/arbitrage"],
    },
    {
        name: "probability-target",
        tool: "chainvectorStrategyProbabilityTarget",
        idea: "Probability-engine trade plan: P(hit target before stop) and terminal odds for exact TP/SL levels.",
        best_regime: "any (position-planning helper for an already-chosen direction)",
        signals: ["probability (terminal + touch)", "volatility"],
    },
] as const;

export function registerChainVectorStrategyTools(server: McpServer) {
    // ── strategy list ─────────────────────────────────────────────────────────
    server.tool(
        "chainvectorStrategyList",
        "List the available ChainVector strategy templates (advise, momentum, " +
        "meanrev, squeeze, cascade-fade, carry, probability-target) with the " +
        "setup each one trades, the regime it fits and the signals it reads. " +
        "Call this first when the user asks 'what strategies can I run?'.",
        {},
        async () => {
            return cvSuccess("ChainVector strategy templates", {
                templates: STRATEGY_CATALOG,
                workflow:
                    "1) chainvectorStrategyList to choose a template (or run " +
                    "chainvectorStrategyAdvise and follow its recommended_strategy). " +
                    "2) Run the template tool for the symbol. 3) Only act when " +
                    "action != 'flat' and vetoes/blockers are empty. 4) Execute with " +
                    "the Binance tools (e.g. BinanceNewOrder or the TWAP algo tools) " +
                    "sized by size_multiplier, with stops/targets from `suggested`. " +
                    "5) Re-run the template before every new entry — decisions are " +
                    "point-in-time reads, not standing orders.",
                disclaimer:
                    "Templates never place orders and are not investment advice; " +
                    "execution requires an explicit separate Binance tool call.",
            });
        }
    );

    // ── ensemble advisor ──────────────────────────────────────────────────────
    server.tool(
        "chainvectorStrategyAdvise",
        "Full ChainVector ensemble advisor for a Binance symbol: fuses the " +
        "signals snapshot (momentum, whale pressure, book imbalance, cascade, " +
        "squeeze), the regime classifier and the risk index into one structured " +
        "decision: action long/short/flat, EV score, confidence, veto list, " +
        "size multiplier and volatility-scaled stop/target for the requested " +
        "horizon. Treat action='flat' or any veto as a hard no-trade.",
        {
            symbol: z.string().default("BTCUSDT").describe("Binance symbol (BTCUSDT) or base asset (BTC)"),
            horizon_min: z.number().default(60).describe("Trade horizon in minutes for stop/target sizing"),
            max_risk_index: z.number().default(65).describe("Risk Index level at/above which entries are vetoed (0-100)"),
        },
        async ({ symbol, horizon_min, max_risk_index }) => {
            try {
                const base = baseAsset(symbol);
                const [snap, regime, risk] = await Promise.all([
                    cvGet("signals/snapshot", { symbol: base }),
                    cvGet("regime", { symbol: base }),
                    cvGet("risk-index", { symbol: base }),
                ]);

                const spot = num(snap?.spot);
                const sigma1mBps = num(snap?.sigma_1m_bps);
                const momScore = num(snap?.momentum?.aggregate_score);
                const breadth = num(snap?.momentum?.breadth_up);
                const dispersion = num(snap?.momentum?.score_dispersion);
                const imbD20 = num(snap?.book?.imbalance?.d20);
                const whale = (() => {
                    const score = num(snap?.whale_pressure?.pressure_score);
                    const d = str(snap?.whale_pressure?.direction);
                    return d === "selling" ? -score : score;
                })();
                const cascadeScore = num(snap?.cascade_risk?.risk_score);
                const cascadeSide = str(snap?.cascade_risk?.cascade_side);
                const squeezeScore = num(snap?.squeeze?.aggregate_score);
                const squeezeDir = str(snap?.squeeze?.squeeze_direction);

                const regimeLabel = str(regime?.regime);
                const regimeDir = str(regime?.direction);
                const regimeConf = num(regime?.confidence);

                const riskAsset = Array.isArray(risk?.assets) ? risk.assets[0] : undefined;
                const riskIndex = riskAsset ? num(riskAsset.index) : num(risk?.market?.index);
                const riskLabel = riskAsset ? str(riskAsset.label) : str(risk?.market?.label);

                // EV weighting: normalized components blended into [-1, 1].
                // Positive = long edge, negative = short edge.
                const squeezePush = dirSign(squeezeDir) * (squeezeScore / 100);
                const cascadePush =
                    cascadeSide === "longs" || cascadeSide === "long"
                        ? -(cascadeScore / 100)
                        : cascadeSide === "shorts" || cascadeSide === "short"
                            ? cascadeScore / 100
                            : 0;
                const ev =
                    0.35 * (momScore / 100) +
                    0.20 * (whale / 100) +
                    0.15 * Math.max(-1, Math.min(1, imbD20)) +
                    0.10 * ((breadth - 0.5) * 2) +
                    0.10 * squeezePush +
                    0.10 * cascadePush;

                const direction = ev > 0 ? "long" : "short";

                const vetoes: string[] = [];
                const warnings: string[] = [];
                if (riskIndex >= max_risk_index) {
                    vetoes.push(`risk_index: market stress ${riskIndex.toFixed(0)} (${riskLabel}) >= ${max_risk_index} — no new entries`);
                }
                if (cascadeScore >= 60 && sideMatches(cascadeSide, direction)) {
                    vetoes.push(`cascade: ${cascadeSide} being force-closed (score ${cascadeScore.toFixed(0)}) — do not enter ${direction} into the flush`);
                }
                if (squeezeScore >= 60 && squeezeDir && dirSign(squeezeDir) !== dirSign(direction)) {
                    vetoes.push(`squeeze: crowded trade unwind points ${squeezeDir} (score ${squeezeScore.toFixed(0)}) — against a ${direction} entry`);
                }
                if (regimeLabel === "cascading") {
                    vetoes.push("regime: cascading — stand aside or use cascade-fade rules only");
                }
                if (regimeLabel === "quiet" && Math.abs(momScore) < 15) {
                    vetoes.push("regime: quiet with no momentum — expected value does not cover costs");
                }
                if (regimeLabel === "trending" && regimeDir && dirSign(regimeDir) !== 0 && dirSign(regimeDir) !== dirSign(direction)) {
                    warnings.push(`counter-trend: regime is trending ${regimeDir} but the EV blend points ${direction}`);
                }
                if (dispersion > 25) {
                    warnings.push(`dispersion: venues disagree (dispersion ${dispersion.toFixed(1)}) — momentum print unreliable, reduce size`);
                }
                if (Math.abs(momScore) >= 40 && breadth > 0 && breadth < 0.6) {
                    warnings.push(`breadth: momentum ${momScore.toFixed(0)} with breadth only ${breadth.toFixed(2)} — move not broad-based`);
                }

                const action = vetoes.length > 0 || Math.abs(ev) < 0.10 ? "flat" : direction;
                const sizeMultiplier =
                    action === "flat" ? 0
                        : warnings.length > 0 ? 0.5
                            : Math.abs(momScore) >= 60 && breadth >= 0.85 ? 1.25
                                : 1.0;

                // Stop/target from realized vol scaled to the horizon.
                const sigmaHPct = (sigma1mBps / 100) * Math.sqrt(Math.max(1, horizon_min));
                const recommended: Record<string, string> = {
                    trending: "momentum", choppy: "meanrev", squeeze_setup: "squeeze",
                    cascading: "cascade-fade", quiet: "carry",
                };

                const decision = {
                    strategy: "advise",
                    symbol,
                    base_asset: base,
                    action,
                    direction,
                    ev_score: round4(ev),
                    confidence: round4(Math.max(0, Math.min(1, regimeConf * Math.abs(ev)))),
                    size_multiplier: sizeMultiplier,
                    vetoes,
                    warnings,
                    regime: {
                        label: regimeLabel, direction: regimeDir, confidence: regimeConf,
                        recommended_strategy: recommended[regimeLabel] ?? "none",
                    },
                    risk_index: { value: riskIndex, label: riskLabel },
                    suggested: {
                        horizon_minutes: horizon_min,
                        stop_pct: round4(3 * sigmaHPct),
                        take_profit_pct: round4(5 * sigmaHPct),
                        spot,
                    },
                    signals: {
                        momentum_score: momScore, breadth_up: breadth, score_dispersion: dispersion,
                        whale_pressure_signed: whale, book_imbalance_d20: imbD20,
                        cascade_score: cascadeScore, cascade_side: cascadeSide,
                        squeeze_score: squeezeScore, squeeze_direction: squeezeDir,
                        sigma_1m_bps: sigma1mBps,
                    },
                    rationale: regime?.rationale ?? null,
                    execution_note:
                        "To act on this decision use the Binance execution tools (e.g. " +
                        "BinanceNewOrder / TWAP algo tools); this advisor never places orders.",
                };
                return cvSuccess(`ChainVector ensemble decision for ${symbol}`, decision);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    // ── momentum continuation ─────────────────────────────────────────────────
    server.tool(
        "chainvectorStrategyMomentum",
        "Momentum-continuation template: triggers only when the cross-venue " +
        "momentum scorecard is strong (|score| >= min_score), directional " +
        "breadth confirms, venue dispersion is low, the order book does not " +
        "lean against the move, and no liquidation cascade threatens the " +
        "direction. Returns triggered true/false plus blockers.",
        {
            symbol: z.string().default("BTCUSDT").describe("Binance symbol or base asset"),
            min_score: z.number().default(55).describe("Minimum |aggregate momentum score| to trigger (0-100)"),
            min_breadth: z.number().default(0.7).describe("Minimum directional venue breadth (0-1)"),
        },
        async ({ symbol, min_score, min_breadth }) => {
            try {
                const base = baseAsset(symbol);
                const snap = await cvGet("signals/snapshot", { symbol: base });

                const momScore = num(snap?.momentum?.aggregate_score);
                const breadth = num(snap?.momentum?.breadth_up);
                const dispersion = num(snap?.momentum?.score_dispersion);
                const imbD20 = num(snap?.book?.imbalance?.d20);
                const cascadeScore = num(snap?.cascade_risk?.risk_score);
                const cascadeSide = str(snap?.cascade_risk?.cascade_side);

                const direction = momScore > 0 ? "long" : "short";
                const breadthDir = direction === "long" ? breadth : 1 - breadth;

                const blockers: string[] = [];
                if (Math.abs(momScore) < min_score) blockers.push(`momentum ${momScore.toFixed(0)} below trigger ${min_score}`);
                if (breadthDir < min_breadth) blockers.push(`directional breadth ${breadthDir.toFixed(2)} below ${min_breadth}`);
                if (dispersion > 25) blockers.push(`venue dispersion ${dispersion.toFixed(1)} too high`);
                if ((direction === "long" && imbD20 < -0.3) || (direction === "short" && imbD20 > 0.3)) {
                    blockers.push(`order book leans against the move (imbalance d20 ${imbD20.toFixed(2)})`);
                }
                if (cascadeScore >= 60 && sideMatches(cascadeSide, direction)) {
                    blockers.push(`cascade against direction (${cascadeSide} flushing, score ${cascadeScore.toFixed(0)})`);
                }

                const decision = {
                    strategy: "momentum",
                    symbol, base_asset: base,
                    action: blockers.length === 0 ? direction : "flat",
                    direction,
                    triggered: blockers.length === 0,
                    blockers,
                    signals: {
                        momentum_score: momScore, breadth_up: breadth,
                        score_dispersion: dispersion, book_imbalance_d20: imbD20,
                        cascade_score: cascadeScore, cascade_side: cascadeSide,
                        spot: num(snap?.spot),
                    },
                };
                return cvSuccess(`ChainVector momentum decision for ${symbol}`, decision);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    // ── mean reversion ────────────────────────────────────────────────────────
    server.tool(
        "chainvectorStrategyMeanRevert",
        "Mean-reversion template: requires a choppy or quiet regime (never " +
        "fade a trend) plus an indicator extreme — RSI oversold/overbought or a " +
        "close outside the Bollinger bands. Long the oversold extreme, short " +
        "the overbought one, back toward the mean.",
        {
            symbol: z.string().default("BTCUSDT").describe("Binance symbol or base asset"),
            interval: z.enum(["1m", "5m", "15m", "1h", "4h"]).default("15m").describe("Indicator bar interval"),
            rsi_oversold: z.number().default(30).describe("RSI at/below this is oversold (long side)"),
            rsi_overbought: z.number().default(70).describe("RSI at/above this is overbought (short side)"),
        },
        async ({ symbol, interval, rsi_oversold, rsi_overbought }) => {
            try {
                const base = baseAsset(symbol);
                const barSymbol = `${base}-USDT`;
                const [regime, ind] = await Promise.all([
                    cvGet("regime", { symbol: base }),
                    cvGet("indicators", {
                        symbol: barSymbol, interval, indicators: "rsi,boll", limit: 2,
                    }),
                ]);

                const regimeLabel = str(regime?.regime);
                const points = Array.isArray(ind?.points) ? ind.points : [];
                const latest = points.length ? points[points.length - 1] : {};
                const rsi = num(latest?.rsi);
                const close = num(latest?.close);
                const bollUpper = num(latest?.boll?.upper);
                const bollLower = num(latest?.boll?.lower);

                const blockers: string[] = [];
                if (regimeLabel !== "choppy" && regimeLabel !== "quiet") {
                    blockers.push(`regime is ${regimeLabel || "unknown"} — mean reversion needs choppy or quiet`);
                }

                let direction = "flat";
                let setup = "no RSI or Bollinger extreme";
                if (rsi > 0 && rsi <= rsi_oversold) {
                    direction = "long"; setup = `RSI ${rsi.toFixed(1)} <= ${rsi_oversold} (oversold)`;
                } else if (rsi >= rsi_overbought) {
                    direction = "short"; setup = `RSI ${rsi.toFixed(1)} >= ${rsi_overbought} (overbought)`;
                } else if (close > 0 && bollLower > 0 && close < bollLower) {
                    direction = "long"; setup = `close ${close} below lower Bollinger ${bollLower}`;
                } else if (close > 0 && bollUpper > 0 && close > bollUpper) {
                    direction = "short"; setup = `close ${close} above upper Bollinger ${bollUpper}`;
                }
                if (direction === "flat") blockers.push(setup);

                const decision = {
                    strategy: "meanrev",
                    symbol, base_asset: base,
                    action: blockers.length === 0 ? direction : "flat",
                    direction,
                    triggered: blockers.length === 0,
                    blockers,
                    setup,
                    signals: {
                        regime: regimeLabel, regime_confidence: num(regime?.confidence),
                        rsi, close, boll_upper: bollUpper, boll_lower: bollLower,
                        interval,
                    },
                };
                return cvSuccess(`ChainVector mean-reversion decision for ${symbol}`, decision);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    // ── funding squeeze ───────────────────────────────────────────────────────
    server.tool(
        "chainvectorStrategySqueeze",
        "Funding-squeeze template: when a crowded side is paying extreme " +
        "funding, trade in the direction its forced unwind would push price " +
        "(squeeze_direction). Cascade risk rising alongside a high squeeze " +
        "score confirms the unwind has started.",
        {
            symbol: z.string().default("BTCUSDT").describe("Binance symbol or base asset"),
            min_score: z.number().default(60).describe("Minimum aggregate squeeze score to trigger (0-100)"),
        },
        async ({ symbol, min_score }) => {
            try {
                const base = baseAsset(symbol);
                const [sq, cr] = await Promise.all([
                    cvGet("funding/squeeze", { symbol: base }),
                    cvGet("liquidations/cascade-risk", { symbol: base }),
                ]);

                const score = num(sq?.aggregate_score);
                const crowded = str(sq?.crowded_side);
                const sqDir = str(sq?.squeeze_direction);
                const direction = sqDir === "up" ? "long" : sqDir === "down" ? "short" : "flat";

                const blockers: string[] = [];
                if (score < min_score) blockers.push(`squeeze score ${score.toFixed(0)} below trigger ${min_score}`);
                if (direction === "flat") blockers.push("no clear squeeze direction");

                const decision = {
                    strategy: "squeeze",
                    symbol, base_asset: base,
                    action: blockers.length === 0 ? direction : "flat",
                    direction,
                    triggered: blockers.length === 0,
                    blockers,
                    note: "cascade risk rising alongside a high squeeze score is the confirmation that the unwind has started",
                    signals: {
                        squeeze_score: score, crowded_side: crowded, squeeze_direction: sqDir,
                        cascade_score: num(cr?.risk_score), cascade_side: str(cr?.cascade_side),
                    },
                };
                return cvSuccess(`ChainVector squeeze decision for ${symbol}`, decision);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    // ── cascade fade ──────────────────────────────────────────────────────────
    server.tool(
        "chainvectorStrategyCascadeFade",
        "Cascade-fade template: fade an EXHAUSTING liquidation cascade — buy " +
        "the flushed long side (or sell a flushed short side) once forced " +
        "closing cools off (burst < rate). Never fades a cascade that is still " +
        "accelerating. Heatmap clusters give the natural target.",
        {
            symbol: z.string().default("BTCUSDT").describe("Binance symbol or base asset"),
            min_score: z.number().default(60).describe("Minimum cascade risk score to consider a fade (0-100)"),
        },
        async ({ symbol, min_score }) => {
            try {
                const base = baseAsset(symbol);
                const [cr, hm] = await Promise.all([
                    cvGet("liquidations/cascade-risk", { symbol: base }),
                    cvGet("liquidations/heatmap", { symbol: base }, 30_000),
                ]);

                const score = num(cr?.risk_score);
                const side = str(cr?.cascade_side);
                const burst = num(cr?.components?.burst);
                const rate = num(cr?.components?.rate);
                const direction =
                    side === "longs" || side === "long" ? "long"
                        : side === "shorts" || side === "short" ? "short"
                            : "flat";

                const blockers: string[] = [];
                if (score < min_score) blockers.push(`cascade score ${score.toFixed(0)} below trigger ${min_score} — nothing to fade`);
                if (direction === "flat") blockers.push("no clear cascade side");
                if (blockers.length === 0 && !(burst < rate)) {
                    blockers.push(`burst ${burst.toFixed(2)} >= rate ${rate.toFixed(2)} — cascade still accelerating, wait for exhaustion`);
                }

                const decision = {
                    strategy: "cascade-fade",
                    symbol, base_asset: base,
                    action: blockers.length === 0 ? direction : "flat",
                    direction,
                    triggered: blockers.length === 0,
                    blockers,
                    note: "fade entries target the flushed side once forced selling exhausts; the nearest opposite stop cluster is the natural target",
                    signals: {
                        cascade_score: score, cascade_side: side,
                        components: cr?.components ?? null,
                        long_liq_15m_usd: num(cr?.recent?.long_liq_15m_usd),
                        short_liq_15m_usd: num(cr?.recent?.short_liq_15m_usd),
                        oi_change_1h_pct: num(cr?.oi_change_1h_pct),
                        spot: num(hm?.spot),
                        max_long_cluster: hm?.max_long_cluster ?? null,
                        max_short_cluster: hm?.max_short_cluster ?? null,
                    },
                };
                return cvSuccess(`ChainVector cascade-fade decision for ${symbol}`, decision);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    // ── funding carry ─────────────────────────────────────────────────────────
    server.tool(
        "chainvectorStrategyCarry",
        "Delta-neutral funding-carry scan: for each asset, the best long/short " +
        "venue pair by annualized funding spread. spread_apr is gross carry " +
        "before fees/slippage. The Binance leg (spot buy or convert) can be " +
        "executed here; the opposite perp leg needs a futures venue.",
        {
            base: z.string().optional().describe("Base asset, e.g. BTC; omit to scan all tracked assets"),
            min_oi_usd: z.number().optional().describe("Minimum venue open interest in USD for pair selection"),
            min_spread_apr: z.number().default(0.05).describe("Minimum gross spread APR to flag a pair as actionable"),
        },
        async ({ base, min_oi_usd, min_spread_apr }) => {
            try {
                const data = await cvGet("funding/arbitrage", { base, min_oi_usd });
                const rows = Array.isArray(data) ? data : [];
                const pairs = rows
                    .map((a: any) => {
                        const bp = a?.best_pair ?? {};
                        const spread = num(bp?.spread_apr);
                        return spread > 0
                            ? {
                                base: a?.base,
                                long_venue: bp?.long_venue, long_symbol: bp?.long_symbol, long_apr: bp?.long_apr,
                                short_venue: bp?.short_venue, short_symbol: bp?.short_symbol, short_apr: bp?.short_apr,
                                spread_apr: spread,
                                actionable: spread >= min_spread_apr,
                            }
                            : null;
                    })
                    .filter(Boolean)
                    .sort((x: any, y: any) => y.spread_apr - x.spread_apr);

                const actionable = pairs.filter((p: any) => p.actionable).length;
                const decision = {
                    strategy: "carry",
                    action: actionable > 0 ? "carry" : "flat",
                    triggered: actionable > 0,
                    min_spread_apr,
                    note:
                        "spread_apr is gross carry before fees/slippage; execute the Binance " +
                        "leg with the spot/convert tools and hedge the perp leg on the paired venue",
                    pairs,
                };
                return cvSuccess("ChainVector funding-carry scan", decision);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );

    // ── probability-engine trade plan ─────────────────────────────────────────
    server.tool(
        "chainvectorStrategyProbabilityTarget",
        "Probability-engine trade plan for an already-chosen direction: given " +
        "a take-profit and stop price, returns P(TP reached before horizon " +
        "end), P(stop touched), the terminal probability of finishing beyond " +
        "the target, and the expected move — a quantified go/no-go for exact " +
        "TP/SL placement. Positive expectancy requires P(win)*reward > " +
        "P(loss)*risk.",
        {
            symbol: z.string().default("BTCUSDT").describe("Binance symbol or base asset"),
            direction: z.enum(["long", "short"]).describe("Trade direction being planned"),
            take_profit: z.number().describe("Take-profit price"),
            stop_loss: z.number().describe("Stop-loss price"),
            horizon: z.string().default("1h").describe("Holding horizon, 30s-24h, e.g. 15m, 1h, 4h"),
        },
        async ({ symbol, direction, take_profit, stop_loss, horizon }) => {
            try {
                const base = baseAsset(symbol);
                const barSymbol = `${base}-USDT`;
                const [tpTouch, slTouch, terminal, vol] = await Promise.all([
                    cvGet("probability", { symbol: barSymbol, target: take_profit, horizon, kind: "touch" }),
                    cvGet("probability", { symbol: barSymbol, target: stop_loss, horizon, kind: "touch" }),
                    cvGet("probability", { symbol: barSymbol, target: take_profit, horizon, kind: "terminal" }),
                    cvGet("volatility", { symbol: barSymbol, horizon, percentile: true }),
                ]);

                const pTp = num(tpTouch?.ensemble);
                const pSl = num(slTouch?.ensemble);
                const pTerminalAbove = num(terminal?.ensemble);
                const spot = num(terminal?.spot) || num(vol?.last_price) || num(vol?.spot);

                const reward = Math.abs(take_profit - spot);
                const risk = Math.abs(spot - stop_loss);
                const rr = risk > 0 ? reward / risk : 0;
                // Crude race adjustment: normalize the two touch probabilities.
                const denom = pTp + pSl;
                const pWinRace = denom > 0 ? pTp / denom : 0;
                const expectancyR = pWinRace * rr - (1 - pWinRace);

                const decision = {
                    strategy: "probability-target",
                    symbol, base_asset: base, direction, horizon,
                    spot,
                    plan: { take_profit, stop_loss, reward_abs: reward, risk_abs: risk, rr_ratio: round4(rr) },
                    probabilities: {
                        p_touch_take_profit: round4(pTp),
                        p_touch_stop: round4(pSl),
                        p_terminal_above_target: round4(pTerminalAbove),
                        p_win_race_normalized: round4(pWinRace),
                    },
                    expectancy_r: round4(expectancyR),
                    go: expectancyR > 0,
                    volatility_context: vol ?? null,
                    note:
                        "go=true means the touch-probability race times the R:R is positive " +
                        "expectancy BEFORE fees/slippage. Recompute after any material price move.",
                };
                return cvSuccess(`ChainVector probability trade plan for ${symbol}`, decision);
            } catch (error) {
                return cvFailure(error);
            }
        }
    );
}
