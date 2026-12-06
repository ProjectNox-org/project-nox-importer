import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/config.js', () => ({
  getConfig: () => ({
    DB_MTLS_ENABLED: true,
    YUGABYTE_HOST: '127.0.0.1',
    YUGABYTE_USER: 'test',
    YUGABYTE_PASSWORD: 'test',
    YUGABYTE_SSL_MODE: 'disable',
    DB_MTLS_CA_CERT: '-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----',
    DB_MTLS_CLIENT_CERT: '-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----',
    DB_MTLS_CLIENT_KEY: '-----BEGIN PRIVATE KEY-----\nAA==\n-----END PRIVATE KEY-----',
  }),
}));

describe('metadata pool client errors', () => {
  it('does not crash when a checked-out client loses its connection', async () => {
    const { createYugabyteMetadataPool } = await import('../src/db/yugabyte-direct.js');
    const pool = createYugabyteMetadataPool();
    const client = new EventEmitter();
    pool.emit('connect', client);
    expect(() => client.emit('error', new Error('Connection terminated unexpectedly'))).not.toThrow();
    await pool.end();
  });
});
