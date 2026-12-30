// previewSteps: a plain-text summary of the transactions a Timotheia tool planned, to show a person (or a policy) BEFORE a wallet signs. Pure function, no network.
// The planned approval is for the exact amount of the deal (never unlimited); this summary lists what the wallet is asked to send so a limit check can run first.
export function previewSteps(body) {
  const steps = Array.isArray(body?.steps) ? body.steps : [];
  return steps.map((s, i) => {
    const t = s.transaction ?? s, to = t.to ?? t.programId ?? "(unknown)", chain = t.chainId ?? body.chain ?? "(unknown)";
    return `${i + 1}. ${s.name ?? t.fn ?? "step"}: ${t.fn ?? "call"} on chain ${chain}, to ${to}, native value ${t.value ?? "0"}, from ${t.from ?? "(payer wallet)"}`;
  });
}
