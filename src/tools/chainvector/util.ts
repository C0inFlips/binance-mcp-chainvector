// src/tools/chainvector/util.ts
// Shared response formatting for the ChainVector tool groups, matching the
// convention used by the Binance tools in this server.

export function cvSuccess(label: string, data: unknown) {
    return {
        content: [
            {
                type: "text" as const,
                text: `${label}. data: ${JSON.stringify(data)}`,
            },
        ],
    };
}

export function cvFailure(error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
        content: [{ type: "text" as const, text: `ChainVector call failed: ${errorMessage}` }],
        isError: true as const,
    };
}
