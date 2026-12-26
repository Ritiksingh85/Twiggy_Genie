export interface ParsedOpenHours {
  openMinute: number;
  closeMinute: number;
  isOvernight: boolean;
}

const OPEN_HOURS_RE = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

export function parseOpenHours(openHours: string): ParsedOpenHours {
  const match = OPEN_HOURS_RE.exec(openHours.trim());
  if (!match) {
    throw new Error(`Invalid open_hours format: '${openHours}'`);
  }
  const openHour = Number(match[1]);
  const openMin = Number(match[2]);
  const closeHour = Number(match[3]);
  const closeMin = Number(match[4]);

  const openMinute = openHour * 60 + openMin;
  const closeMinute = closeHour * 60 + closeMin;
  return {
    openMinute,
    closeMinute,
    isOvernight: closeMinute <= openMinute,
  };
}

/** Evaluates whether `minuteOfDay` (0..1439) falls inside openHours, handling midnight wrap (e.g. 18:00-02:00). */
export function isWithinOpenHours(openHours: string, minuteOfDay: number): boolean {
  const { openMinute, closeMinute, isOvernight } = parseOpenHours(openHours);
  if (isOvernight) {
    return minuteOfDay >= openMinute || minuteOfDay < closeMinute;
  }
  return minuteOfDay >= openMinute && minuteOfDay < closeMinute;
}
