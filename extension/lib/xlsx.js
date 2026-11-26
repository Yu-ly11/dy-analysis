/**
 * lib/xlsx.js —— 极简 XLSX 生成器
 *
 * 依赖 lib/zip.js。生成单 sheet 的标准 Office Open XML 文件，
 * 用 inlineStr 存字符串（免去 sharedStrings.xml 的复杂度）。
 *
 * 输出可被 Excel / WPS / Numbers / Google Sheets 直接打开。
 */
(function (global) {
  'use strict';

  function esc(s) {
    // 移除控制字符以及不成对的孤立 UTF-16 代理项，保证生成合法 XML 1.0
    const raw = String(s == null ? '' : s)
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
    return raw
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function cleanSheetName(name) {
    const cleaned = String(name == null ? '' : name)
      .replace(/[:\\/?*\[\]]/g, '_')
      .trim()
      .slice(0, 31);
    return cleaned || 'Sheet1';
  }

  function colName(n) {
    // 0 -> A, 25 -> Z, 26 -> AA
    let s = '';
    n = n + 1;
    while (n > 0) {
      const r = (n - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function cellXml(ref, val) {
    if (val === null || val === undefined || val === '') return '';
    if (typeof val === 'number' && isFinite(val)) {
      return `<c r="${ref}" t="n"><v>${val}</v></c>`;
    }
    // 长文本走 inlineStr
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(val)}</t></is></c>`;
  }

  /**
   * @param {Array<Array<any>>} sheetData 二维数组，第一行是表头
   * @param {object} opts { sheetName, colWidths: [12, 20, ...] }
   * @returns {Blob}
   */
  function buildXlsx(sheetData, opts) {
    opts = opts || {};
    const sheetName = cleanSheetName(opts.sheetName || 'Sheet1');
    const rows = sheetData || [];

    // 计算列宽
    let maxCols = 0;
    for (const r of rows) if (r && r.length > maxCols) maxCols = r.length;

    const cols = [];
    for (let i = 0; i < maxCols; i++) {
      const w = (opts.colWidths && opts.colWidths[i]) || 18;
      cols.push(`<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`);
    }
    const colsXml = cols.length ? `<cols>${cols.join('')}</cols>` : '';

    const rowXml = rows.map(function (row, ri) {
      const r = ri + 1;
      if (!row || row.length === 0) return `<row r="${r}"/>`;
      const cells = row.map(function (v, ci) {
        return cellXml(colName(ci) + r, v);
      }).join('');
      return `<row r="${r}">${cells}</row>`;
    }).join('');

    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
${colsXml}
<sheetData>${rowXml}</sheetData>
</worksheet>`;

    const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="${esc(sheetName)}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

    const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

    const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="1"><font><sz val="11"/><name val="等线"/></font></fonts>
<fills count="1"><fill><patternFill patternType="none"/></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
</styleSheet>`;

    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

    const files = [
      { name: '[Content_Types].xml', data: contentTypes },
      { name: '_rels/.rels', data: rootRels },
      { name: 'xl/workbook.xml', data: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
      { name: 'xl/styles.xml', data: stylesXml },
      { name: 'xl/worksheets/sheet1.xml', data: sheetXml }
    ];

    const bytes = global.DYZip.buildZip(files);
    return new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
  }

  global.DYXlsx = { buildXlsx };
})(window);
