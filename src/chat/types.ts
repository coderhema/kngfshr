export interface ChatToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ChatCompletion {
  content: string;
  toolCalls: ChatToolCall[];
}

export interface ChatToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    strict: true;
    parameters: Record<string, unknown>;
  };
}

export interface ChatWireMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

export interface ChatJsonSchema {
  name: string;
  strict: true;
  schema: Record<string, unknown>;
}

export interface ChatClient {
  complete(input: {
    messages: ChatWireMessage[];
    tools: readonly ChatToolDefinition[];
    /** Set only for a tool-free JSON read, such as CV fields. Job chat leaves this unset. */
    responseFormat?: { type: "json_schema"; json_schema: ChatJsonSchema };
    /** Ask the provider to spend reasoning tokens before it answers. The browser agent uses this. */
    thinking?: boolean;
  }): Promise<ChatCompletion>;
}
