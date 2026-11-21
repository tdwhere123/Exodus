import { createContext, useContext, type ReactNode } from 'react'
import type {
  ExodusHostPort,
  ImportSurfacePort,
  MemorySurfacePort,
  ModelConnectionsSurfacePort,
  WorkspaceSurfacePort,
} from '@exodus/protocol'
import { unwiredWorkspaceSurface } from './live-workspace-surface.ts'

export type ClientSurfaces = {
  readonly mode: 'live' | 'mock'
  readonly hostPort: ExodusHostPort
  readonly importPort: ImportSurfacePort
  readonly memoryPort: MemorySurfacePort
  readonly workspacePort?: WorkspaceSurfacePort | undefined
  readonly modelConnectionsPort?: ModelConnectionsSurfacePort | undefined
}

const SurfacesContext = createContext<ClientSurfaces | null>(null)

export function SurfacesProvider({
  surfaces,
  children,
}: {
  readonly surfaces: ClientSurfaces
  readonly children: ReactNode
}) {
  return <SurfacesContext.Provider value={surfaces}>{children}</SurfacesContext.Provider>
}

export function useSurfaces(): ClientSurfaces & { readonly workspacePort: WorkspaceSurfacePort } {
  const value = useContext(SurfacesContext)
  if (value === null) {
    throw new Error('useSurfaces must be used within SurfacesProvider')
  }
  return {
    ...value,
    workspacePort: value.workspacePort ?? unwiredWorkspaceSurface,
  }
}

export function useOptionalSurfaces(): (ClientSurfaces & { readonly workspacePort: WorkspaceSurfacePort }) | null {
  const value = useContext(SurfacesContext)
  if (value === null) return null
  return {
    ...value,
    workspacePort: value.workspacePort ?? unwiredWorkspaceSurface,
  }
}
