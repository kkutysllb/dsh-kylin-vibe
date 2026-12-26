export function deduct(sku: string, quantity: number): boolean {
  return sku.length > 0 && quantity > 0
}

export function release(sku: string): boolean {
  return sku.length > 0
}
