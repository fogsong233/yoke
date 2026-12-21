import { parentPort, workerData } from "node:worker_threads";
import variant from "@jitl/quickjs-singlefile-cjs-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";

const { source, input, timeout } = workerData as {
  source: string;
  input: string;
  timeout: number;
};

async function analyze() {
  const wasm = await newQuickJSWASMModuleFromVariant(variant);
  const deadline = performance.now() + timeout;
  const runtime = wasm.newRuntime();
  runtime.setMemoryLimit(16 * 1024 * 1024);
  runtime.setMaxStackSize(256 * 1024);
  runtime.setInterruptHandler(() => performance.now() >= deadline);
  try {
    const context = runtime.newContext();
    try {
      // Guest code receives only JSON. No callbacks, environment or module loader are installed.
      const handle = context.unwrapResult(
        context.evalCode(
          "(function (input) { 'use strict';\n" +
            source +
            "\n;return JSON.stringify(analyze(input));\n})(" +
            input +
            ")",
          "plugin-worker.js",
          { type: "global" },
        ),
      );
      try {
        if (context.typeof(handle) !== "string") throw Error("Expected a JSON result");
        const output = context.getString(handle);
        if (Buffer.byteLength(output) > 140_000) throw Error("Worker output too large");
        return output;
      } finally {
        handle.dispose();
      }
    } finally {
      context.dispose();
    }
  } finally {
    runtime.dispose();
  }
}

void analyze().then(
  (output) => parentPort?.postMessage(output),
  () => parentPort?.postMessage(null),
);
