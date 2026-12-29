// Run once while building: the tool list, so that the program can answer an AI while Blockbench is still opening.
import features from 'virtual:server-features';
import { INSTRUCTIONS } from '@engine/instructions.ts';
import { describeTool } from '@engine/mcp.ts';
import { buildRegistry } from '@engine/registry.ts';
export default JSON.stringify({ instructions: INSTRUCTIONS, tools: [...buildRegistry(features, { script: false }).tools.values()].map(describeTool) });
