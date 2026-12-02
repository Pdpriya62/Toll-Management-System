// One timezone defines a business day for the DB session, reports and defaults.
export const TZ = process.env.APP_TZ || 'Asia/Kolkata';

// Today's date in TZ as YYYY-MM-DD.
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
