// Excel (.xlsx) yozish va o'qish - tashqi kutubxonasiz
window.SantexXlsx = (function () {
'use strict';
const enc = new TextEncoder();
const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc32(b) { let c = ~0; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (~c) >>> 0; }
const esc = s => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function colName(n) { let s = ''; n++; while (n) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; }

function zip(files) {                       // siqilmagan zip
    const parts = [], central = [];
    let offset = 0;
    const header = (size, fields) => {
        const v = new DataView(new ArrayBuffer(size));
        let p = 0;
        fields.forEach(([len, val]) => { if (len === 2) v.setUint16(p, val, true); else v.setUint32(p, val, true); p += len; });
        return new Uint8Array(v.buffer);
    };
    Object.entries(files).forEach(([name, text]) => {
        const n = enc.encode(name), d = enc.encode(text), crc = crc32(d);
        parts.push(header(30, [[4, 0x04034b50], [2, 20], [2, 0x800], [2, 0], [2, 0], [2, 33], [4, crc], [4, d.length], [4, d.length], [2, n.length], [2, 0]]), n, d);
        central.push(header(46, [[4, 0x02014b50], [2, 20], [2, 20], [2, 0x800], [2, 0], [2, 0], [2, 33], [4, crc], [4, d.length], [4, d.length], [2, n.length], [2, 0], [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), n);
        offset += 30 + n.length + d.length;
    });
    const size = central.reduce((s, a) => s + a.length, 0), count = Object.keys(files).length;
    const end = header(22, [[4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count], [4, size], [4, offset], [2, 0]]);
    return new Blob([...parts, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

function make(rows, title) {
    title = String(title || '').replace(/[\[\]:*?\/\\']/g, ' ').slice(0, 31) || 'Sheet1';
    const widths = [];
    const data = rows.map((row, ri) => '<row r="' + (ri + 1) + '">' + row.map((v, ci) => {
        const ref = colName(ci) + (ri + 1), head = ri === 0 ? ' s="1"' : '';
        widths[ci] = Math.min(60, Math.max(widths[ci] || 8, String(v == null ? '' : v).length + 2));
        if (typeof v === 'number' && isFinite(v)) return `<c r="${ref}"${head || (Number.isInteger(v) ? ' s="2"' : '')}><v>${v}</v></c>`;
        if (v == null || v === '') return '';
        return `<c r="${ref}"${head} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
    }).join('') + '</row>').join('');
    const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w || 8}" customWidth="1"/>`).join('') || '<col min="1" max="1" width="10"/>';
    const m = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const p = 'http://schemas.openxmlformats.org/package/2006/';
    const a = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
    const h = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    return zip({
        '[Content_Types].xml': `${h}<Types xmlns="${p}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${a}sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${a}worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${a}styles+xml"/></Types>`,
        '_rels/.rels': `${h}<Relationships xmlns="${p}relationships"><Relationship Id="rId1" Type="${r}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
        'xl/workbook.xml': `${h}<workbook xmlns="${m}" xmlns:r="${r}"><sheets><sheet name="${esc(title)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': `${h}<Relationships xmlns="${p}relationships"><Relationship Id="rId1" Type="${r}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${r}/styles" Target="styles.xml"/></Relationships>`,
        'xl/styles.xml': `${h}<styleSheet xmlns="${m}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFCFFAFE"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf xfId="0"/><xf xfId="0" fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf xfId="0" numFmtId="3" applyNumberFormat="1"/></cellXfs></styleSheet>`,
        'xl/worksheets/sheet1.xml': `${h}<worksheet xmlns="${m}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${data}</sheetData></worksheet>`
    });
}

async function unzip(buf) {
    const v = new DataView(buf), u = new Uint8Array(buf);
    let end = buf.byteLength - 22;
    while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) throw new Error('zip');
    let p = v.getUint32(end + 16, true);
    const files = {};
    for (let i = v.getUint16(end + 10, true); i > 0; i--) {
        const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true), nlen = v.getUint16(p + 28, true);
        const local = v.getUint32(p + 42, true), name = new TextDecoder().decode(u.subarray(p + 46, p + 46 + nlen));
        const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
        const raw = u.slice(start, start + csize);
        files[name] = async () => method === 0 ? new TextDecoder().decode(raw)
            : await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
        p += 46 + nlen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    }
    return files;
}

async function readXlsx(buf) {
    const files = await unzip(buf);
    const xml = async n => new DOMParser().parseFromString(await files[n](), 'application/xml');
    const tags = (el, n) => Array.from(el.getElementsByTagNameNS('*', n));
    const shared = files['xl/sharedStrings.xml'] ? tags(await xml('xl/sharedStrings.xml'), 'si').map(si => tags(si, 't').map(t => t.textContent).join('')) : [];
    const sheet = Object.keys(files).filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
        .sort((a, b) => a.match(/\d+/)[0] - b.match(/\d+/)[0])[0];
    if (!sheet) throw new Error('Excel faylda varaq topilmadi.');
    return tags(await xml(sheet), 'row').map(row => {
        const vals = [];
        tags(row, 'c').forEach((c, i) => {
            const m = (c.getAttribute('r') || '').match(/^[A-Z]+/);
            const idx = m ? [...m[0]].reduce((s, ch) => s * 26 + ch.charCodeAt(0) - 64, 0) - 1 : i;
            while (vals.length <= idx) vals.push('');
            const v = tags(c, 'v')[0], t = c.getAttribute('t');
            if (t === 's' && v) vals[idx] = shared[Number(v.textContent)];
            else if (t === 'inlineStr') vals[idx] = tags(c, 't').map(x => x.textContent).join('');
            else if (v) vals[idx] = (!t || t === 'n') ? String(Math.round(Number(v.textContent) * 1e6) / 1e6) : v.textContent;
        });
        return vals;
    }).filter(r => r.some(x => String(x).trim()));
}

function readCsv(text) {
    const first = text.split('\n')[0];
    const delim = [',', ';', '\t'].reduce((a, b) => first.split(b).length > first.split(a).length ? b : a);
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
        else if (ch === '"') q = true;
        else if (ch === delim) { row.push(cell); cell = ''; }
        else if (ch === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
        else cell += ch;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(r => r.some(c => c.trim()));
}

async function read(file) {
    const buf = await file.arrayBuffer(), head = new Uint8Array(buf.slice(0, 2));
    if (head[0] === 0x50 && head[1] === 0x4B) {
        try { return await readXlsx(buf); } catch (e) { throw new Error('Excel faylni o\'qib bo\'lmadi.'); }
    }
    if (head[0] === 0xD0 && head[1] === 0xCF) throw new Error('Bu eski .xls fayl. Excelda ochib, .xlsx qilib saqlang.');
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch (e) { text = new TextDecoder('windows-1251').decode(buf); }
    return readCsv(text);
}
return { make, read };
})();
