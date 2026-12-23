-- Seed Script: 002_seed_data.sql
-- Mounted to /docker-entrypoint-initdb.d inside the PostgreSQL container.
-- Matches IDs declared in submission.json:
--   testUser.id = 1 (alice@example.com)
--   testProducts.inStockProductId = 1 (stock = 25)
--   testProducts.outOfStockProductId = 5 (stock = 0)
-- Passwords stored as salted scrypt hashes (development seed accounts only).

INSERT INTO users (id, email, password)
VALUES
  (1, 'alice@example.com', 'scrypt$4cda71c4d13ff57727e91044990b3c7d$1954eac7b8ded45f1c7fc39292d0b056b9f83c3e56eb9e01a58b6cc27a11409e'),
  (2, 'bob@example.com', 'scrypt$a02f9383c5386a7ffc524c8c19429789$64b4c6dd2407b19537ee5f5465f34c613cab654f62523c7e827ed3e3dc52455b'),
  (3, 'charlie@example.com', 'scrypt$9e7fefff810e08f72f09063989045af0$f0420577915bcc0d75a9f8dcb27487db94d72276561919f9529c8e6fbd4829aa')
ON CONFLICT (id) DO NOTHING;

INSERT INTO products (id, name, price, stock)
VALUES
  (1, 'Mechanical Keyboard', 129.99, 25),
  (2, 'Ergonomic Wireless Mouse', 59.50, 40),
  (3, 'USB-C Docking Station', 149.00, 15),
  (4, '27-inch 4K Monitor', 399.99, 8),
  (5, 'Noise-Cancelling Headphones', 249.00, 0),
  (6, 'Laptop Aluminum Stand', 39.95, 50)
ON CONFLICT (id) DO NOTHING;

-- Advance SERIAL sequences past explicitly inserted IDs
SELECT setval(pg_get_serial_sequence('users', 'id'), COALESCE((SELECT MAX(id) FROM users), 1), true);
SELECT setval(pg_get_serial_sequence('products', 'id'), COALESCE((SELECT MAX(id) FROM products), 1), true);
