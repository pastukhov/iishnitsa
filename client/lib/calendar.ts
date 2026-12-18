// Project local dates onto uniform UTC midnights, even across daylight saving.
export function localDayDifference(now: Date, previous: Date) {
  const day = (date: Date) =>
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return (day(now) - day(previous)) / 86_400_000;
}
