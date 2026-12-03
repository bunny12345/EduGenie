import { BadRequestException } from '@nestjs/common';
import { ProgressPeriod, validateProgressPeriod } from '../progress/school-progress-period';

export type TimetableScope = 'day' | 'week' | 'month' | 'year';
export type TimetableSlot = { subject: string; start: string; end: string };
export type TimetableSchedules = Record<string, TimetableSlot[]>;

const DAY = 86400000;
const scopes: TimetableScope[] = ['day', 'week', 'month', 'year'];

export function timetableDate(value: unknown, period: ProgressPeriod): string {
  const { startDate } = validateProgressPeriod({ startDate: value, endDate: value });
  if (startDate < period.startDate || startDate > period.endDate) {
    throw new BadRequestException('Select a date within the school progress period.');
  }
  return startDate;
}

export function timetableKey(scope: TimetableScope, date: string): string {
  const dt = new Date(`${date}T00:00:00Z`);
  const weekday = (dt.getUTCDay() + 6) % 7;
  if (scope === 'day') return `day:${date}`;
  if (scope === 'year') return `year:${weekday}`;
  if (scope === 'month') return `month:${date.slice(0, 7)}:${weekday}`;
  const monday = new Date(dt.getTime() - weekday * DAY).toISOString().slice(0, 10);
  return `week:${monday}:${weekday}`;
}

export function timetableSlots(value: unknown): TimetableSlot[] {
  if (!Array.isArray(value) || value.length > 50) throw new BadRequestException('Provide up to 50 timetable entries.');
  const result = value.map((slot: unknown) => {
    if (!slot || typeof slot !== 'object') throw new BadRequestException('Each timetable entry must have a subject and times.');
    const { subject, start, end } = slot as Record<string, unknown>;
    if (typeof subject !== 'string' || !subject.trim() || subject.trim().length > 100 ||
        typeof start !== 'string' || typeof end !== 'string' ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(end) || start >= end) {
      throw new BadRequestException('Enter a subject and valid start and end times.');
    }
    return { subject: subject.trim(), start, end };
  }).sort((a, b) => a.start.localeCompare(b.start));
  if (result.some((slot, index) => index > 0 && result[index - 1].end > slot.start)) {
    throw new BadRequestException('Timetable entries cannot overlap.');
  }
  return result;
}

export function effectiveTimetable(schedules: TimetableSchedules, date: string) {
  for (const scope of scopes) {
    const key = timetableKey(scope, date);
    if (Object.prototype.hasOwnProperty.call(schedules, key)) {
      return { slots: schedules[key], scope };
    }
  }
  return { slots: [], scope: null };
}

export function timetableWeek(schedules: TimetableSchedules, date: string, period: ProgressPeriod) {
  const selected = new Date(`${date}T00:00:00Z`);
  const monday = selected.getTime() - ((selected.getUTCDay() + 6) % 7) * DAY;
  return Array.from({ length: 7 }, (_, index) => {
    const day = new Date(monday + index * DAY).toISOString().slice(0, 10);
    return { date: day, inPeriod: day >= period.startDate && day <= period.endDate,
      ...(day >= period.startDate && day <= period.endDate ? effectiveTimetable(schedules, day) : { slots: [], scope: null }) };
  });
}
