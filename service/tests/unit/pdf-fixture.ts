export function tinyPdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /MediaBox [0 0 100 100] /Parent 2 0 R /Resources << /XObject << /Stamp 5 0 R >> >> /Contents 4 0 R >>",
    stream("", "q 50 0 0 50 0 0 cm /Stamp Do Q"),
    stream(
      "/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8",
      "abcdefghijkl",
    ),
  ];
  function stream(args: string, data: string) {
    return "<< " + args + " /Length " + data.length + " >>\nstream\n" + data + "\nendstream";
  }
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const entry = String(pdf.length).padStart(10, "0") + " 00000 n \n";
    pdf += i + 1 + " 0 obj\n" + object + "\nendobj\n";
    return entry;
  });
  return (
    pdf +
    "xref\n0 6\n0000000000 65535 f \n" +
    offsets.join("") +
    "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" +
    pdf.length +
    "\n%%EOF\n"
  );
}
