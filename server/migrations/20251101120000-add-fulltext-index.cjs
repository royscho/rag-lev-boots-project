'use strict';

module.exports = {
  async up(queryInterface) {
    // GIN index on the English tsvector of each chunk, so keyword search is
    // indexed rather than scanning every row. The expression must match the
    // one used at query time exactly, including the 'english' config.
    await queryInterface.sequelize.query(`
      CREATE INDEX IF NOT EXISTS knowledge_base_fulltext_idx
      ON knowledge_base
      USING GIN (to_tsvector('english', chunk_content));
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP INDEX IF EXISTS knowledge_base_fulltext_idx;
    `);
  },
};
