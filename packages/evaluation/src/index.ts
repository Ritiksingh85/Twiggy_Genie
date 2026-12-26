/**
 * Placeholder evaluation package for Twiggy Genie.
 * The AI evaluation runner (>= 25 intents) will be implemented in a later phase
 * once the Commerce API, MCP server, and Genie agent are built.
 */

export interface EvalIntentFixture {
  id: number;
  profile: {
    diet: string;
    allergens: string[];
    city: string;
    budget?: number;
  };
  text: string;
  expect: Record<string, unknown>;
}

export const EVAL_MINIMUM_INTENT_COUNT = 25 as const;
