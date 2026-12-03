import { Rpc } from "@opencode/plugin/rpc";

export const ForgeRpc = Rpc.define({
  id: "forge-policy",
  events: {},
  methods: {
    status: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          slug: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          enabled: { type: "boolean" },
          mode: { type: "string" },
          slug: { type: ["string", "null"] },
          planHash: { type: ["string", "null"] },
          approved: { type: "string" },
          plannedFiles: { type: "number" },
          lastVerified: { type: ["string", "null"] },
          candidate: { type: ["string", "null"] },
        },
        required: ["enabled", "mode", "slug", "planHash", "approved", "plannedFiles", "lastVerified", "candidate"],
        additionalProperties: false,
      },
    },
  },
});
