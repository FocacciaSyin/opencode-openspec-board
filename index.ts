import { Plugin } from "@opencode/plugin"
import { createBoardSource } from "./board.ts"
import { BoardRpc } from "./rpc.ts"
import { documents, type Query } from "./documents.ts"

export default Plugin.define({
  id: "openspec-board.server",
  async setup(context) {
    const source = createBoardSource(context.location.directory, () => {
      // 卸載或斷線時事件可能無法送達；保留手動重新整理作為恢復入口。
      void registration.events.emit("changed", context.location.workspaceID ? { workspaceID: context.location.workspaceID } : {}).catch(() => {})
    })
    const registration = await context.rpc.register(BoardRpc, {
      documents: async input => {
        const root = source.root()
        const query = input as Query & { root: string }
        if (!root || root !== query.root) throw new Error("專案已切換")
        return documents(root, query)
      },
      read: async (input) => ({ ...await source.read((input as { refresh?: boolean }).refresh === true), root: source.root() }),
    })
    return async () => {
      source.dispose()
      await registration.dispose()
    }
  },
})
