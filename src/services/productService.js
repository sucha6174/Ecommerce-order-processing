import { productRepository } from '../repositories/productRepository.js';
import { NotFoundError } from '../utils/errors.js';
import { toMoneyNumber } from '../utils/money.js';

function serializeProduct(row) {
  return {
    id: row.id,
    name: row.name,
    price: toMoneyNumber(row.price),
    stock: row.stock,
  };
}

export function createProductService({ productRepo = productRepository } = {}) {
  return {
    async listProducts() {
      const rows = await productRepo.findAll();
      return rows.map(serializeProduct);
    },

    async getProductById(productId) {
      const row = await productRepo.findById(productId);
      if (!row) {
        throw new NotFoundError(`Product ${productId} not found`);
      }
      return serializeProduct(row);
    },
  };
}

export const productService = createProductService();
