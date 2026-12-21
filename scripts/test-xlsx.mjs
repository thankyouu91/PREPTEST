#!/usr/bin/env node
/**
 * server/xlsx.js — reading a candidate list without a dependency.
 * Builds tiny .xlsx files in memory (deflateRaw + the minimal zip writer) and
 * checks what comes back: shared strings (incl. rich text), inline strings,
 * a date serial in the DOB column, header detection, and empty rows.
 */
import { createRequire } from 'node:module';
const require_ = createRequire(import.meta.url);
const X = require_('../server/xlsx.js');

let pass = 0, fail = 0;
const ok = (c, name, detail) => {
  if (c) { pass++; console.log('✓ ' + name); return; }
  fail++; console.log('✗ ' + name + (detail === undefined ? '' : '  → ' + JSON.stringify(detail)));
};

const H = '<?xml version="1.0" encoding="UTF-8"?>';
const book = (sheet, shared) => X.zip([
  { name: 'xl/workbook.xml', data: H + '<workbook xmlns:r="r"><sheets><sheet name="A" sheetId="1" r:id="rId7"/></sheets></workbook>' },
  { name: 'xl/_rels/workbook.xml.rels', data: H + '<Relationships><Relationship Id="rId7" Type="ws" Target="worksheets/data.xml"/></Relationships>' },
  { name: 'xl/worksheets/data.xml', data: H + '<worksheet><sheetData>' + sheet + '</sheetData></worksheet>' },
  ...(shared ? [{ name: 'xl/sharedStrings.xml', data: H + '<sst>' + shared + '</sst>' }] : [])
]);

/* 1. A header row (Vietnamese, in a different column order), shared strings with a
      rich-text run, a date serial, an inline string, and an empty row. */
{
  const shared = '<si><t>STT</t></si><si><t>Ngày sinh</t></si><si><t>Họ và tên</t></si>' +
                 '<si><r><t>Nguyễn </t></r><r><t>Văn A</t></r></si><si><t>Trần &amp; B</t></si>';
  const sheet =
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>' +
    '<row r="2"><c r="A2"><v>1</v></c><c r="B2" s="3"><v>34669</v></c><c r="C2" t="s"><v>3</v></c></row>' +
    '<row r="3"/>' +
    '<row r="4"><c r="A4"><v>2</v></c><c r="B4" t="inlineStr"><is><t>05/06/2001</t></is></c><c r="C4" t="s"><v>4</v></c></row>' +
    '<row r="5"><c r="C5" t="inlineStr"><is><t>Lê C</t></is></c></row>';
  const rows = X.parseCandidates(book(sheet, shared));
  ok(rows.length === 3, 'three candidates, empty row skipped', rows);
  ok(rows[0] && rows[0].name === 'Nguyễn Văn A', 'rich-text shared string joined', rows[0]);
  ok(rows[0] && rows[0].dob === '01/12/1994', 'date serial 34669 → 01/12/1994', rows[0]);
  ok(rows[1] && rows[1].name === 'Trần & B' && rows[1].dob === '05/06/2001', 'entity decoded, inline string dob', rows[1]);
  ok(rows[2] && rows[2].name === 'Lê C' && rows[2].dob === '', 'missing dob is empty', rows[2]);
}

/* 2. No header: column A = name, B = dob. */
{
  const sheet = '<row r="1"><c r="A1" t="inlineStr"><is><t>Phạm D</t></is></c><c r="B1" t="str"><v>1999</v></c></row>' +
                '<row r="2"><c r="A2" t="inlineStr"><is><t>Hoàng E</t></is></c></row>';
  const rows = X.parseCandidates(book(sheet));
  ok(rows.length === 2 && rows[0].name === 'Phạm D' && rows[0].dob === '1999', 'no header: A=name, B=dob', rows);
}

/* 3. The template we hand out reads back through the same parser. */
{
  const rows = X.parseCandidates(X.writeXlsx([['Họ tên', 'Ngày sinh'], ['Nguyễn Văn A', '01/12/1995']]));
  ok(rows.length === 1 && rows[0].name === 'Nguyễn Văn A' && rows[0].dob === '01/12/1995', 'template round-trips', rows);
}

/* 4. Garbage is refused, not half-read. */
{
  let threw = false;
  try { X.parseCandidates(Buffer.from('not a zip at all, just bytes')); } catch { threw = true; }
  ok(threw, 'a non-zip throws');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
