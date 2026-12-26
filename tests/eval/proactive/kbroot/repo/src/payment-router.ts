import { riskCheck } from './order-orchestrator'

export const CHANNEL_POLICY_TABLE = 'channel_policy'

export function chooseChannel(amount: number): string {
  return amount > 10000 ? 'xinggangtong' : 'hedaopay'
}

export function routePayment(orderId: string, amount: number): string {
  riskCheck(orderId)
  const channel = chooseChannel(amount)
  return channel + ':PAID'
}
