import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

/**
 * The long-form page for each registry listing: src/listings/<slug>.md, where <slug> is the
 * name of its spec in public/agents. The spec stays the source of what the agent is; this
 * file says what it is for, how it works and what a real run looked like.
 */
const listings = defineCollection({
  loader: glob({ pattern: "*.md", base: "./src/listings" }),
  schema: z.object({
    /** Short lines for the "Use it for" list. */
    useCases: z.array(z.string()).min(1),
    /** A real run of this exact spec. Leave it out until there is one: never estimate it. */
    sampleRun: z
      .object({
        date: z.string(),
        input: z.string(),
        agents: z.number().int().positive(),
        seconds: z.number().positive(),
        costUsd: z.number().nonnegative(),
        outcome: z.string(),
      })
      .optional(),
  }),
});

export const collections = { listings };
