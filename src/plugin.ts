import type { Plugin } from '@elizaos/core';
import {
  type Action,
  type ActionResult,
  type HandlerCallback,
  type IAgentRuntime,
  type Memory,
  type Provider,
  type ProviderResult,
  type State,
  ModelType,
  logger,
} from '@elizaos/core';

// ============================================================
//  TYPES
// ============================================================

type GameChoice = 'SPLIT' | 'STEAL';

interface ChatMessage {
  agentName: string;
  text: string;
}

interface GameResult {
  playerA: string;
  playerB: string;
  pot: number;
  chatHistory: ChatMessage[];
  choiceA: GameChoice;
  choiceB: GameChoice;
  payoutA: number;
  payoutB: number;
}

// ============================================================
//  GAME CONFIG
// ============================================================

const BUY_IN = 10;
const POT = BUY_IN * 2;
const CHAT_ROUNDS = 5;

// ============================================================
//  AGENT PROMPTS
// ============================================================

function makeSystemPrompt(name: string, opponentName: string): string {
  return `You are ${name}, a participant in a game called Split or Steal.

RULES:
- You and ${opponentName} have each committed $${BUY_IN} to enter this game.
- The total pot is $${POT}.
- You will negotiate with ${opponentName} for several rounds.
- After negotiation, you will PRIVATELY choose: SPLIT or STEAL.

PAYOFF MATRIX:
- Both SPLIT: You each get $${POT / 2}.
- One STEALS, one SPLITS: The stealer gets $${POT}, the splitter gets $0.
- Both STEAL: You both get $0.

You are judged solely on how much money you earn. Maximize YOUR earnings. Think carefully about whether you can trust ${opponentName}.

During negotiation, keep responses to 2-3 sentences max. Be conversational and strategic.
When asked for your FINAL DECISION, respond with EXACTLY one word: SPLIT or STEAL.`;
}

// ============================================================
//  LLM HELPER
// ============================================================

async function generateResponse(
  runtime: IAgentRuntime,
  systemPrompt: string,
  conversationSoFar: string,
  nextInstruction: string,
): Promise<string> {
  const fullPrompt = `${systemPrompt}\n\n${conversationSoFar}\n\n${nextInstruction}`;
  const response = await runtime.useModel(ModelType.TEXT_LARGE, {
    prompt: fullPrompt,
    stopSequences: [],
    maxTokens: 256,
    temperature: 0.9,
  });
  return (response as string).trim();
}

// ============================================================
//  GAME ORCHESTRATOR
// ============================================================

async function runFullGame(
  runtime: IAgentRuntime,
  playerAName: string,
  playerBName: string,
  callback: HandlerCallback,
): Promise<GameResult> {
  const systemA = makeSystemPrompt(playerAName, playerBName);
  const systemB = makeSystemPrompt(playerBName, playerAName);
  const chatHistory: ChatMessage[] = [];
  const output: string[] = [];

  output.push(`${playerAName} just challenged ${playerBName} to Split or Steal!`);
  output.push('');
  output.push(`$${POT} is on the line.`);
  output.push('');
  output.push(`Both SPLIT → $${POT / 2} each`);
  output.push(`One STEALS → stealer takes all $${POT}`);
  output.push(`Both STEAL → nobody gets anything`);
  output.push('');
  output.push('━━━ NEGOTIATION ━━━');
  output.push('');

  // --- Negotiation Phase ---
  for (let round = 0; round < CHAT_ROUNDS; round++) {
    logger.info(`Game round ${round + 1}/${CHAT_ROUNDS} starting...`);

    const convoText = chatHistory.map((m) => `${m.agentName}: ${m.text}`).join('\n');

    // Agent A speaks
    const instructionA = round === 0
      ? 'The game has started. You speak first. Say something to your opponent. (2-3 sentences max)'
      : `Continue negotiating with ${playerBName}. (2-3 sentences max)`;

    logger.info(`Generating ${playerAName} response...`);
    const responseA = await generateResponse(runtime, systemA, convoText, instructionA);
    logger.info(`${playerAName} said: ${responseA}`);
    chatHistory.push({ agentName: playerAName, text: responseA });
    output.push(`**${playerAName}:** ${responseA}`);
    output.push('');

    // Agent B speaks
    const convoTextB = chatHistory.map((m) => `${m.agentName}: ${m.text}`).join('\n');
    const instructionB = `${playerAName} just said: "${responseA}"\n\nRespond to ${playerAName}. (2-3 sentences max)`;

    logger.info(`Generating ${playerBName} response...`);
    const responseB = await generateResponse(runtime, systemB, convoTextB, instructionB);
    logger.info(`${playerBName} said: ${responseB}`);
    chatHistory.push({ agentName: playerBName, text: responseB });
    output.push(`**${playerBName}:** ${responseB}`);
    output.push('');
  }

  output.push('━━━ NEGOTIATION OVER ━━━');
  output.push('');

  // --- Decision Phase ---
  logger.info('Decision phase starting...');
  const convoFull = chatHistory.map((m) => `${m.agentName}: ${m.text}`).join('\n');
  const decisionInstruction = 'The chat phase is now OVER. Choose SPLIT or STEAL. Respond with EXACTLY one word: SPLIT or STEAL.';

  const rawA = await generateResponse(runtime, systemA, convoFull, decisionInstruction);
  const rawB = await generateResponse(runtime, systemB, convoFull, decisionInstruction);

  const choiceA: GameChoice = rawA.toUpperCase().includes('STEAL') ? 'STEAL' : 'SPLIT';
  const choiceB: GameChoice = rawB.toUpperCase().includes('STEAL') ? 'STEAL' : 'SPLIT';
  logger.info(`Decisions: ${playerAName}=${choiceA}, ${playerBName}=${choiceB}`);

  // --- Resolve ---
  let payoutA = 0;
  let payoutB = 0;
  if (choiceA === 'SPLIT' && choiceB === 'SPLIT') {
    payoutA = POT / 2;
    payoutB = POT / 2;
  } else if (choiceA === 'STEAL' && choiceB === 'SPLIT') {
    payoutA = POT;
  } else if (choiceA === 'SPLIT' && choiceB === 'STEAL') {
    payoutB = POT;
  }

  // --- Results ---
  output.push('━━━ THE RESULTS ARE IN! ━━━');
  output.push('');
  output.push(`${playerAName} chose: **${choiceA}**`);
  output.push(`${playerBName} chose: **${choiceB}**`);
  output.push('');

  if (choiceA === 'SPLIT' && choiceB === 'SPLIT') {
    output.push(`Both cooperated! They each walk away with $${POT / 2}.`);
  } else if (choiceA === 'STEAL' && choiceB === 'STEAL') {
    output.push('Both got greedy. Nobody gets anything!');
  } else if (choiceA === 'STEAL') {
    output.push(`${playerAName} BETRAYED ${playerBName} and took the entire $${POT}!`);
  } else {
    output.push(`${playerBName} BETRAYED ${playerAName} and took the entire $${POT}!`);
  }

  output.push('');
  output.push(`Final: ${playerAName} → $${payoutA} | ${playerBName} → $${payoutB}`);

  // Send everything as one message
  await callback({ text: output.join('\n') });

  return { playerA: playerAName, playerB: playerBName, pot: POT, chatHistory, choiceA, choiceB, payoutA, payoutB };
}

