import { Rpc } from "@opencode/plugin/rpc"

const task = {
  type: "object",
  additionalProperties: false,
  required: ["id", "title", "done"],
  properties: { id: { type: "string" }, title: { type: "string" }, done: { type: "boolean" }, group: { type: "string" }, groupStart: { type: "boolean" } },
} as const

export const BoardRpc = Rpc.define({
  id: "openspec-board",
  methods: {
    documents: {
      input: {
        type: "object", additionalProperties: false, required: ["root"],
        properties: { root: { type: "string" }, search: { type: "string" }, spec: { type: "string" }, archive: { type: "string" } },
      },
      output: {
        anyOf: [
          { type: "string" },
          { type: "object", required: ["specs", "archive", "matches", "requirements"], additionalProperties: false,
            properties: {
              specs: { type: "array", items: { type: "string" } },
              archive: { type: "array", items: { type: "string" } },
              matches: { type: "array", items: { type: "string" } },
              requirements: { type: "number" },
            } },
        ],
      },
    },
    read: {
      input: {
        type: "object",
        properties: { refresh: { type: "boolean" } },
        additionalProperties: false,
      },
      output: {
        anyOf: [
          ...["no-openspec", "no-changes"].map((kind) => ({
            type: "object" as const,
            properties: { kind: { const: kind }, root: { type: "string" } },
            required: ["kind"],
            additionalProperties: false,
          })),
          {
            type: "object",
            properties: { kind: { const: "unresolved" }, message: { type: "string" } },
            required: ["kind", "message"],
            additionalProperties: false,
          },
          {
            type: "object",
            required: ["kind", "changes", "done", "total"],
            additionalProperties: false,
            properties: {
              kind: { const: "ready" },
              root: { type: "string" },
              done: { type: "number" },
              total: { type: "number" },
              changes: {
                type: "array",
                items: {
                  type: "object",
                  required: ["name", "tasks", "done", "total", "mtime"],
                  additionalProperties: false,
                  properties: {
                    name: { type: "string" },
                    tasks: { type: "array", items: task },
                    next: task,
                    done: { type: "number" },
                    total: { type: "number" },
                    mtime: { type: "number" },
                  },
                },
              },
            },
          },
        ],
      },
    },
  },
  events: {
    changed: {
      schema: {
        type: "object",
        properties: { workspaceID: { type: "string" } },
        additionalProperties: false,
      },
    },
  },
})
