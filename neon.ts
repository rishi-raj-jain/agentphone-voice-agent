import { defineConfig } from '@neon/config/v1';

export default defineConfig({
  aiGateway: true,
  functions: {
    voiceagent: {
      name: 'AgentPhone voice agent',
      source: './functions/voice-agent.ts',
      env: {
        AGENTPHONE_WEBHOOK_SECRET: {
          value: process.env.AGENTPHONE_WEBHOOK_SECRET,
          required: true,
        },
      },
    },
  },
});
