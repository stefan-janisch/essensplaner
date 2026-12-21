/** Numbers and times as shown in the app: German comma, no false precision. */

/** 843.7 → „844“, 1230.5 → „1.231“, 85.6 → „85,6“, 2 → „2“. */
export function formatValue(n: number): string {
  return n.toLocaleString('de-DE', { maximumFractionDigits: Math.abs(n) >= 100 ? 0 : 1 });
}

/** 30 → „30 Min.“, 90 → „90 Min.“, 570 → „9 Std. 30 Min.“, 1440 → „24 Std.“ — hours from two hours on. */
export function formatMinutes(minutes: number): string {
  const total = Math.round(minutes);
  if (total < 120) return `${total} Min.`;
  const rest = total % 60;
  return `${Math.floor(total / 60)} Std.${rest ? ` ${rest} Min.` : ''}`;
}

/** Recipe card: „30 Min.“, „15+15 Min.“ (preparation + rest), „5 Min. + 12 Std.“ */
export function formatRecipeTime(prepTime?: number | null, totalTime?: number | null): string {
  const rest = prepTime && totalTime ? totalTime - prepTime : 0;
  if (!prepTime || rest <= 0) return formatMinutes(totalTime || prepTime || 0);
  if (prepTime < 120 && rest < 120) return `${prepTime}+${rest} Min.`;
  return `${formatMinutes(prepTime)} + ${formatMinutes(rest)}`;
}
