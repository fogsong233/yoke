import type { DurableObjectState } from "@cloudflare/workers-types";
import { SendReceipts } from "../core/workspace/receipts";

export class Receipts extends SendReceipts {
  constructor(state: DurableObjectState) {
    super(state.storage.sql);
  }
}
