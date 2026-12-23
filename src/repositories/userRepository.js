import { query } from '../config/database.js';

export const userRepository = {
  /**
   * Finds a user by ID without exposing password hash.
   */
  async findById(userId, client = null) {
    const executor = client ? client.query.bind(client) : query;
    const { rows } = await executor(
      'SELECT id, email, created_at FROM users WHERE id = $1',
      [userId]
    );
    return rows[0] || null;
  },
};
