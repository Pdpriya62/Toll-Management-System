// node-postgres and Postgres codes that mean "cannot reach the database", not "bad query".
const CONNECTION_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', '57P01', '57P02', '57P03', '53300']);

export function isConnectionError(err) {
  return Boolean(err) && (
    CONNECTION_CODES.has(err.code) ||
    String(err.code || '').startsWith('08') ||
    /Connection terminated|connect ECONNREFUSED|timeout exceeded when trying to connect/i.test(err.message || '')
  );
}
