/**
 * Leggio-Benchmark – Bericht als Markdown und HTML aus denselben Bausteinen.
 *
 * Bausteine: { h:1|2|3, text } Überschrift · { p } Absatz · { list:[…] } Aufzählung ·
 * { table:{ head:[…], rows:[[…]] }, note? } Tabelle · { details:{ summary, blocks:[…] } } aufklappbar (HTML).
 */

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mdCell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function toMarkdown(blocks) {
  const out = [];
  const walk = (bs) => {
    for (const b of bs) {
      if (b.h) out.push(`${'#'.repeat(b.h)} ${b.text}`, '');
      else if (b.p !== undefined) out.push(b.p, '');
      else if (b.list) out.push(...b.list.map((x) => `- ${x}`), '');
      else if (b.table) {
        out.push(`| ${b.table.head.map(mdCell).join(' | ')} |`, `|${b.table.head.map(() => ' --- ').join('|')}|`);
        for (const r of b.table.rows) out.push(`| ${r.map(mdCell).join(' | ')} |`);
        out.push('');
        if (b.note) out.push(`_${b.note}_`, '');
      } else if (b.details) { out.push(`**${b.details.summary}**`, ''); walk(b.details.blocks); }
    }
  };
  walk(blocks);
  return out.join('\n');
}

/** Sehr kleines Inline-Markdown für HTML: **fett**, `code`. */
const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`(.+?)`/g, '<code>$1</code>');

export function toHtml(blocks, title) {
  const out = [];
  const walk = (bs) => {
    for (const b of bs) {
      if (b.h) out.push(`<h${b.h}>${inline(b.text)}</h${b.h}>`);
      else if (b.p !== undefined) out.push(`<p>${inline(b.p)}</p>`);
      else if (b.list) out.push(`<ul>${b.list.map((x) => `<li>${inline(x)}</li>`).join('')}</ul>`);
      else if (b.table) {
        const num = (s) => /^[−+-]?[\d.,]+ ?(%|\$|s)?$|^–$/.test(String(s ?? '').trim());
        out.push('<div class="tw"><table><thead><tr>' + b.table.head.map((h) => `<th>${inline(h)}</th>`).join('') + '</tr></thead><tbody>'
          + b.table.rows.map((r) => '<tr>' + r.map((c) => `<td${num(c) ? ' class="n"' : ''}>${inline(c)}</td>`).join('') + '</tr>').join('')
          + '</tbody></table></div>');
        if (b.note) out.push(`<p class="note">${inline(b.note)}</p>`);
      } else if (b.details) { out.push(`<details><summary>${inline(b.details.summary)}</summary>`); walk(b.details.blocks); out.push('</details>'); }
    }
  };
  walk(blocks);
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>
body{font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;max-width:1180px;margin:2rem auto;padding:0 1.2rem;color:#1d2327;background:#fbfbf9}
h1{font-size:1.6rem;margin-bottom:.2rem}h2{margin-top:2.2rem;border-bottom:1px solid #d6d6d0;padding-bottom:.2rem}h3{margin-top:1.4rem}
.tw{overflow-x:auto}table{border-collapse:collapse;margin:.6rem 0;font-size:14px}th,td{border:1px solid #d6d6d0;padding:.3rem .55rem;text-align:left;vertical-align:top}
th{background:#eef0ec;font-weight:600}td.n{text-align:right;font-variant-numeric:tabular-nums}tbody tr:nth-child(even){background:#f4f5f2}
code{background:#eef0ec;padding:0 .25rem;border-radius:3px}.note{color:#5a6066;font-size:13px;margin-top:-.2rem}
details{margin:.6rem 0}summary{cursor:pointer;font-weight:600}
</style></head><body>
${out.join('\n')}
</body></html>
`;
}

// Zahlen deutsch formatieren
export const fmtPct = (x, d = 1) => (x === null || x === undefined || !Number.isFinite(x) ? '–' : `${(100 * x).toFixed(d).replace('.', ',')} %`);
export const fmtNum = (x, d = 3) => (x === null || x === undefined || !Number.isFinite(x) ? '–' : x.toFixed(d).replace('.', ','));
export const fmtUsd = (x) => (x === null || x === undefined || !Number.isFinite(x) ? '–' : x < 0.01 ? `${x.toFixed(4).replace('.', ',')} $` : `${x.toFixed(2).replace('.', ',')} $`);
export const fmtDelta = (x, d = 1) => (x === null || x === undefined || !Number.isFinite(x) ? '–' : `${x > 0 ? '+' : x < 0 ? '−' : '±'}${Math.abs(100 * x).toFixed(d).replace('.', ',')} Pkt.`);
