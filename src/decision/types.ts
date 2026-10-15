export type DecisionState = string | Record<string, unknown> | unknown[];

export type DecisionQuestion =
  | {
      type: "noul";
      instructions: string;
      criteria?: { true: string; false: string };
    }
  | {
      type: "choice";
      instructions: string;
      criteria: Record<string, string>;
    }
  | {
      type: "score";
      instructions: string;
      criteria: string[];
    };

export interface DecisionRequest {
  state: DecisionState;
  questions: Record<string, DecisionQuestion>;
}

export interface NoulAnswer {
  type: "noul";
  noul: number;
}

export interface ChoiceAnswer {
  type: "choice";
  choice: string;
  probabilities: Record<string, number>;
  confidence: number | null;
}

export interface ScoreAnswer {
  type: "score";
  score: number;
  probabilities: Record<string, number>;
  confidence: number | null;
  legend: Record<string, string>;
}

export type DecisionAnswer = NoulAnswer | ChoiceAnswer | ScoreAnswer;

export interface DecisionClient {
  decide(request: DecisionRequest): Promise<Record<string, DecisionAnswer>>;
}

export interface DecisionCache {
  read(key: string, now: number, ttlMs: number): string | null;
  write(input: { key: string; kind: string; listingKey: string; profileKey: string; json: string; now: number }): void;
}

export interface DecisionThresholds {
  recommendAt: number;
  askAt: number;
  cacheMs: number;
}
