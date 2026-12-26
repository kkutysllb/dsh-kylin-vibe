import { reserveStock } from './inventory-client'
import { calculatePromo } from './promo-engine'
import { routePayment } from './payment-router'

export function riskCheck(orderId: string): boolean {
  return orderId.length > 0
}

export function createOrder(orderId: string, amount: number): string {
  riskCheck(orderId)
  const promo = calculatePromo(amount)
  const stock = reserveStock(orderId)
  if (!stock) return 'RESERVE_FAILED'
  return routePayment(orderId, promo)
}

export function retryPayment(orderId: string): string {
  return routePayment(orderId, 0)
}
