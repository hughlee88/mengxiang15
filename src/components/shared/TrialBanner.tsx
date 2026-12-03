import { connection } from "next/server";
import { isTrialMode } from "@/server/trial";

/**
 * 시험 운영 banner (TRIAL_MODE=1 with NODE_ENV=production, src/server/trial.ts). Server component: reads the env at
 * request time (`connection()`), so it must be rendered inside a <Suspense> boundary. Renders nothing otherwise.
 */
export async function TrialBanner({ text }: { text: string }) {
  await connection();
  if (!isTrialMode()) return null;
  return (
    <div className="trial-banner" role="note" data-trial="1">
      {text}
    </div>
  );
}
