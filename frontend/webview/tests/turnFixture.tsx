import { MessageTurn } from "../src/shell/MessageTurn";
import type { AgentInfo, Message } from "../src/state/useServer";

const actions = {
  openWorkspace: () => {},
  requestMessage: () => {},
  onLoadDetails: () => {},
  onLoadSubagentEvents: () => {},
  onCancelSubagent: () => {},
  onCancelQueued: () => {},
  openAgent: () => {},
  quote: () => {},
};

export function TurnFixture({ message, agents }: { message: Message; agents: AgentInfo[] }) {
  return (
    <MessageTurn message={message} agents={agents} actions={actions} modelLabel={(id) => id} />
  );
}
