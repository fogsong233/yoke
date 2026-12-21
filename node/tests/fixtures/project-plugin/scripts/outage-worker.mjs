globalThis.analyze = function (input) {
  const probe = input.gate?.payload?.probe ?? input.input?.probe ?? "service";
  return {
    summary: "Health review for " + probe,
    payload: { probe, decision: input.gate ? "investigate" : "report" },
  };
};
