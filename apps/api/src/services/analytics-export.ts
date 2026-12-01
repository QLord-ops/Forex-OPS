import ExcelJS from 'exceljs';
import type { FastifyReply } from 'fastify';

export type ExportCell = string | number | null;
export type ExportTable = { sheet: string; title: string; headers: string[]; widths?: number[]; rows: ExportCell[][]; notes?: string[] };

const thin = { style: 'thin' as const, color: { argb: 'FFB0B0B0' } };
const border = { top: thin, left: thin, bottom: thin, right: thin };

/** One sheet per table: a title line, the header row and the rows. Text stays text and numbers stay numbers; no formulas. */
export async function buildTableWorkbook(tables: ExportTable[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'OPS Disponent';
  for (const table of tables) {
    const sheet = workbook.addWorksheet(table.sheet.slice(0, 31), { pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    sheet.columns = table.headers.map((_, index) => ({ width: table.widths?.[index] ?? 14 }));
    sheet.addRow([table.title]).font = { bold: true, size: 12 };
    for (const note of table.notes ?? []) sheet.addRow([note]).font = { italic: true, size: 10, color: { argb: 'FF555555' } };
    sheet.addRow([]);
    const header = sheet.addRow(table.headers);
    header.font = { bold: true };
    header.eachCell((cell) => { cell.border = border; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } }; });
    sheet.views = [{ state: 'frozen', ySplit: header.number }];
    for (const values of table.rows) {
      const row = sheet.addRow(values.map((value) => value ?? ''));
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = border;
        if (typeof cell.value === 'string') cell.numFmt = '@';
      });
    }
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export function sendWorkbook(reply: FastifyReply, name: string, buffer: Buffer) {
  return reply
    .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7E]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`)
    .header('Cache-Control', 'no-store')
    .send(buffer);
}
