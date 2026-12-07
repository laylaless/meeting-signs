/* 零依赖最小 xlsx 写出（签到导出用）：ZIP 只存储不压缩 + 最简 OOXML，
   Excel / WPS / LibreOffice / Numbers 均可直接打开——不为此引入约 950KB 的 SheetJS。
   只覆盖签到导出的范围：纯文本与数字、首行表头加粗、百分比列。 */

export type XlsxCell = string | number
export interface XlsxSheet {
  name: string
  rows: XlsxCell[][]      // 第一行为表头
  widths?: number[]       // 列宽（字符数）
  percentCols?: number[]  // 按 0.0% 显示的数字列（列下标从 0 起）
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(bytes: Uint8Array) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/* 最小 ZIP：条目全部 STORE（方式 0），无压缩、无 Zip64（签到表体量远够用） */
function zip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder()
  const locals: Uint8Array[] = [], centrals: Uint8Array[] = []
  let offset = 0
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), n = f.data.length
    const lh = new Uint8Array(30 + name.length), v = new DataView(lh.buffer)
    v.setUint32(0, 0x04034b50, true)
    v.setUint16(4, 20, true)                       // version needed
    v.setUint16(10, 0, true); v.setUint16(12, 0x21, true)   // 时间 00:00:00，日期 1980-01-01
    v.setUint32(14, crc, true)
    v.setUint32(18, n, true); v.setUint32(22, n, true)
    v.setUint16(26, name.length, true)
    lh.set(name, 30)
    const ch = new Uint8Array(46 + name.length), c = new DataView(ch.buffer)
    c.setUint32(0, 0x02014b50, true)
    c.setUint16(4, 20, true); c.setUint16(6, 20, true)     // version made by / needed
    c.setUint16(12, 0, true); c.setUint16(14, 0x21, true)
    c.setUint32(16, crc, true)
    c.setUint32(20, n, true); c.setUint32(24, n, true)
    c.setUint16(28, name.length, true)
    c.setUint32(42, offset, true)                 // 本地头偏移
    ch.set(name, 46)
    locals.push(lh, f.data); centrals.push(ch)
    offset += lh.length + n
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0)
  const eocd = new Uint8Array(22), e = new DataView(eocd.buffer)
  e.setUint32(0, 0x06054b50, true)
  e.setUint16(8, files.length, true); e.setUint16(10, files.length, true)
  e.setUint32(12, cdSize, true)
  e.setUint32(16, offset, true)
  const out = new Uint8Array(offset + cdSize + 22)
  let p = 0
  for (const part of [...locals, ...centrals, eocd]) { out.set(part, p); p += part.length }
  return out
}

const xmlEsc = (s: string) => s
  .replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')   // XML 不允许的控制字符

function colName(i: number) {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s
  return s
}

/* 单元格样式下标（见下方 styles.xml 的 cellXfs）：1 细边框，2 表头（加粗居中），3 百分比 */
function sheetXml(sheet: XlsxSheet): string {
  const pct = new Set(sheet.percentCols || [])
  const maxCol = Math.max(1, ...sheet.rows.map(r => r.length)) - 1
  const cols = (sheet.widths || []).map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')
  const body = sheet.rows.map((row, r) => {
    const cells = row.map((v, c): string => {
      if (v === '' || v == null || (typeof v === 'number' && !isFinite(v))) return ''
      const ref = `${colName(c)}${r + 1}`
      if (typeof v === 'number') return `<c r="${ref}" s="${pct.has(c) ? 3 : r === 0 ? 2 : 1}"><v>${v}</v></c>`
      return `<c r="${ref}" s="${r === 0 ? 2 : 1}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(String(v))}</t></is></c>`
    }).join('')
    return `<row r="${r + 1}">${cells}</row>`
  }).join('')
  const last = `${colName(maxCol)}${sheet.rows.length}`
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + `<dimension ref="A1:${last}"/>`
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + (cols ? `<cols>${cols}</cols>` : '')
    + `<sheetData>${body}</sheetData>`
    + `<autoFilter ref="A1:${last}"/>`
    + '</worksheet>'
}

const STYLES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  + '<numFmts count="1"><numFmt numFmtId="164" formatCode="0.0%"/></numFmts>'
  + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
  + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
  + '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>'
  + '<border><left style="thin"><color indexed="64"/></left><right style="thin"><color indexed="64"/></right>'
  + '<top style="thin"><color indexed="64"/></top><bottom style="thin"><color indexed="64"/></bottom><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="4">'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>'
  + '<xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>'
  + '<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>'
  + '</cellXfs>'
  + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
  + '<dxfs count="0"/>'
  + '</styleSheet>'

export function buildXlsx(sheets: XlsxSheet[]): Blob {
  const enc = new TextEncoder()
  const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships'
  const doc = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const rels = sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${doc}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
  const overrides = sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
  const files: { name: string; data: Uint8Array }[] = [
    { name: '[Content_Types].xml', data: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + overrides
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + '</Types>') },
    { name: '_rels/.rels', data: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${doc}/officeDocument" Target="xl/workbook.xml"/></Relationships>`) },
    { name: 'xl/workbook.xml', data: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${doc}">`
      + `<sheets>${sheets.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>`
      + '</workbook>') },
    { name: 'xl/_rels/workbook.xml.rels', data: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + `<Relationships xmlns="${pkg}">${rels}`
      + `<Relationship Id="rId${sheets.length + 1}" Type="${doc}/styles" Target="styles.xml"/></Relationships>`) },
    { name: 'xl/styles.xml', data: enc.encode(STYLES_XML) },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: enc.encode(sheetXml(s)) })),
  ]
  return new Blob([zip(files) as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

/* 下载为 .xlsx 文件（与 utils/backup 的导出同一种触发方式） */
export function exportXlsx(sheets: XlsxSheet[], filename: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(buildXlsx(sheets))
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 3000)
}

/* 表格列宽估算：汉字算 2 个字符宽（同 Excel 的「字符数」口径） */
export function cellWidth(s: unknown) {
  let w = 0
  for (const ch of String(s ?? '')) w += ch.charCodeAt(0) > 255 ? 2 : 1
  return w
}
