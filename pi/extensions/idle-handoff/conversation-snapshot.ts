import type { AgentMessage } from "@earendil-works/pi-agent-core";

// The last request a run sent, plus the reply it got: the prefix the provider has cached.
export class ConversationSnapshot {
  readonly messages: readonly AgentMessage[];

  constructor(messages: readonly AgentMessage[]) {
    this.messages = messages;
  }

  replied(reply: AgentMessage): ConversationSnapshot {
    return new ConversationSnapshot([...this.messages, reply]);
  }

  // The cached prefix plus one user message: the side request's messages before convertToLlm.
  withInstruction(instruction: string, now: Date): readonly AgentMessage[] {
    return [...this.messages, { role: "user", content: [{ type: "text", text: instruction }], timestamp: now.getTime() }];
  }
}
