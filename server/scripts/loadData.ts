/**
 * One-off loader: `npm run load -w server`
 *
 * Does the same work as POST /api/load_data, but without needing the dev
 * server running - handy while iterating on the loaders.
 *
 * Re-embed one source type after changing its loader:
 *   npm run load -w server -- --force slack
 */
import sequelize from '../config/database';
import { loadAllData } from '../services/ragService';

const parseForce = (argv: string[]): string[] => {
  const index = argv.indexOf('--force');
  if (index === -1) return [];

  const value = argv[index + 1];
  if (!value || value.startsWith('--')) {
    // Bare --force means re-embed everything.
    return ['pdf', 'article', 'slack'];
  }

  return value.split(',');
};

const main = async () => {
  const force = parseForce(process.argv.slice(2));
  if (force.length > 0) {
    console.log(`Forcing re-embed of: ${force.join(', ')}`);
  }

  await sequelize.authenticate();
  await loadAllData({ force });
  await sequelize.close();
};

main().catch(async (error) => {
  console.error(error);
  await sequelize.close();
  process.exit(1);
});
