// src/tools/chainvector/index.ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerChainVectorSignalTools } from "./signals.js";
import { registerChainVectorFlowTools } from "./flow.js";
import { registerChainVectorDerivativesTools } from "./derivatives.js";
import { registerChainVectorPredictionTools } from "./predictions.js";

export function registerChainVectorTools(server: McpServer) {
    // Core signals: snapshot, momentum, lead-lag, regime, risk index,
    // signal history, volatility, indicators, probability engine
    registerChainVectorSignalTools(server);

    // Order flow & microstructure: CVD, long/short, whale pressure,
    // book imbalance, walls, positioning
    registerChainVectorFlowTools(server);

    // Derivatives context: funding, basis, open interest, liquidations,
    // cascade risk, heatmap
    registerChainVectorDerivativesTools(server);

    // Prediction markets & options context
    registerChainVectorPredictionTools(server);
}
