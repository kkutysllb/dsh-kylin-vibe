export function calculatePromo(amount: number): number {
  if (amount >= 300) return amount - 30
  return amount
}
