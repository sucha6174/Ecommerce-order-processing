import { Router } from 'express';
import {
  cancelOrder,
  createOrder,
  getOrderById,
  listOrders,
} from '../controllers/orderController.js';

const router = Router();

router.get('/', listOrders);
router.post('/', createOrder);
router.get('/:orderId', getOrderById);
router.put('/:orderId/cancel', cancelOrder);

export default router;
