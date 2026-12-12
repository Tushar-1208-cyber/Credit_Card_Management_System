import * as XLSX from "xlsx";

/**
 * Normalize an Excel cell value to a PostgreSQL DATE string (YYYY-MM-DD),
 * or return null if the value cannot be interpreted as a valid date.
 *
 * Supports:
 * - Excel serial day numbers (with or without a time fraction)
 * - DD/MM/YYYY and DD-MM-YYYY strings (day first, as used by the imports)
 * - YYYY-MM-DD strings
 *
 * Invalid calendar dates (e.g. 31/02/2026) return null so the caller can
 * report a row-level validation error instead of leaking a database error.
 */
export function normalizeExcelDate(value: unknown): string | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    const date = XLSX.SSF.parse_date_code(value);
    if (!date || !date.y || !date.m || !date.d) return null;
    return formatYmd(date.y, date.m, date.d);
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return formatYmd(value.getFullYear(), value.getMonth() + 1, value.getDate());
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;

    const iso = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (iso) {
      return formatYmd(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    }

    const dmy = trimmed.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
    if (dmy) {
      return formatYmd(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
    }

    return null;
  }

  return null;
}

function formatYmd(year: number, month: number, day: number): string | null {
  const test = new Date(year, month - 1, day);
  if (
    Number.isNaN(test.getTime()) ||
    test.getFullYear() !== year ||
    test.getMonth() !== month - 1 ||
    test.getDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
