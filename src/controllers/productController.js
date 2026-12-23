import { productService } from '../services/productService.js';
import { parsePositiveInt } from '../middleware/validate.js';

export async function listProducts(_req, res, next) {
  try {
    const products = await productService.listProducts();
    return res.status(200).json(products);
  } catch (err) {
    return next(err);
  }
}

export async function getProductById(req, res, next) {
  try {
    const productId = parsePositiveInt(req.params.productId, 'productId');
    const product = await productService.getProductById(productId);
    return res.status(200).json(product);
  } catch (err) {
    return next(err);
  }
}
