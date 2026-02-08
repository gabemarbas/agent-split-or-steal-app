import { logger, type IAgentRuntime, type Project, type ProjectAgent } from '@elizaos/core';
import splitOrStealPlugin from './plugin.ts';
import { character } from './character.ts';

const initCharacter = ({ runtime }: { runtime: IAgentRuntime }) => {
  logger.info('Initializing Ace for Split or Steal');
  logger.info({ name: character.name }, 'Agent:');
};

export const projectAgent: ProjectAgent = {
  character,
  init: async (runtime: IAgentRuntime) => await initCharacter({ runtime }),
  plugins: [splitOrStealPlugin],
};

const project: Project = {
  agents: [projectAgent],
};

export { character } from './character.ts';

export default project;
