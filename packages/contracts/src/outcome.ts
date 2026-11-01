import { z } from "zod";

export const WorkOutcomeSchema = z.object({
  workItemId: z.string().min(1),
  attemptId: z.string().min(1),
  assignmentEpoch: z.number().int().nonnegative(),
  status: z.enum(["succeeded", "failed", "cancelled", "unknown"]),
  summary: z.string(),
  artifactIds: z.array(z.string()),
  verificationIds: z.array(z.string()),
  unresolved: z.array(z.string()),
});
export type WorkOutcome = z.infer<typeof WorkOutcomeSchema>;
