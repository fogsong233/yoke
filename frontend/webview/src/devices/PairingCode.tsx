import { t as uiText, useLocale } from "../i18n";
import { useMemo, useState } from "react";
import qrcode from "qrcode-generator";

export function PairingCode({ url, id, token }: { url: string; id: string; token: string }) {
  useLocale();
  const [visible, setVisible] = useState(false);
  const code = useMemo(() => {
    if (!visible) return;
    const qr = qrcode(0, "M");
    // The URL origin and issued credentials use the ASCII subset.
    qr.addData(JSON.stringify({ url, id, token }), "Byte");
    qr.make();
    const size = qr.getModuleCount();
    const cells: string[] = [];
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) if (qr.isDark(y, x)) cells.push(`M${x} ${y}h1v1h-1z`);
    return { size: size + 8, path: cells.join("") };
  }, [visible, url, id, token]);
  return (
    <div className="pairing">
      <button
        className="btn-secondary"
        type="button"
        aria-expanded={visible}
        onClick={() => setVisible(!visible)}
      >
        {visible ? uiText("hidePairingCode") : uiText("showPairingCode")}
      </button>
      {code && (
        <>
          <p className="device-registry-warning">{uiText("scanOnlyWithYourOwnYokeDesktop")}</p>
          <svg
            role="img"
            aria-label={uiText("yokeDesktopPairingCode")}
            width={228}
            height={228}
            shapeRendering="crispEdges"
            viewBox={`-4 -4 ${code.size} ${code.size}`}
          >
            <rect x={-4} y={-4} width={code.size} height={code.size} fill="white" />
            <path fill="black" d={code.path} />
          </svg>
        </>
      )}
    </div>
  );
}
