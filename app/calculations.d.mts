export interface CalculatedMonth {
  id: string;
  key: string;
  valid: boolean;
  error: string;
  total: number;
  paidA: number;
  paidB: number;
  shareA: number;
  shareB: number;
  targetA: number;
  targetB: number;
  monthBalance: number;
  settlementDelta: number;
  cumulative: number;
}
export function parseLocalizedMoney(value: string): number;
export function validateBackup(value: unknown): boolean;
export function parseBackup<T = unknown>(text: string): T;
export function calculateMonth(month: unknown, fixedExpenses?: unknown[]): Omit<CalculatedMonth, "id" | "key" | "settlementDelta" | "cumulative">;
export function settlementEffect(settlement: unknown): number;
export function calculateTimeline(months: unknown[], fixedExpenses?: unknown[]): CalculatedMonth[];
export function cloneMonth<T>(source: T, key: string, idFactory: () => string): T;
