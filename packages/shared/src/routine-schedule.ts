export function isOneShotSchedule(schedule: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(schedule);
}

export function scheduleProblem(schedule: string): string | null {
  if (isOneShotSchedule(schedule)) {
    const full = schedule.length === 16 ? `${schedule}:00` : schedule;
    const date = new Date(`${full}Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== full) {
      return '"schedule" must be a valid local date-time: YYYY-MM-DDTHH:MM[:SS]';
    }
    return null;
  }
  if (schedule.includes("?")) return '"schedule" does not accept the token ?';
  if (schedule.split(" ").length !== 5 || schedule.includes("@")) {
    return '"schedule" must have five fields: minute hour day-of-month month day-of-week, or a local date-time: YYYY-MM-DDTHH:MM[:SS]';
  }
  return null;
}
