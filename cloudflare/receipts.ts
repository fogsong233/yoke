import type { DurableObjectState } from "@cloudflare/workers-types";
import { SendReceipts } from "../service/src/workspace/receipts";

export class Receipts extends SendReceipts {
  constructor(state: DurableObjectState) {
    super(state.storage.sql);
  }
}
