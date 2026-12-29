import compiled from "#device-kernel";
import type { DeviceKernel } from "./bindings";

// Worker type checks run without lib.dom.
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (module: object) => { readonly exports: DeviceKernel };
};

// Workers supply a precompiled module. Browser and Node bundles embed the same bytes.
let instance: DeviceKernel | undefined;
export function kernel() {
  if (!instance) {
    const module =
      typeof compiled === "string"
        ? new WebAssembly.Module(Uint8Array.from(atob(compiled), (c) => c.charCodeAt(0)))
        : compiled;
    instance = new WebAssembly.Instance(module).exports;
  }
  return instance;
}
