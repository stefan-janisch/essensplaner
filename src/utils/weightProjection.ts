/** Energy density of body tissue lost/gained — the standard 7700 kcal ≈ 1 kg rule of thumb. */
export const KCAL_PER_KG = 7700;
export const DAYS_PER_MONTH = 30;

/** Weight change per month (kg, negative = loss) implied by an average daily kcal balance. */
export function kgPerMonth(dailyBalanceKcal: number): number {
  return (dailyBalanceKcal * DAYS_PER_MONTH) / KCAL_PER_KG;
}
