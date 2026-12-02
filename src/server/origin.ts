/** Public origin of the app (APP_ORIGIN). Dev fallback: http://localhost:3000; production requires the env. */
export function appOrigin(): string {
  const o = process.env.APP_ORIGIN?.trim();
  if (o) return new URL(o).origin;
  if (process.env.NODE_ENV === "production") throw new Error("APP_ORIGIN is not set");
  return "http://localhost:3000";
}
