// Request checks at the API boundary. Bad input gets a 400 instead of a Postgres error and a 500.
export const PAYMENT_MODES = ['CASH', 'QR', 'FASTAG', 'EXEMPT', 'PASS'];
export const STATUSES = ['INITIATED', 'VALIDATED', 'AUTHORIZED', 'COMPLETED', 'SETTLED', 'EXCEPTION', 'VOIDED'];

// Plates are stored as uppercase letters and digits only, so "mh-12 ab 1234" matches "MH12AB1234".
export const normalizePlate = (v) => String(v).toUpperCase().replace(/[^A-Z0-9]/g, '');

export const rules = {
  id: (v) => /^[1-9][0-9]{0,9}$/.test(String(v)),
  fee: (v) => v !== '' && v !== null && Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) < 100000,
  vehicleClass: (v) => typeof v === 'string' && /^[A-Z_]{2,30}$/.test(v),
  plate: (v) => /^[A-Z0-9]{4,20}$/.test(normalizePlate(v)),
  date: (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v)),
  paymentMode: (v) => PAYMENT_MODES.includes(v),
  status: (v) => STATUSES.includes(v),
  text: (max) => (v) => typeof v === 'string' && v.length <= max,
};

// schema: { field: [rule, required] }. source: 'body' | 'params' | 'query'.
export function validate(schema, source = 'body') {
  return (req, res, next) => {
    const input = req[source] || {};
    for (const [field, [rule, required]] of Object.entries(schema)) {
      const value = input[field];
      if (value === undefined || value === null || value === '') {
        if (required) return res.status(400).json({ error: `${field} is required` });
        continue;
      }
      if (!rule(value)) return res.status(400).json({ error: `${field} is invalid` });
      if (rule === rules.plate) input[field] = normalizePlate(value);
    }
    next();
  };
}
