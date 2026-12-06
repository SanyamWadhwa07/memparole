// The model calls Memparole and the benchmark make: one instruction, one message, one reply.
export interface ModelRequest {
  instructions: string;
  message: string;
  /** Ask for JSON that matches this schema. strict: false asks for best effort, and the caller checks the reply. */
  schema?: { name: string; schema: Record<string, unknown>; strict?: boolean };
}

export interface Model {
  readonly name: string;
  complete(request: ModelRequest): Promise<string>;
}
