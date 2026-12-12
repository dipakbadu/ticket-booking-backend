import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { startHoldSweeper } from './jobs/expire-holds.js';

const config = loadConfig();
const pool = createPool(config.DATABASE_URL, config.DB_POOL_MAX);
const app = await buildApp({ config, pool });
const sweeper = startHoldSweeper({ pool, intervalMs: config.HOLD_SWEEP_INTERVAL_MS, log: app.log });

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  try {
    await sweeper.stop();
    await app.close();
    await pool.end();
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, 'error during shutdown');
    process.exit(1);
  }
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: config.PORT, host: config.HOST });
