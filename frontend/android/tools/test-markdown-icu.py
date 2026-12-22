"""Check literal Markdown regexes with ICU, since the JVM test runner uses java.util.regex."""
import ctypes as c
from ctypes.util import find_library
from pathlib import Path
import re
import sys

source = Path(__file__).resolve().parents[1] / "app/src/main/java/fogsong/yoke/logic/markdown"
library = "icu.dll" if sys.platform == "win32" else find_library("icui18n") or find_library("icucore")
if not library:
    sys.exit("ICU library not found")
icu = c.CDLL(library)
# Linux distributions typically export versioned ICU symbols.
version = re.search(r"\.so\.(\d+)", library)
suffix = "_" + version[1] if version and not hasattr(icu, "uregex_open") else ""
compile_pattern = getattr(icu, "uregex_open" + suffix)
compile_pattern.restype = c.c_void_p
close_pattern = getattr(icu, "uregex_close" + suffix)
close_pattern.argtypes = [c.c_void_p]
close_pattern.restype = None

patterns = re.findall(r'Regex\("""(.*?)"""', "\n".join(p.read_text(encoding="utf-8") for p in source.glob("*.kt")))
if not any("operatorname" in pattern for pattern in patterns):
    sys.exit("Math text pattern not covered")
for pattern in patterns:
    error = c.c_int32()
    raw = c.create_string_buffer(pattern.encode("utf-16-le" if sys.byteorder == "little" else "utf-16-be"))
    compiled = compile_pattern(raw, -1, 0, None, c.byref(error))
    if not compiled or error.value > 0:
        sys.exit(f"ICU error {error.value} compiling {pattern!r}")
    close_pattern(compiled)
print(f"ICU compiled {len(patterns)} Markdown patterns")
