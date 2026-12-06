// The model calls Memparole and the benchmark make: one instruction, one message, one reply.
export interface ModelRequest {
  instructions: string;
  message: string;
  /** Ask for JSON that matches this schema (strict structured output where the model supports it). */
  schema?: { name: string; schema: Record<string, unknown> };
}

export interface Model {
  readonly name: string;
  complete(request: ModelRequest): Promise<string>;
}
