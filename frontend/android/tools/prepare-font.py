"""Refresh Android’s offline font resource with fontTools and brotli."""
from base64 import b64encode
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

root = Path(__file__).resolve().parent
source = root.parent.parent / "webview/src/fonts/google-sans-flex/latin.woff2"
font = TTFont(source, recalcTimestamp=False)
font.flavor = None
instantiateVariableFont(font, {"ROND": 90, "opsz": 18}, inplace=True)
stream = BytesIO()
font.save(stream)
payload = b64encode(stream.getvalue()).decode()
(root / "google-sans-flex.txt").write_text(
    sha256(source.read_bytes()).hexdigest() + "\n" + payload + "\n", encoding="ascii", newline="\n"
)
