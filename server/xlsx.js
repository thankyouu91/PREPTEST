/**
 * Just enough .xlsx to read a candidate list and write a two-column template.
 *
 * No dependency: an .xlsx is a zip of XML files, node:zlib inflates them, and
 * the cells we need are plain <c><v>…</v></c>. Anything fancier (formulas,
 * several sheets, styles) is ignored — this reads names and dates of birth.
 */
'use strict';
const zlib = require('zlib');

const MAX_ENTRY = 20 * 1024 * 1024;   // per inflated file: a zip bomb stops here

/** The files of a zip, by name → Buffer. Reads the central directory, not the local headers. */
function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('bad local header');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    if (method === 0) out.set(name, data);
    else if (method === 8) out.set(name, zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY }));
    // any other method: skipped; the parse below says what is missing
  }
  return out;
}

/** A zip (deflated) from [{ name, data }]. */
function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const f of files) {
    const raw = Buffer.from(f.data);
    const comp = zlib.deflateRawSync(raw);
    const name = Buffer.from(f.name, 'utf8');
    const crc = zlib.crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, name, comp);
    centrals.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const unxml = s => s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1));
  return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()];
});
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** All the <t> runs inside one fragment, joined: a rich-text string is several. */
const textOf = frag => [...frag.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => unxml(m[1])).join('');
const colIndex = ref => [...ref.replace(/\d+/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

/** The first sheet as rows of cells: [[{ v, num }]]. */
function sheetRows(files) {
  const str = name => (files.get(name) ? files.get(name).toString('utf8') : '');
  const shared = [...str('xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(m => textOf(m[1]));

  /* The first sheet is the first <sheet> in workbook.xml, not necessarily sheet1.xml. */
  let path = 'xl/worksheets/sheet1.xml';
  const first = str('xl/workbook.xml').match(/<sheet\b[^>]*\br:id="([^"]+)"/);
  if (first) {
    const rel = [...str('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)]
      .map(m => m[0]).find(r => r.includes('Id="' + first[1] + '"'));
    const target = rel && rel.match(/Target="([^"]+)"/);
    if (target) path = target[1].startsWith('/') ? target[1].slice(1) : 'xl/' + target[1];
  }
  const sheet = str(path);
  if (!sheet) throw new Error('no worksheet');

  return [...sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map(rm => {
    const row = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], body = cm[2] || '';
      const ref = (attrs.match(/\br="([A-Z]+\d+)"/) || [])[1];
      const t = (attrs.match(/\bt="(\w+)"/) || [])[1] || 'n';
      const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let cell;
      if (t === 's') cell = { v: shared[+v] || '' };
      else if (t === 'inlineStr') cell = { v: textOf(body) };
      else if (t === 'n' && v != null && v !== '') cell = { v: v, num: +v };
      else cell = { v: v == null ? '' : unxml(v) };
      row[ref ? colIndex(ref) : row.length] = cell;
    }
    return row;
  });
}

const fold = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const NAME_HEADS = ['ho ten', 'ho va ten', 'name', 'full name', 'ten'];
const DOB_HEADS = ['ngay sinh', 'dob', 'date of birth', 'birthday'];

/** An Excel date serial (1900 system) → dd/mm/yyyy. */
function serialToDate(n) {
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000);
  const pad = x => String(x).padStart(2, '0');
  return pad(d.getUTCDate()) + '/' + pad(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear();
}

/**
 * Candidates from an .xlsx: [{ name, dob }].
 * Header row optional (Họ tên / Họ và tên / Name, Ngày sinh / DOB); without one,
 * column A is the name and B the date of birth. Empty rows are skipped.
 */
function parseCandidates(buf) {
  const rows = sheetRows(unzip(buf)).filter(r => r.some(c => c && String(c.v).trim()));
  let nameCol = 0, dobCol = 1, start = 0;
  if (rows.length) {
    const heads = rows[0].map(c => fold(c && c.v));
    const n = heads.findIndex(h => NAME_HEADS.includes(h));
    const d = heads.findIndex(h => DOB_HEADS.includes(h));
    if (n >= 0 || d >= 0) { start = 1; nameCol = n; dobCol = d; }
  }
  const out = [];
  for (const r of rows.slice(start)) {
    const nc = nameCol >= 0 ? r[nameCol] : null, dc = dobCol >= 0 ? r[dobCol] : null;
    const name = nc ? String(nc.v).trim().slice(0, 120) : '';
    let dob = '';
    if (dc) dob = dc.num != null && dc.num > 0 && dc.num < 100000 ? serialToDate(dc.num) : String(dc.v).trim().slice(0, 40);
    if (name || dob) out.push({ name, dob });
  }
  return out;
}

/** A one-sheet .xlsx of string cells (inline strings), the first row being the header. */
function writeXlsx(rows) {
  const letter = i => String.fromCharCode(65 + i);
  const sheetData = rows.map((r, ri) => '<row r="' + (ri + 1) + '">' + r.map((v, ci) =>
    '<c r="' + letter(ci) + (ri + 1) + '" t="inlineStr"><is><t xml:space="preserve">' + esc(v) + '</t></is></c>').join('') + '</row>').join('');
  const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  return zip([
    { name: '[Content_Types].xml', data: X + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
    { name: '_rels/.rels', data: X + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: X + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Danh sach" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: X + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>' },
    { name: 'xl/worksheets/sheet1.xml', data: X + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' + sheetData + '</sheetData></worksheet>' }
  ]);
}

module.exports = { parseCandidates, writeXlsx, zip, unzip, serialToDate };
