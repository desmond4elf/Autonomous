// drizzle-kit config. Generate migrations with:  drizzle-kit generate
// Migrations in ./drizzle are bundled with the app and applied on startup.
export default {
  dialect: 'sqlite',
  schema: './electron/db/schema.ts',
  out: './drizzle',
};
