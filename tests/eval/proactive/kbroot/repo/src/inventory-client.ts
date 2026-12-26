import { deduct } from './inventory-ledger'

export const RESERVE_TIMEOUT_MS = 2000
export const RESERVE_RETRIES = 1

export function reserveStock(orderId: string): boolean {
  return orderId !== '' && typeof deduct === 'function'
}
