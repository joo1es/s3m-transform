import type { Locale } from '../i18n/index.ts';
import type { AuditVerificationReport } from './index.ts';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Render a 100% self-contained, zero-CDN, print/PDF-ready bilingual HTML audit report (`verify-report.html`).
 */
export function renderAuditReportHtml(report: AuditVerificationReport, defaultLocale: Locale = 'zh-CN'): string {
  const initLang = defaultLocale === 'zh-CN' ? 'zh' : 'en';
  const statusClass = report.passed ? 'pass' : 'fail';

  const tileRows = report.tiles
    .map(
      (t) => `<tr>
        <td><code>${esc(t.uri)}</code></td>
        <td class="num">${(t.byteLength / 1024).toFixed(1)} KB</td>
        <td class="num ${t.gltfErrors > 0 ? 'err' : 'ok'}">${t.gltfErrors}</td>
        <td class="num">${t.gltfWarnings}</td>
        <td><span class="pill ${t.gltfErrors === 0 ? 'pass' : 'fail'}">${t.gltfErrors === 0 ? 'PASS' : 'FAIL'}</span></td>
      </tr>`,
    )
    .join('\n');

  const diagRows =
    report.diagnostics.length === 0
      ? `<tr><td colspan="4" class="muted" data-zh="无错误或告警项" data-en="No errors or warnings"></td></tr>`
      : report.diagnostics
          .map(
            (d) => `<tr>
          <td><code>${esc(d.code)}</code></td>
          <td><span class="pill ${d.severity === 'error' ? 'fail' : 'warn'}">${esc(d.severity.toUpperCase())}</span></td>
          <td>${esc(d.message)}</td>
          <td class="muted">${esc(d.hint)}</td>
        </tr>`,
          )
          .join('\n');

  return `<!doctype html>
<html lang="${defaultLocale}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>s3m-transform Audit QA Report</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 28px; background: #0d1117; color: #e6edf3; font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; font-size: 13px; line-height: 1.5; }
    .wrap { max-width: 1080px; margin: 0 auto; }
    header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #30363d; padding-bottom: 14px; margin-bottom: 20px; }
    h1 { font-size: 20px; margin: 0; display: flex; align-items: center; gap: 10px; }
    .pill { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: 600; }
    .pill.pass { background: #1f6f3b44; color: #3fb950; border: 1px solid #3fb95066; }
    .pill.fail { background: #8b202044; color: #f85149; border: 1px solid #f8514966; }
    .pill.warn { background: #9e6a0344; color: #d29922; border: 1px solid #d2992266; }
    .actions { display: flex; gap: 8px; }
    button { background: #21262d; color: #e6edf3; border: 1px solid #30363d; border-radius: 4px; padding: 5px 10px; cursor: pointer; font-size: 12px; }
    button:hover { border-color: #58a6ff; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 12px; margin-bottom: 22px; }
    .card { background: #161b22; border: 1px solid #30363d; border-radius: 6px; padding: 12px 14px; }
    .card .k { font-size: 11px; color: #8b949e; text-transform: uppercase; letter-spacing: 0.4px; }
    .card .v { font-size: 20px; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; }
    h2 { font-size: 15px; margin: 22px 0 10px; color: #79c0ff; }
    table { width: 100%; border-collapse: collapse; background: #161b22; border: 1px solid #30363d; border-radius: 6px; overflow: hidden; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #21262d; }
    th { background: #1c2128; color: #8b949e; font-size: 11px; text-transform: uppercase; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .ok { color: #3fb950; font-weight: 600; }
    .err { color: #f85149; font-weight: 600; }
    .muted { color: #8b949e; }
    code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; }
    @media print {
      body { background: #fff; color: #111; padding: 10px; }
      .card, table { background: #fff; border-color: #ccc; }
      th { background: #f3f4f6; color: #222; }
      .actions { display: none; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>
          <span data-zh="s3m-transform 审计级质检报告" data-en="s3m-transform Audit QA Report"></span>
          <span class="pill ${statusClass}">${report.passed ? 'PASS' : 'FAIL'}</span>
        </h1>
        <div class="muted">${esc(report.generatedAt)} | OGC 3D Tiles 1.1 &amp; Khronos glTF 2.0</div>
      </div>
      <div class="actions">
        <button id="btn-lang">EN / 中文</button>
        <button onclick="window.print()" data-zh="打印 / 导出 PDF" data-en="Print / Export PDF"></button>
      </div>
    </header>

    <div class="grid">
      <div class="card"><div class="k" data-zh="有效瓦片" data-en="Tiles Verified"></div><div class="v">${report.tilesVerified}</div></div>
      <div class="card"><div class="k" data-zh="三角面总数" data-en="Total Triangles"></div><div class="v">${report.totalTriangles.toLocaleString()}</div></div>
      <div class="card"><div class="k" data-zh="单体 SmID 数" data-en="Unique SmIDs"></div><div class="v">${report.uniqueSmIdCount}</div></div>
      <div class="card"><div class="k" data-zh="OBB 最大偏差" data-en="Max OBB Deviation"></div><div class="v">${report.maxObbDeviationCm.toFixed(2)} cm</div></div>
      <div class="card"><div class="k" data-zh="gltf-validator 错误" data-en="glTF Spec Errors"></div><div class="v ${report.totalGltfErrors === 0 ? 'ok' : 'err'}">${report.totalGltfErrors}</div></div>
      <div class="card"><div class="k" data-zh="3D Tiles Schema 错误" data-en="Tileset Schema Errors"></div><div class="v ${report.schemaErrors === 0 ? 'ok' : 'err'}">${report.schemaErrors}</div></div>
    </div>

    <h2 data-zh="瓦片级 glTF 2.0 合规明细" data-en="Per-Tile glTF 2.0 Compliance Details"></h2>
    <table>
      <thead>
        <tr>
          <th data-zh="瓦片 URI" data-en="Tile URI"></th>
          <th class="num" data-zh="体积" data-en="Size"></th>
          <th class="num" data-zh="glTF 错误" data-en="glTF Errors"></th>
          <th class="num" data-zh="glTF 告警" data-en="glTF Warnings"></th>
          <th data-zh="状态" data-en="Status"></th>
        </tr>
      </thead>
      <tbody>${tileRows}</tbody>
    </table>

    <h2 data-zh="结构化诊断记录" data-en="Structured Diagnostics"></h2>
    <table>
      <thead>
        <tr>
          <th data-zh="错误码" data-en="Code"></th>
          <th data-zh="级别" data-en="Severity"></th>
          <th data-zh="描述" data-en="Message"></th>
          <th data-zh="排错建议" data-en="Remediation Hint"></th>
        </tr>
      </thead>
      <tbody>${diagRows}</tbody>
    </table>
  </div>

  <script>
    let lang = '${initLang}';
    function applyLang() {
      document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en-US';
      document.querySelectorAll('[data-zh]').forEach((el) => {
        el.textContent = lang === 'zh' ? el.getAttribute('data-zh') : el.getAttribute('data-en');
      });
      document.getElementById('btn-lang').textContent = lang === 'zh' ? 'EN' : '中文';
    }
    document.getElementById('btn-lang').addEventListener('click', () => {
      lang = lang === 'zh' ? 'en' : 'zh';
      applyLang();
    });
    applyLang();
  </script>
</body>
</html>
`;
}
