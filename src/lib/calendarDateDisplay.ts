import { isCalendarDate } from './payCycleDates';

export function formatCalendarDate(value: string): string {
  const day = value.slice(0, 10);
  if (!isCalendarDate(day)) return 'Date unavailable';

  return new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`));
}
