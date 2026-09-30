export type InventoryShoppingErrorCode = 'invalid_input' | 'not_found' | 'conflict';

export class InventoryShoppingError extends Error {
  readonly code: InventoryShoppingErrorCode;

  constructor(code: InventoryShoppingErrorCode, message: string) {
    super(message);
    this.name = 'InventoryShoppingError';
    this.code = code;
  }
}
