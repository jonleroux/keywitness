// Minimal PDF writer: text, rules, rectangles and JPEG photographs, and nothing more.
//
// Why not a library: this project has no build step, so a dependency would mean vendoring
// a large minified file nobody can review, on a page that handles people's photographs. A
// PDF with base-14 fonts and JPEGs embedded as they are is a small, stable format.
//
// Coordinates are given TOP-LEFT in points (72 = 1 inch). A4 = 595.28 x 841.89.

const HELV = { 32:278,33:278,34:355,35:556,36:556,37:889,38:667,39:191,40:333,41:333,42:389,43:584,44:278,45:333,46:278,47:278,48:556,49:556,50:556,51:556,52:556,53:556,54:556,55:556,56:556,57:556,58:278,59:278,60:584,61:584,62:584,63:556,64:1015,65:667,66:667,67:722,68:722,69:667,70:611,71:778,72:722,73:278,74:500,75:667,76:556,77:833,78:722,79:778,80:667,81:778,82:722,83:667,84:611,85:722,86:667,87:944,88:667,89:667,90:611,91:278,92:278,93:278,94:469,95:556,96:333,97:556,98:556,99:500,100:556,101:556,102:278,103:556,104:556,105:222,106:222,107:500,108:222,109:833,110:556,111:556,112:556,113:556,114:333,115:500,116:278,117:556,118:500,119:722,120:500,121:500,122:500,123:334,124:260,125:334,126:584,163:556 };
const HELVB = { 32:278,33:333,34:474,35:556,36:556,37:889,38:722,39:238,40:333,41:333,42:389,43:584,44:278,45:333,46:278,47:278,48:556,49:556,50:556,51:556,52:556,53:556,54:556,55:556,56:556,57:556,58:333,59:333,60:584,61:584,62:584,63:611,64:975,65:722,66:722,67:722,68:722,69:667,70:611,71:778,72:722,73:278,74:556,75:722,76:611,77:833,78:722,79:778,80:667,81:778,82:722,83:667,84:611,85:722,86:667,87:944,88:667,89:667,90:611,91:333,92:278,93:333,94:584,95:556,96:333,97:556,98:611,99:556,100:611,101:556,102:333,103:611,104:611,105:278,106:278,107:556,108:278,109:889,110:611,111:611,112:611,113:611,114:389,115:556,116:333,117:611,118:556,119:778,120:556,121:556,122:500,123:389,124:280,125:389,126:584,163:556 };

const PAGE_W = 595.28;
const PAGE_H = 841.89;

// PDF strings are Latin-1 here (WinAnsi). Curly quotes, dashes and the pound sign all have
// WinAnsi codes, so they are mapped rather than flattened — this form must read exactly as
// it was written.
const WINANSI = {
  0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94,
  0x2013: 0x96, 0x2014: 0x97, 0x2026: 0x85, 0x2022: 0x95,
};

function pdfEscape(s) {
  let out = "";
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    if (ch === "(" || ch === ")" || ch === "\\") out += "\\" + ch;
    else if (WINANSI[c] != null) out += String.fromCharCode(WINANSI[c]);
    else if (c < 256) out += ch;
    else out += "?";
  }
  return out;
}

function textWidth(str, size, bold) {
  const table = bold ? HELVB : HELV;
  let w = 0;
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    w += table[c] != null ? table[c] : 556;
  }
  return (w / 1000) * size;
}

// Width, height and colour space straight from the JPEG's own frame header.
function jpegInfo(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i < bytes.length - 9) {
    if (bytes[i] !== 0xff) { i++; continue; }
    const marker = bytes[i + 1];
    // SOF0..SOF15, excluding DHT (c4), JPGA (c8) and DAC (cc)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return {
        height: (bytes[i + 5] << 8) | bytes[i + 6],
        width: (bytes[i + 7] << 8) | bytes[i + 8],
        components: bytes[i + 9],
      };
    }
    i += 2 + ((bytes[i + 2] << 8) | bytes[i + 3]);
  }
  return null;
}

class PDF {
  constructor() {
    this.pages = [[]];
    this.ops = this.pages[0];   // always points at the page being drawn
    this.images = [];
  }

  newPage() {
    this.ops = [];
    this.pages.push(this.ops);
    return this;
  }

  // Embeds a JPEG as-is (DCTDecode) — no decoding needed, which is why the logo is a JPEG.
  addJpeg(bytes) {
    const info = jpegInfo(bytes);
    if (!info) return null;
    const name = "Im" + this.images.length;
    this.images.push({ name, bytes, info });
    return { name, width: info.width, height: info.height };
  }

  drawImage(name, x, top, w, h) {
    this.ops.push(
      "q " + w.toFixed(2) + " 0 0 " + h.toFixed(2) + " " +
      x.toFixed(2) + " " + this._y(top + h).toFixed(2) + " cm /" + name + " Do Q"
    );
    return this;
  }

  _y(top) { return PAGE_H - top; }

