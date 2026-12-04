import { backfillSelfHabitsSeeds } from "../020_PersonaSelfHabitsSeed.ts";

/** Original 020 on main did not seed existing bots. Re-run the idempotent backfill. */
export default backfillSelfHabitsSeeds;
