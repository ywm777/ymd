/** 本地项目列表持久化（无 DOM） */

import { fileNameFromPath, normalizePathKey, pathsEqual } from '../lib/path'

export interface LocalProject {
  id: string
  name: string
  path: string
  lastOpenedAt: number
}

export const PROJECTS_KEY = 'markflow:projects'
export const ACTIVE_PROJECT_KEY = 'markflow:activeProject'
export const RECENT_FOLDERS_KEY = 'markflow:recentFolders'
export const MAX_PROJECTS = 30

export function loadProjects(): LocalProject[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PROJECTS_KEY) || '[]')
    if (!Array.isArray(raw)) return migrateRecentFoldersToProjects()
    const projects = raw
      .map((item): LocalProject | null => {
        if (!item || typeof item !== 'object') return null
        const path = typeof (item as LocalProject).path === 'string' ? (item as LocalProject).path : ''
        if (!path) return null
        const name = typeof (item as LocalProject).name === 'string' && (item as LocalProject).name
          ? (item as LocalProject).name
          : (fileNameFromPath(path) || path)
        const id = typeof (item as LocalProject).id === 'string' && (item as LocalProject).id
          ? (item as LocalProject).id
          : normalizePathKey(path)
        const lastOpenedAt = typeof (item as LocalProject).lastOpenedAt === 'number'
          ? (item as LocalProject).lastOpenedAt
          : Date.now()
        return { id, name, path, lastOpenedAt }
      })
      .filter((item): item is LocalProject => item != null)
    if (!projects.length) return migrateRecentFoldersToProjects()
    // 保持用户手动排序后的存储顺序，不按最近打开自动重排
    return projects
  } catch {
    return migrateRecentFoldersToProjects()
  }
}

/** 兼容旧版「最近文件夹」，首次升级为项目列表 */
export function migrateRecentFoldersToProjects(): LocalProject[] {
  try {
    const recent = JSON.parse(localStorage.getItem(RECENT_FOLDERS_KEY) || '[]')
    if (!Array.isArray(recent)) return []
    const now = Date.now()
    const projects = recent
      .filter((path): path is string => typeof path === 'string' && path.trim().length > 0)
      .map((path, index): LocalProject => ({
        id: normalizePathKey(path),
        name: fileNameFromPath(path) || path,
        path,
        lastOpenedAt: now - index,
      }))
    if (projects.length) saveProjects(projects)
    return projects
  } catch {
    return []
  }
}

export function saveProjects(projects: LocalProject[]) {
  localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects.slice(0, MAX_PROJECTS)))
}

export function getActiveProjectPath() {
  return localStorage.getItem(ACTIVE_PROJECT_KEY)
}

export function setActiveProjectPath(path: string | null) {
  if (path) localStorage.setItem(ACTIVE_PROJECT_KEY, path)
  else localStorage.removeItem(ACTIVE_PROJECT_KEY)
}

export function findProjectByPath(path: string, projects = loadProjects()) {
  const key = normalizePathKey(path)
  return projects.find((item) => normalizePathKey(item.path) === key) ?? null
}

export function upsertProjectData(path: string, options: { activate?: boolean } = {}): LocalProject {
  const activate = options.activate !== false
  const projects = loadProjects()
  const existing = findProjectByPath(path, projects)
  const next: LocalProject = {
    id: existing?.id || normalizePathKey(path),
    name: fileNameFromPath(path) || path,
    path,
    lastOpenedAt: Date.now(),
  }
  if (existing) {
    const updated = projects.map((item) => (
      normalizePathKey(item.path) === normalizePathKey(path) ? next : item
    ))
    saveProjects(updated)
  } else {
    saveProjects([...projects, next])
  }
  if (activate) setActiveProjectPath(path)
  return next
}

/**
 * 按给定 path 顺序重排项目列表。
 * 保留未出现在 orderedPaths 中的项目（例如列表折叠时隐藏的项）。
 */
export function reorderProjects(orderedPaths: string[]): LocalProject[] | null {
  if (!orderedPaths.length) return null
  const projects = loadProjects()
  const byKey = new Map(projects.map((item) => [normalizePathKey(item.path), item]))
  const next: LocalProject[] = []
  for (const path of orderedPaths) {
    const item = byKey.get(normalizePathKey(path))
    if (item) next.push(item)
  }
  for (const item of projects) {
    if (!next.some((p) => pathsEqual(p.path, item.path))) next.push(item)
  }
  const same =
    next.length === projects.length
    && next.every((item, i) => pathsEqual(item.path, projects[i]?.path))
  if (same) return null
  saveProjects(next)
  return next
}

export function removeProjectData(path: string): LocalProject[] {
  const projects = loadProjects().filter((item) => !pathsEqual(item.path, path))
  saveProjects(projects)
  if (pathsEqual(getActiveProjectPath(), path)) {
    setActiveProjectPath(projects[0]?.path ?? null)
  }
  return projects
}

export function listProjectPaths() {
  return loadProjects().map((item) => item.path)
}
