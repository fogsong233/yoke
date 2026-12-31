// Panzoom's package main resolves to its UMD build under Node. Use ESM for both Vitest and Studio.
declare module "@panzoom/panzoom/dist/panzoom.es.js" {
  export { default } from "@panzoom/panzoom";
}
