export function messageTime(timestamp?: string): string | undefined {
  if (!timestamp) return undefined;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return undefined;
  const hour = date.getHours();
  const time = `${hour % 12 || 12}:${String(date.getMinutes()).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
  const now = new Date();
  const calendarDay = (d: Date) => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  const today = calendarDay(now);
  const day = calendarDay(date);
  if (day === today) return time;
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getMonth()];
  const year = day < today - 10000 ? ` ${date.getFullYear()}` : "";
  return `${month} ${String(date.getDate()).padStart(2, "0")}${year}, ${time}`;
}
