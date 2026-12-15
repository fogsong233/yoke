import type { IceOptions } from "../../transport/ice";
import { localEndpoint } from "../../node/transfer";
import { LocalHost } from "../../node/session/host";
import { BrowserController } from "../../node/browser/setup";
import { QuotaMonitor } from "../../node/quota";
import { LocalCenter } from "./center";

export class Server extends LocalCenter {
  constructor(port: number, baseDir: string, webDir: string, ice?: IceOptions) {
    super(
      port,
      baseDir,
      webDir,
      { LocalHost, BrowserController, QuotaMonitor, localEndpoint },
      ice,
    );
  }
}