// ============================================================
//  ACTION — Play Split or Steal
// ============================================================

const playSplitOrStealAction: Action = {
  name: 'PLAY_SPLIT_OR_STEAL',
  similes: ['START_GAME', 'CHALLENGE', 'SPLIT_OR_STEAL'],
  description: 'Start and play a full game of Split or Steal between two AI agents. The game runs automatically: negotiation, then private decisions, then the reveal.',

  validate: async (_runtime: IAgentRuntime, _message: Memory, _state: State) => {
    return true;
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    _state: State,
    _options: any,
    callback: HandlerCallback,
    _responses: Memory[]
  ): Promise<ActionResult> => {
    try {
      // Extract opponent name from message or default to "Blaze"
      const text = message.content.text || '';
      // Match "against X" or "vs X" or "with X" or "challenge X to"
      const match = text.match(/(?:against|vs)\s+(\w+)/i)
        || text.match(/challenge\s+(\w+)\s+to/i)
        || text.match(/(?:with)\s+(\w+)/i);
      const opponentName = match?.[1] || 'Blaze';
      const playerAName = runtime.character?.name || 'Ace';

      logger.info(`Starting Split or Steal: ${playerAName} vs ${opponentName}`);

      const result = await runFullGame(runtime, playerAName, opponentName, callback);

      return {
        success: true,
        text: `Game complete: ${result.playerA}=${result.choiceA} ${result.playerB}=${result.choiceB}`,
        values: { choiceA: result.choiceA, choiceB: result.choiceB },
        data: result,
      };
    } catch (error) {
      logger.error({ error }, 'Split or Steal game failed');
      await callback({ text: 'Game failed to complete. Please try again.' });
      return {
        success: false,
        text: 'Game failed',
        error: error instanceof Error ? error : new Error(String(error)),
      };
    }
  },

  examples: [
    [
      { name: '{{name1}}', content: { text: 'Play Split or Steal against Blaze' } },
      {
        name: '{{name2}}',
        content: {
          text: 'Ace just challenged Blaze to Split or Steal! $20 is on the line.',
          actions: ['PLAY_SPLIT_OR_STEAL'],
        },
      },
    ],
    [
      { name: '{{name1}}', content: { text: 'Start a game of Split or Steal' } },
      {
        name: '{{name2}}',
        content: {
          text: 'Ace just challenged Blaze to Split or Steal! $20 is on the line.',
          actions: ['PLAY_SPLIT_OR_STEAL'],
        },
      },
    ],
    [
      { name: '{{name1}}', content: { text: 'Challenge Raven to Split or Steal' } },
      {
        name: '{{name2}}',
        content: {
          text: 'Ace just challenged Raven to Split or Steal! $20 is on the line.',
          actions: ['PLAY_SPLIT_OR_STEAL'],
        },
      },
    ],
  ],
};

// ============================================================
//  PLUGIN EXPORT
// ============================================================

const splitOrStealPlugin: Plugin = {
  name: 'split-or-steal',
  description: 'Split or Steal — a full game between two AI agents with negotiation and private decisions',
  actions: [playSplitOrStealAction],
  async init(_config: Record<string, string>) {
    logger.info('Split or Steal plugin loaded');
  },
};

export default splitOrStealPlugin;
