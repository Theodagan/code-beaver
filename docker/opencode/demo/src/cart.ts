export interface Item {
  sku: string
  price: number
  quantity: number
}

export function total(items: Item[]): number {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0)
}
