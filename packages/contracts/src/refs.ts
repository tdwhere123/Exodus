import { z } from "zod";

export const ActorRefSchema = z.object({
  kind: z.enum(["user", "agent", "worker", "system"]),
  id: z.string().min(1),
});
export type ActorRef = z.infer<typeof ActorRefSchema>;

export const SourceRefSchema = z.object({
  namespace: z.string().min(1),
  sourceId: z.string().min(1),
  revision: z.string().min(1),
  digest: z.string().min(1),
  originalAuthor: ActorRefSchema.nullable(),
  conversationRef: z.string().nullable(),
  observedAt: z.string().min(1),
  eventAt: z.string().nullable(),
  fidelity: z.enum(["original", "normalized", "excerpt", "unknown"]),
});
export type SourceRef = z.infer<typeof SourceRefSchema>;
