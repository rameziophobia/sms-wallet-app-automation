const MONTHS: Record<string, number> = {
  JAN: 0,
  FEB: 1,
  MAR: 2,
  APR: 3,
  MAY: 4,
  JUN: 5,
  JUL: 6,
  AUG: 7,
  SEP: 8,
  OCT: 9,
  NOV: 10,
  DEC: 11,
};

function safeDateFromReceivedAt(receivedAt?: string): Date {
  const fallback = new Date();
  if (!receivedAt) return fallback;

  const parsed = new Date(receivedAt);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

export function deriveRecordDate(
  groups: {
    day?: string | undefined;
    month?: string | undefined;
    year?: string | undefined;
    dateToken?: string | undefined;
    numericDate?: string | undefined;
  },
  receivedAt?: string,
): string {
  const receivedDate = safeDateFromReceivedAt(receivedAt);

  // NBE encodes the date order via the separator: "DD/MM" (slash) vs "MM-DD" (dash).
  if (groups.numericDate) {
    const [, first, separator, second] =
      groups.numericDate.match(/^(\d{2})([\/-])(\d{2})$/) ?? [];
    if (!first || !separator || !second) {
      throw new Error(`Unrecognized NBE date token: ${groups.numericDate}`);
    }
    const day = separator === "/" ? Number(first) : Number(second);
    const month = separator === "/" ? Number(second) : Number(first);
    const year = groups.year ? Number(groups.year) : receivedDate.getUTCFullYear();
    return new Date(
      Date.UTC(
        year,
        month - 1,
        day,
        receivedDate.getUTCHours(),
        receivedDate.getUTCMinutes(),
        receivedDate.getUTCSeconds(),
      ),
    ).toISOString();
  }

  if (groups.dateToken) {
    const match = groups.dateToken.match(/^(\d{2})([A-Z]{3})(\d{2})$/i);
    const month = match?.[2] ? MONTHS[match[2].toUpperCase()] : undefined;
    if (match?.[1] && match[3] && month !== undefined) {
      const year = 2000 + Number(match[3]);
      return new Date(
        Date.UTC(year, month, Number(match[1]), receivedDate.getUTCHours(), receivedDate.getUTCMinutes(), receivedDate.getUTCSeconds()),
      ).toISOString();
    }
  }

  if (groups.day && groups.month) {
    const year = groups.year ? Number(groups.year) : receivedDate.getUTCFullYear();
    return new Date(
      Date.UTC(
        year,
        Number(groups.month) - 1,
        Number(groups.day),
        receivedDate.getUTCHours(),
        receivedDate.getUTCMinutes(),
        receivedDate.getUTCSeconds(),
      ),
    ).toISOString();
  }

  return receivedDate.toISOString();
}
