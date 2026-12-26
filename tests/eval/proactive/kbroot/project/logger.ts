export const logger = {
  info(message: string): string { return 'INFO ' + message },
  warn(message: string): string { return 'WARN ' + message },
}

export function logOrderCreated(orderId: string): string {
  return logger.info('order created ' + orderId)
}