  text(x, top, str, opts) {
    const o = opts || {};
    const size = o.size || 10;
    const bold = !!o.bold;
    let tx = x;
    if (o.align === "right") tx = x - textWidth(str, size, bold);
    else if (o.align === "center") tx = x - textWidth(str, size, bold) / 2;
    const font = bold ? "/F2" : "/F1";
    const grey = o.grey;
    // `color` takes [r, g, b] in 0-1; `grey` is the shorthand for a neutral tone.
    if (o.color) this.ops.push(o.color.map((c) => c.toFixed(3)).join(" ") + " rg");
    else if (grey != null) this.ops.push(grey + " " + grey + " " + grey + " rg");
    this.ops.push(
      "BT " + font + " " + size + " Tf " +
      tx.toFixed(2) + " " + this._y(top).toFixed(2) + " Td (" + pdfEscape(str) + ") Tj ET"
    );
    if (o.color || grey != null) this.ops.push("0 0 0 rg");
    return this;
  }

  // Wraps to `width`, returns the vertical space used.
  paragraph(x, top, str, width, opts) {
    const o = opts || {};
    const size = o.size || 10;
    const lead = o.leading || size * 1.35;
    const words = String(str).split(/\s+/).filter(Boolean);
    let line = "";
    let y = top;
    for (const w of words) {
      const trial = line ? line + " " + w : w;
      if (textWidth(trial, size, !!o.bold) > width && line) {
        this.text(x, y, line, o);
        y += lead;
        line = w;
      } else {
        line = trial;
      }
    }
    if (line) { this.text(x, y, line, o); y += lead; }
    return y - top;
  }

  line(x1, top1, x2, top2, opts) {
    const o = opts || {};
    const w = o.width || 0.6;
    const g = o.grey != null ? o.grey : 0;
    const stroke = o.color ? o.color.map((c) => c.toFixed(3)).join(" ") + " RG " : g + " G ";
    this.ops.push(
      stroke + w + " w " +
      x1.toFixed(2) + " " + this._y(top1).toFixed(2) + " m " +
      x2.toFixed(2) + " " + this._y(top2).toFixed(2) + " l S 0 G"
    );
    return this;
  }

  rect(x, top, w, h, opts) {
    const o = opts || {};
    const parts = [];
    if (o.fill != null) parts.push(o.fill + " " + o.fill + " " + o.fill + " rg");
    if (o.stroke != null) parts.push(o.stroke + " G");
    parts.push((o.lineWidth || 0.6) + " w");
    parts.push(x.toFixed(2) + " " + this._y(top + h).toFixed(2) + " " + w.toFixed(2) + " " + h.toFixed(2) + " re");
    parts.push(o.fill != null && o.stroke != null ? "B" : o.fill != null ? "f" : "S");
    parts.push("0 0 0 rg 0 G");
    this.ops.push(parts.join(" "));
    return this;
  }

  build() {
    const N = this.pages.length;
    const FIRST_PAGE = 3;
    const FIRST_CONTENT = FIRST_PAGE + N;
    const FONT1 = FIRST_CONTENT + N;
    const FONT2 = FONT1 + 1;
    const FIRST_IMAGE = FONT2 + 1;

    const imageObjs = this.images.map((img) => {
      const space = img.info.components === 1 ? "/DeviceGray" : "/DeviceRGB";
      let data = "";
      const CH = 0x8000;
      for (let i = 0; i < img.bytes.length; i += CH) {
        data += String.fromCharCode.apply(null, img.bytes.subarray(i, i + CH));
      }
      return "<< /Type /XObject /Subtype /Image /Width " + img.info.width +
             " /Height " + img.info.height + " /ColorSpace " + space +
             " /BitsPerComponent 8 /Filter /DCTDecode /Length " + data.length +
             " >>\nstream\n" + data + "\nendstream";
    });

    const xobjects = this.images.length
      ? " /XObject << " + this.images.map((img, i) => "/" + img.name + " " + (FIRST_IMAGE + i) + " 0 R").join(" ") + " >>"
      : "";
    const resources = "<< /Font << /F1 " + FONT1 + " 0 R /F2 " + FONT2 + " 0 R >>" + xobjects + " >>";

    const kids = this.pages.map((_, i) => (FIRST_PAGE + i) + " 0 R").join(" ");
    const objs = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [" + kids + "] /Count " + N + " >>",
    ];
    this.pages.forEach((_, i) => {
      objs.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + PAGE_W + " " + PAGE_H + "] " +
                "/Resources " + resources + " /Contents " + (FIRST_CONTENT + i) + " 0 R >>");
    });
    this.pages.forEach((ops) => {
      const content = ops.join("\n");
      objs.push("<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream");
    });
    objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    imageObjs.forEach((o) => objs.push(o));

    let out = "%PDF-1.4\n";
    const offsets = [];
    objs.forEach((body, i) => {
      offsets.push(out.length);
      out += (i + 1) + " 0 obj\n" + body + "\nendobj\n";
    });
    const xref = out.length;
    out += "xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n";
    for (const off of offsets) {
      out += String(off).padStart(10, "0") + " 00000 n \n";
    }
    out += "trailer\n<< /Size " + (objs.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF";

    const bytes = new Uint8Array(out.length);
    for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
    return bytes;
  }
}
