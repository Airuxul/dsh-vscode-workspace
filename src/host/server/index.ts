import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { installBridge, installExtensions } from './install.ts'
import { writeAtomic, type WorkspacePaths } from './paths.ts'
import {
  cancelRelease,
  launch,
  releaseLater,
  runningState,
  stopServer,
  type ServerState,
} from './process.ts'
import { resolveProfile, saveProfile, type Profile } from './profiles.ts'

export { instance, resolveRoot, type WorkspacePaths } from './paths.ts'

function checkProfile(state: ServerState | undefined, profile: Profile) {
  if (state && (state.set ?? profile.base) !== profile.key) {
    throw new Error('Save your work and stop the server before changing extension sets.')
  }
}

async function ready(paths: WorkspacePaths, state?: ServerState) {
  if (!state?.port) throw new Error('No listener yet. Run start or status.')
  const url = new URL(`http://127.0.0.1:${state.port}/`)
  url.searchParams.set('folder', paths.strategy.workspaceFolder(paths.root))
  url.searchParams.set('tkn', (await readFile(paths.token, 'utf8')).trim())
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(12_000) })
  await response.body?.cancel()
  if (![200, 202, 302].includes(response.status)) throw new Error(`VS Code Web HTTP ${response.status}`)
  return url.href
}

// The caller serializes mutations per workspace. Read-only status never returns the token.
export class ServerManager {
  readonly paths: WorkspacePaths
  constructor(paths: WorkspacePaths) {
    this.paths = paths
  }

  async status(): Promise<{ running: boolean; origin?: string; generation?: string }> {
    const state = await runningState(this.paths)
    if (!state) return { running: false }
    return state.port
      ? { running: true, origin: `http://127.0.0.1:${state.port}`, generation: state.generation }
      : { running: true, generation: state.generation }
  }

  async url(): Promise<string | null> {
    const state = await runningState(this.paths)
    return state ? ready(this.paths, state) : null
  }

  // Only a brand-new guest calls this, never a tab switch, citation or status poll.
  // Persist ownership across Host reloads. Older state files may already have a guest.
  async attach(origin: string, expectedGeneration?: unknown) {
    const paths = this.paths
    let state = await runningState(paths)
    if (
      !state?.port ||
      origin !== `http://127.0.0.1:${state.port}` ||
      (expectedGeneration !== undefined && expectedGeneration !== state.generation)
    )
      throw Error('The workspace changed. Reopen VS Code from the active session.')
    if (state.attached !== false) {
      const profile = await resolveProfile(paths)
      checkProfile(state, profile)
      await stopServer(paths)
      state = await launch(paths, profile, state.autoStop)
    }
    try {
      const url = await ready(paths, state)
      if (new URL(url).origin !== origin) throw Error('Workspace port changed. Reopen VS Code.')
      await writeAtomic(paths.state, JSON.stringify({ ...state, attached: true }))
      cancelRelease(paths)
      return { url, generation: state.generation, autoStop: state.autoStop }
    } catch (error) {
      if (state.autoStop) await stopServer(paths)
      throw error
    }
  }

  async profile(choice?: string) {
    const profile = await resolveProfile(this.paths, choice)
    if (choice !== undefined) {
      checkProfile(await runningState(this.paths), profile)
      await mkdir(this.paths.dir, { recursive: true })
      await saveProfile(this.paths, profile)
    }
    return { root: this.paths.root, ...profile }
  }

  async start(acceptLicense: boolean, autoStop = false) {
    const paths = this.paths
    if (!existsSync(paths.license) && acceptLicense !== true) {
      throw new Error(
        'First use requires consent to https://aka.ms/vscode-server-license before accepting the license.',
      )
    }
    const profile = await resolveProfile(paths)
    const current = await runningState(paths)
    checkProfile(current, profile)
    await mkdir(paths.queue, { recursive: true })
    if (acceptLicense) await writeAtomic(paths.license, new Date().toISOString())
    await saveProfile(paths, profile)
    const changed = await installBridge(paths, profile)
    const state = current ?? (await launch(paths, profile, autoStop))
    if (current?.autoStop && !autoStop) {
      await writeAtomic(paths.state, JSON.stringify({ ...current, autoStop: false }))
    }
    try {
      await ready(paths, state)
      const installed = await installExtensions(profile, paths.strategy)
      // The open RPC may be cancelled before a page ever issues attach.
      if (!current && autoStop && state.generation) releaseLater(paths, state.generation, true)
      return {
        running: true,
        root: paths.root,
        preset: profile.name,
        installed,
        reloadEditor: (!!current && changed) || installed.length > 0,
      }
    } catch (error) {
      if (!current && autoStop) await stopServer(paths)
      throw error
    }
  }

  async stop(): Promise<void> {
    await stopServer(this.paths)
  }
}
