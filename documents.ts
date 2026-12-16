import { lstat, readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

export type Library = { specs: string[]; archive: string[]; requirements: number; matches: string[] }
export type Query = { search?: string; spec?: string; archive?: string }

// 每層都從實際目錄名稱挑選，避免將 RPC 輸入當成路徑。
async function entries(path: string) {
  const stat = await lstat(path).catch(e => {
    if (e.code !== "ENOENT") throw e
  })
  if (!stat) return []
  if (!stat.isDirectory()) throw new Error("無法讀取目錄")
  return readdir(path, { withFileTypes: true })
}

export async function documents(root: string, query: Query): Promise<Library | string> {
  const base = join(root, "openspec")
  const dirs = await entries(base)
  const specs: string[] = []
  const matches: string[] = []
  let requirements = 0
  const term = query.search?.trim().toLowerCase() ?? ""
  async function scan(path: string, prefix: string) {
    for (const file of await entries(path)) {
      if (file.isDirectory()) await scan(join(path, file.name), prefix ? `${prefix}/${file.name}` : file.name)
      else if (prefix && file.isFile() && file.name === "spec.md") {
        specs.push(prefix)
        if (query.spec !== undefined) continue
        const text = await readFile(join(path, file.name), "utf8")
        requirements += text.match(/^###\s+Requirement:/gm)?.length ?? 0
        if (!term || `${prefix}\n${text}`.toLowerCase().includes(term)) matches.push(prefix)
      }
    }
  }
  if (query.archive === undefined && dirs.some(d => d.name === "specs" && d.isDirectory())) await scan(join(base, "specs"), "")
  if (query.spec !== undefined) {
    if (!specs.includes(query.spec)) throw new Error("找不到規格")
    return readFile(join(base, "specs", query.spec, "spec.md"), "utf8")
  }
  const path = join(base, "changes", "archive")
  const archive = dirs.some(d => d.name === "changes" && d.isDirectory())
    ? (await entries(path)).filter(d => d.isDirectory() && !d.name.startsWith(".")).map(d => d.name) : []
  if (query.archive !== undefined) {
    if (!archive.includes(query.archive)) throw new Error("找不到封存")
    const folder = join(path, query.archive)
    const files = await entries(folder)
    const parts = []
    for (const name of ["proposal.md", "design.md", "tasks.md"]) {
      if (files.some(f => f.name === name && f.isFile())) parts.push(`${name}\n\n${await readFile(join(folder, name), "utf8")}`)
    }
    return parts.join("\n\n") || "沒有可讀文件"
  }
  const date = (name: string) => name.match(/^\d{4}-\d\d-\d\d/)?.[0] ?? ""
  archive.sort((a, b) => date(b).localeCompare(date(a)) || a.localeCompare(b))
  return { specs, archive, requirements, matches }
}
