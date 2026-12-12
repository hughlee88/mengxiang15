/** CSV helpers shared by the downloads (archive manifest.csv, 광고료 월 합계). */

/** CSV cell: quoted; formula-looking values are prefixed with ' (spreadsheet injection) */
export function csvCell(v: string | number): string {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** CSV document: header + rows, CRLF line ends, UTF-8 BOM (Excel opens Korean text correctly) */
export function csvDocument(rows: readonly (readonly (string | number)[])[]): string {
  return "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
