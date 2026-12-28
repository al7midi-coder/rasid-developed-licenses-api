import { parse as parseCsv } from 'csv-parse/sync';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { readXlsx } from '../services/xlsx-read.js';
import { audit, fail, parse } from './shagmoom-common.js';
import { norm } from './shagmoom-referral.js';

// Licence numbers from a workbook the owner sent. The file is read in memory and never kept.
const HEADER = /^(رقم )?(ال)?(رخصه|ترخيص|تصريح|رخص|تراخيص)( رقم)?$|رقم (ال)?(رخصه|ترخيص|تصريح)|ارقام (ال)?(رخص|تراخيص)|^(licen[cs]e|permit)( ?(no|number|id))?\.?$/i;
const latin = (v: string) => v.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) & 15));
/** «2003333», «2003333.0» and «2.003333E6» are the same licence; anything with other characters is not a number. */
export function licenceNumber(v: string) {
  const t = latin(v).replace(/[\s\u200e\u200f]/g, '');
  const n = /^\d+$/.test(t) ? t : /^\d+(\.\d+)?E\+?\d+$/i.test(t) || /^\d+\.0+$/.test(t) ? String(Number(t)) : '';
  return /^\d{3,15}$/.test(n) ? n : '';
}

export function numbersIn(sheets: Map<string, string>[][]) {
  const numbers = new Set<string>(), rejected: string[] = [];
  let column = '';
  for (const rows of sheets) for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const at = [...rows[i]!].find(([, v]) => v.length < 40 && HEADER.test(norm(v)));
    if (!at) continue;
    column ||= at[1];
    for (const row of rows.slice(i + 1)) { const v = row.get(at[0]); if (!v) continue; const n = licenceNumber(v); if (n) numbers.add(n); else rejected.push(v.slice(0, 40)); }
    break;
  }
  // No heading names the licences: only the shape of the developed licences' numbers is safe to take.
  if (!column) for (const rows of sheets) for (const row of rows) for (const v of row.values()) { const n = licenceNumber(v); if (/^2\d{6}$/.test(n)) numbers.add(n); }
  return { numbers: [...numbers], column, rejected };
}

export function shagmoomFileRoutes(app: FastifyInstance) {
  app.post('/numbers/file', async request => {
    const { base64 } = parse(z.object({ base64: z.string().min(1).max(21_000_000) }).strict(), request.body), file = Buffer.from(base64, 'base64');
    await audit('numbers.file');
    let sheets: Map<string, string>[][];
    try {
      sheets = file.subarray(0, 2).toString('latin1') === 'PK' ? readXlsx(file)
        : [(parseCsv(new TextDecoder('utf-8', { fatal: true }).decode(file), { bom: true, relax_column_count: true, relax_quotes: true, delimiter: [',', ';', '\t'], skip_empty_lines: true }) as string[][]).map(r => new Map(r.map((v, i) => [String(i), v.trim()])))];
    } catch { throw fail('ما قدرت أقرأ الملف. أرسله بصيغة ‎.xlsx أو CSV، بدون كلمة مرور.', 400); }
    const { numbers, column, rejected } = numbersIn(sheets);
    if (!numbers.length) throw fail('ما لقيت أرقام رخص في الملف. تأكد أن فيه عمود «رقم الرخصة».', 400);
    if (numbers.length > 2000) throw fail(`الملف فيه ${numbers.length} رخصة، والحد 2000 في المرة. قسمه وأرسله.`, 400);
    return { ok: true, numbers, prompt: `وجدت ${numbers.length} رخصة ${column ? `في عمود «${column}»` : '(ما لقيت عمود «رقم الرخصة»، فأخذت الأرقام التي تبدأ بـ2 ومن 7 خانات)'}.${rejected.length ? `\nتركت ${rejected.length} خلية ليست رقم رخصة، مثل: ${rejected.slice(0, 3).join('، ')}` : ''}` };
  });
}
